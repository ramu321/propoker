import { Injectable, signal } from '@angular/core';
import { EventKind } from './models';
import { TableView } from './protocol';

/** Words spoken for each event when voice callouts are on. */
/** Player actions only — the flop, turn and river are not announced. */
const CALLOUTS: Partial<Record<EventKind, string>> = {
  fold: 'Fold',
  call: 'Call',
  raise: 'Raise',
  reraise: 'Re-raise',
  allin: 'All in',
};

export type SoundKey = EventKind | 'yourTurn';

/**
 * Table sounds plus optional spoken callouts (browser speech synthesis).
 *
 * Custom sound files: list them in public/sounds/sounds.json, e.g. { "raise": "raise.mp3" },
 * and put the files in public/sounds/. Any event without a file uses a built-in synthesized sound.
 */
@Injectable({ providedIn: 'root' })
export class SoundService {
  readonly effects = signal(load('poker:sfx', true));
  readonly voice = signal(load('poker:voice', true));

  private ctx: AudioContext | null = null;
  /** Decoded custom sound files, by event (several = a random variation each time). */
  private buffers = new Map<SoundKey, AudioBuffer[]>();
  private loading: Promise<void> | null = null;
  private lastLogId = 0;
  private roomId = '';
  private wasMyTurn = false;
  /** Log entries already handled in this tab. */
  private played = new Set<string>();
  private lastWords = '';
  private lastWordsAt = 0;

  constructor() {
    // Browsers only allow audio after a user gesture; unlock on the first tap/click.
    if (typeof document !== 'undefined') {
      const unlock = () => {
        void this.audio()?.resume();
        void this.loadCustomSounds();
      };
      document.addEventListener('pointerdown', unlock, { once: true });
      document.addEventListener('keydown', unlock, { once: true });
    }
  }

  setEffects(on: boolean): void {
    this.effects.set(on);
    save('poker:sfx', on);
  }

  setVoice(on: boolean): void {
    this.voice.set(on);
    save('poker:voice', on);
    if (!on) speechSynthesis?.cancel();
  }

  /** Called with every new table view; plays sounds for log entries we haven't seen yet. */
  onView(view: TableView): void {
    const newest = view.log[view.log.length - 1]?.id ?? 0;
    if (view.roomId !== this.roomId) {
      // First view of a room (or after re-joining): don't replay history.
      this.roomId = view.roomId;
      this.lastLogId = newest;
      this.wasMyTurn = false;
      return;
    }
    const fresh = view.log.filter(l => l.id > this.lastLogId && l.kind && l.kind !== 'info');
    this.lastLogId = Math.max(this.lastLogId, newest);

    // After a long gap (reconnect) only play the latest few.
    let delay = 0;
    for (const entry of fresh.slice(-4)) {
      const kind = entry.kind!;
      const mine = entry.playerId === view.youId;
      const key = `${view.roomId}:${entry.id}`;
      setTimeout(() => void this.claim(key).then(first => first && this.play(kind, mine)), delay);
      delay += kind === 'flop' ? 450 : 160;
    }

    const myTurn = view.currentPlayerId === view.youId && !view.paused;
    if (myTurn && !this.wasMyTurn) setTimeout(() => this.yourTurn(), delay + 100);
    this.wasMyTurn = myTurn;
  }

  play(kind: EventKind, mine = false): void {
    if (this.effects() && !this.playFile(kind)) this.effect(kind, mine);
    const words = CALLOUTS[kind];
    if (this.voice() && words) this.say(words);
  }

  yourTurn(): void {
    if (!this.effects() || this.playFile('yourTurn')) return;
    const t = this.now();
    this.tone(880, t, 0.12, 'sine', 0.18);
    this.tone(1320, t + 0.12, 0.2, 'sine', 0.18);
  }

  // ---------------------------------------------------------- sound files

  /** Fetch and decode the files listed in /sounds/sounds.json (once). Missing files are ignored. */
  loadCustomSounds(): Promise<void> {
    this.loading ??= (async () => {
      const ctx = this.audio();
      if (!ctx) return;
      let manifest: Partial<Record<SoundKey, string | string[] | null>> = {};
      try {
        const res = await fetch('sounds/sounds.json', { cache: 'no-cache' });
        if (res.ok) manifest = await res.json();
      } catch { return; }
      await Promise.all(Object.entries(manifest).map(async ([key, files]) => {
        const list = (Array.isArray(files) ? files : [files]).filter((f): f is string => !!f);
        const decoded = await Promise.all(list.map(async file => {
          try {
            const res = await fetch(`sounds/${file}`);
            return res.ok ? await ctx.decodeAudioData(await res.arrayBuffer()) : null;
          } catch {
            console.warn(`Could not load sound "${file}" for ${key}`);
            return null;
          }
        }));
        const ok = decoded.filter((b): b is AudioBuffer => !!b);
        if (ok.length) this.buffers.set(key as SoundKey, ok);
      }));
    })();
    return this.loading;
  }

