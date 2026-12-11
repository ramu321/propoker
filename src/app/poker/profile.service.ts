import { Injectable, computed, signal } from '@angular/core';
import { HAND_NAMES, evaluateHand } from './hand-evaluator';
import { Card } from './models';
import { TableView } from './protocol';

export interface Profile {
  name: string;
  avatar: string;
  /** Small JPEG data URL, or null. */
  photo: string | null;
}

export interface HandStats {
  played: number;
  won: number;
  winRate: number;
  net: number;
  biggestWin: number;
  bestHand: string | null;
}

/** Totals for a list of hands (local history, or the account's history from the server). */
export function computeStats(h: HandRecord[]): HandStats {
  const won = h.filter(x => x.result === 'won' || x.result === 'split');
  const order = Object.values(HAND_NAMES);
  const rank = (name: string) => order.findIndex(n => name.startsWith(n) || (n === 'Straight Flush' && name.startsWith('Royal')));
  const best = h
    .filter(x => x.handName && x.result !== 'folded')
    .reduce<string | null>((b, x) => (!b || rank(x.handName!) > rank(b) ? x.handName : b), null);
  return {
    played: h.length,
    won: won.length,
    winRate: h.length ? Math.round((won.length / h.length) * 100) : 0,
    net: h.reduce((s, x) => s + x.net, 0),
    biggestWin: won.reduce((m, x) => Math.max(m, x.net), 0),
    bestHand: best,
  };
}

/** Turn a server-saved hand into a personal history row for one account. */
export function recordFromStoredHand(h: import('./protocol').StoredHand, userId: string): HandRecord | null {
  const me = h.players.find(p => p.userId === userId);
  if (!me) return null;
  const myWin = h.winners.some(w => w.playerId === me.id);
  return {
    id: h.id, at: h.endedAt, roomId: h.roomName, hand: h.handNumber,
    cards: me.cards.filter((c): c is Card => !!c), board: h.board, net: me.net,
    result: myWin ? (h.winners.length > 1 ? 'split' : 'won') : me.folded ? 'folded' : 'lost',
    handName: me.handName, pot: h.pots.reduce((s, p) => s + p.amount, 0), players: h.players.length,
  };
}

export interface HandRecord {
  id: string;
  at: number;
  roomId: string;
  hand: number;
  cards: Card[];
  board: Card[];
  /** Chips won or lost this hand. */
  net: number;
  result: 'won' | 'split' | 'lost' | 'folded';
  handName: string | null;
  pot: number;
  players: number;
}

interface Tracking {
  key: string;
  start: number;
  cards: Card[];
  players: number;
  hand: number;
  recorded: boolean;
}

const PROFILE_KEY = 'poker:profile';
const HISTORY_KEY = 'poker:history';
const MAX_HISTORY = 300;

/**
 * Your profile (name, emoji, photo) and personal hand history.
 * Stored in this browser's localStorage — private to you, no account needed.
 */
@Injectable({ providedIn: 'root' })
export class ProfileService {
  readonly profile = signal<Profile>(this.loadProfile());
  readonly history = signal<HandRecord[]>(this.loadHistory());
  /** Show a plain-English description of your current hand ("Two Pair, Kings and 7s"). On by default. */
  // New key so everyone starts with the hand label on (some had it switched off by accident).
  readonly handHelper = signal(this.loadFlag('poker:handHelper2', true));

  setHandHelper(on: boolean): void {
    this.handHelper.set(on);
    try { localStorage.setItem('poker:handHelper2', String(on)); } catch { /* ignore */ }
  }

  readonly stats = computed(() => computeStats(this.history()));

  private tracking: Tracking | null = null;

  save(p: Profile): void {
    const clean: Profile = { name: p.name.trim().slice(0, 16), avatar: p.avatar || '😎', photo: p.photo };
    this.profile.set(clean);
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(clean)); } catch { /* storage full */ }
  }

  clearHistory(): void {
    this.history.set([]);
    try { localStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ }
  }

  /** Crop to a square and shrink to 128px JPEG so it's small enough to share with the table. */
  async makePhoto(file: File): Promise<string> {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = url;
      });
      const size = 128;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d')!.drawImage(
        img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size,
      );
      return canvas.toDataURL('image/jpeg', 0.8);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Watch table views and record each hand you were dealt into. */
  onView(view: TableView): void {
    const me = view.players.find(p => p.id === view.youId);
    if (!me || view.phase !== 'playing') return;
    // The latest "deal" log entry identifies the hand uniquely, even after a table reset.
    const deal = [...view.log].reverse().find(l => l.kind === 'deal');
    if (!deal) return;
    const key = `${view.roomId}:${deal.id}`;
    const cards = me.holeCards.filter((c): c is Card => !!c);

    if (this.tracking?.key !== key) {
      if (['preflop', 'flop', 'turn', 'river'].includes(view.street) && cards.length === 2) {
        this.tracking = {
          key, cards, hand: view.handNumber,
          start: me.chips + me.totalCommitted,
          players: view.players.filter(p => p.holeCards.length === 2).length,
          recorded: false,
        };
      }
      return;
    }

    const t = this.tracking;
    if (view.street !== 'showdown' || t.recorded) return;
    t.recorded = true;

    const win = view.winners.find(w => w.playerId === me.id);
    const net = me.chips - t.start;
    let handName = win?.handName || null;
    if (!handName && view.board.length === 5 && !me.folded) {
      handName = evaluateHand([...t.cards, ...view.board]).name;
    }
    const result: HandRecord['result'] = win
      ? (view.winners.length > 1 ? 'split' : 'won')
      : me.folded ? 'folded' : 'lost';

    const record: HandRecord = {
      id: key, at: Date.now(), roomId: view.roomId, hand: t.hand,
      cards: t.cards, board: [...view.board], net, result, handName,
      pot: view.totalPot, players: t.players,
    };
    const next = [record, ...this.history()].slice(0, MAX_HISTORY);
    this.history.set(next);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* storage full */ }
  }

  private loadProfile(): Profile {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null');
      if (saved) return saved;
      // Migrate from the earlier separate keys.
      return { name: localStorage.getItem('poker:name') ?? '', avatar: localStorage.getItem('poker:avatar') ?? '😎', photo: null };
    } catch {
      return { name: '', avatar: '😎', photo: null };
    }
  }

  private loadFlag(key: string, fallback: boolean): boolean {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === 'true';
    } catch {
      return fallback;
    }
  }

  private loadHistory(): HandRecord[] {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]'); } catch { return []; }
  }
}