  /** Play a custom file if one is loaded. Returns false so the caller can fall back to a synth sound. */
  private playFile(key: SoundKey): boolean {
    const ctx = this.audio();
    const list = this.buffers.get(key);
    if (!ctx || !list?.length) return false;
    const buffer = list[Math.floor(Math.random() * list.length)];
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = 0.8;
    src.buffer = buffer;
    src.connect(gain).connect(ctx.destination);
    src.start();
    return true;
  }

  // --------------------------------------------------------------- effects

  private effect(kind: EventKind, mine: boolean): void {
    const t = this.now();
    if (t < 0) return;
    switch (kind) {
      case 'deal':
        for (let i = 0; i < 4; i++) this.flick(t + i * 0.07);
        break;
      case 'blind':
        this.chips(t, 2);
        break;
      case 'check':
        this.tone(190, t, 0.06, 'sine', 0.35);
        this.tone(170, t + 0.11, 0.06, 'sine', 0.35);
        break;
      case 'call':
        this.chips(t, 4);
        break;
      case 'bet':
        this.chips(t, 5);
        break;
      case 'raise':
        this.chips(t, 6);
        break;
      case 'reraise':
        this.chips(t, 9);
        break;
      case 'allin':
        this.chips(t, 14);
        this.tone(110, t, 0.5, 'sine', 0.35, 55);
        break;
      case 'fold':
        this.noise(t, 0.28, 900, 0.18, 300);
        break;
      case 'flop':
        for (let i = 0; i < 3; i++) this.flick(t + i * 0.13);
        break;
      case 'turn':
      case 'river':
        this.flick(t);
        this.tone(kind === 'turn' ? 660 : 784, t + 0.08, 0.25, 'sine', 0.08);
        break;
      case 'show':
        this.flick(t);
        break;
      case 'win':
        [523, 659, 784, 1047].forEach((f, i) => this.tone(f, t + i * 0.09, mine ? 0.35 : 0.18, 'triangle', mine ? 0.18 : 0.08));
        if (mine) this.chips(t + 0.3, 12);
        break;
    }
  }

  private chips(t: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const at = t + i * 0.035 + Math.random() * 0.015;
      this.tone(2400 + Math.random() * 1800, at, 0.04, 'triangle', 0.1);
      this.noise(at, 0.02, 5000, 0.05);
    }
  }

  private flick(t: number): void {
    this.noise(t, 0.07, 2800, 0.22, 1200);
  }

  private tone(freq: number, t: number, dur: number, type: OscillatorType, gain: number, slideTo?: number): void {
    const ctx = this.audio();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private noise(t: number, dur: number, freq: number, gain: number, sweepTo?: number): void {
    const ctx = this.audio();
    if (!ctx) return;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, t);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(t);
  }

  /**
   * Each table event should be heard once per computer. If the table is open in two tabs or
   * windows (e.g. testing as two players), only the first tab to claim the event plays it.
   */
  private claim(key: string): Promise<boolean> {
    if (this.played.has(key)) return Promise.resolve(false);
    this.played.add(key);
    if (this.played.size > 500) this.played.clear();

    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      return new Promise<boolean>(resolve => {
        locks
          .request(`poker-sound:${key}`, { ifAvailable: true }, async lock => {
            resolve(!!lock);
            // Hold the lock briefly so a slower tab sees it as taken.
            if (lock) await new Promise(r => setTimeout(r, 3000));
          })
          .catch(() => resolve(true));
      });
    }
    // Fallback for browsers without the Web Locks API.
    try {
      if (localStorage.getItem('poker:lastSound') === key) return Promise.resolve(false);
      localStorage.setItem('poker:lastSound', key);
    } catch { /* ignore */ }
    return Promise.resolve(true);
  }

  private say(words: string): void {
    if (typeof speechSynthesis === 'undefined') return;
    // Never repeat the same word back-to-back.
    const now = Date.now();
    if (words === this.lastWords && now - this.lastWordsAt < 800) return;
    this.lastWords = words;
    this.lastWordsAt = now;
    if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(words);
    u.rate = 1.15;
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }

  private now(): number {
    return this.audio()?.currentTime ?? -1;
  }

  private audio(): AudioContext | null {
    if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
    this.ctx ??= new AudioContext();
    return this.ctx;
  }
}

function load(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === 'true';
  } catch {
    return fallback;
  }
}

function save(key: string, value: boolean): void {
  try { localStorage.setItem(key, String(value)); } catch { /* private mode */ }
}
