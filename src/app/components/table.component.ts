import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GameService } from '../poker/game.service';
import { MediaService } from '../poker/media.service';
import { Card } from '../poker/models';
import { ActionBarComponent } from './action-bar.component';
import { CardComponent } from './card.component';
import { RemoteAudioComponent } from './remote-audio.component';
import { SeatComponent } from './seat.component';

@Component({
  selector: 'app-table',
  standalone: true,
  imports: [SeatComponent, CardComponent, ActionBarComponent, RemoteAudioComponent, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-remote-audio />
    @if (game.state(); as s) {
      <div class="layout">
        <div class="main">
          <header>
            <div class="title">♠ <span class="hide-sm">Hold'em Night</span></div>
            <button class="code" (click)="copyInvite()" title="Copy invite link">
              Room <b>{{ s.roomId }}</b> · {{ copied() ? 'Link copied!' : 'Invite 🔗' }}
            </button>
            <div class="meta hide-sm">
              @if (s.phase === 'playing') { Hand #{{ s.handNumber }} · } Blinds {{ s.settings.smallBlind }}/{{ s.settings.bigBlind }}
            </div>
            <div class="spacer"></div>
            <button class="round" [class.off]="!media.micOn()" (click)="media.toggleMic()" [title]="media.micOn() ? 'Mute' : 'Unmute'">
              {{ media.micOn() ? '🎙️' : '🔇' }}
            </button>
            <button class="round" [class.off]="!media.camOn()" (click)="media.toggleCam()" [title]="media.camOn() ? 'Camera off' : 'Camera on'">
              {{ media.camOn() ? '📹' : '🚫' }}
            </button>
            <button class="round hide-lg" (click)="panelOpen.set(!panelOpen())" title="Chat">💬</button>
            <button class="ghost" (click)="game.leave()">Leave</button>
          </header>
          @if (!game.connected()) { <div class="toast warn">Reconnecting…</div> }
          @if (game.error() || media.error(); as msg) { <div class="toast">{{ msg }}</div> }

          <div class="table-wrap">
            <div class="table">
              <div class="felt">
                <div class="center">
                  @if (s.phase === 'lobby') {
                    <div class="waiting">
                      <div class="big">{{ s.players.length }} / 9 seated</div>
                      <div>Share the invite link — friends join with code <b>{{ s.roomId }}</b></div>
                      @if (game.isHost()) {
                        <button class="start" [disabled]="s.players.length < 2" (click)="game.start()">
                          {{ s.players.length < 2 ? 'Waiting for a friend…' : 'Deal the cards' }}
                        </button>
                      } @else {
                        <div class="muted">Waiting for the host to start…</div>
                      }
                    </div>
                  } @else {
                    <div class="pot">
                      @if (s.street === 'showdown' && s.pots.length > 1) {
                        @for (p of s.pots; track $index) {
                          <span>{{ $index === 0 ? 'Main' : 'Side ' + $index }}: \${{ p.amount }}</span>
                        }
                      } @else {
                        Pot: \${{ (s.street === 'showdown' ? s.totalPot : s.collectedPot).toLocaleString() }}
                      }
                    </div>
                    <div class="board">
                      @for (c of s.board; track $index) { <app-card [card]="c" [highlight]="isWinningCard(c)" /> }
                      @for (slot of emptySlots(); track $index) { <div class="slot"></div> }
                    </div>
                    @if (banner(); as b) { <div class="banner">{{ b }}</div> }
                  }
                </div>
              </div>

              @for (seat of seats(); track seat.player.id) {
                <app-seat
                  [style.left.%]="seat.x" [style.top.%]="seat.y"
                  [player]="seat.player" [stream]="seat.stream"
                  [isMe]="seat.player.id === s.youId" [isHost]="seat.player.id === s.hostId"
                  [isTurn]="s.currentPlayerId === seat.player.id"
                  [isDealer]="s.phase === 'playing' && seat.index === s.dealerIndex"
                  [handActive]="s.phase === 'playing'"
                  [blind]="s.phase !== 'playing' ? null : seat.index === s.smallBlindIndex ? 'SB' : seat.index === s.bigBlindIndex ? 'BB' : null"
                  [turnFraction]="s.currentPlayerId === seat.player.id ? turnFraction() : null"
                  [winnerCards]="seat.winner ? seat.winner.bestCards : null"
                  [winnerHandName]="seat.winner?.handName || null" />
                @if (seat.player.bet > 0) {
                  <div class="bet" [style.left.%]="seat.bx" [style.top.%]="seat.by">
                    <span class="chip"></span>{{ seat.player.bet }}
                  </div>
                }
              }
            </div>
          </div>

          <div class="controls">
            @if (needsRebuy()) {
              <div class="rebuy">
                You're out of chips!
                <button (click)="game.rebuy()">Rebuy \${{ s.settings.startingChips }}</button>
              </div>
            } @else if (s.phase === 'playing') {
              <app-action-bar />
            }
          </div>
        </div>

        <aside class="panel" [class.open]="panelOpen()">
          <div class="tabs">
            <button [class.active]="tab() === 'chat'" (click)="tab.set('chat')">Chat</button>
            <button [class.active]="tab() === 'log'" (click)="tab.set('log')">Hand log</button>
            <button class="close hide-lg" (click)="panelOpen.set(false)">✕</button>
          </div>
          <div class="entries" #scroller>
            @if (tab() === 'chat') {
              @for (m of s.chat; track m.id) {
                <div class="msg" [class.mine]="m.from === s.youId"><b>{{ m.name }}</b> {{ m.text }}</div>
              } @empty { <div class="muted">Say hi 👋</div> }
            } @else {
              @for (l of s.log; track l.id) { <div [class.sep]="l.text.startsWith('—')">{{ l.text }}</div> }
            }
          </div>
          @if (tab() === 'chat') {
            <form class="chat-input" (ngSubmit)="sendChat()">
              <input [(ngModel)]="draft" name="draft" maxlength="300" placeholder="Message the table…" autocomplete="off" />
              <button type="submit">Send</button>
            </form>
          }
        </aside>
      </div>
    }
  `,
  styles: [`
    :host { display: block; height: 100dvh; }
    .layout { display: flex; height: 100%; }
    .main { flex: 1; display: flex; flex-direction: column; min-width: 0; padding: 10px 16px; position: relative; }
    header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .title { font-size: 20px; font-weight: 800; color: #fff; }
    .code { background: #2c2547; border: 1px solid #3c3360; color: #e8e4ff; border-radius: 8px; padding: 6px 10px; cursor: pointer; font-size: 13px; }
    .meta { color: #a99fd0; font-size: 13px; }
    .spacer { flex: 1; }
    .round { width: 40px; height: 40px; border-radius: 50%; border: 1px solid #3c3360; background: #2c2547; font-size: 18px; cursor: pointer; }
    .round.off { background: #7f1d1d; border-color: #b91c1c; }
    .ghost { background: transparent; border: 1px solid #3c3360; color: #cfc6f5; padding: 8px 12px; border-radius: 8px; cursor: pointer; }
    .toast { position: absolute; top: 60px; left: 50%; transform: translateX(-50%); z-index: 10; background: #312a52; color: #fff; padding: 8px 16px; border-radius: 10px; font-size: 13px; box-shadow: 0 6px 20px rgba(0,0,0,.5); }
    .toast.warn { background: #92400e; top: 100px; }
    .table-wrap { flex: 1; display: grid; place-items: center; min-height: 0; }
    .table { position: relative; width: min(100%, 1050px); aspect-ratio: 2 / 1.2; max-height: 100%; }
    .felt {
      position: absolute; inset: 13% 10%; border-radius: 999px;
      background: radial-gradient(ellipse at center, #3a8b5c 0%, #1f6b40 55%, #154d2e 100%);
      border: 14px solid #4a2f1e; box-shadow: inset 0 0 40px rgba(0,0,0,.6), 0 0 0 4px #2a1a10, 0 20px 50px rgba(0,0,0,.6);
      display: grid; place-items: center;
    }
    .center { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; }
    .waiting { color: #e8f5ec; display: flex; flex-direction: column; gap: 8px; align-items: center; font-size: 14px; padding: 0 10px; }
    .waiting .big { font-size: 22px; font-weight: 800; }
    .start { margin-top: 6px; padding: 12px 26px; border: 0; border-radius: 12px; font: 800 16px system-ui; color: #fff; background: linear-gradient(135deg, #7c4dff, #5a2fae); cursor: pointer; }
    .start:disabled { opacity: .6; cursor: default; }
    .muted { color: #a99fd0; font-size: 13px; }
    .pot { display: flex; gap: 10px; background: rgba(0,0,0,.35); color: #ffd54a; font-weight: 800; padding: 4px 14px; border-radius: 14px; font-size: 15px; }
    .board { display: flex; gap: 6px; min-height: 82px; }
    .slot { width: 58px; height: 82px; border-radius: 7px; border: 2px dashed rgba(255,255,255,.18); }
    .banner { background: rgba(0,0,0,.55); color: #4ade80; font-weight: 800; padding: 6px 14px; border-radius: 10px; animation: pop .4s; }
    .bet { position: absolute; transform: translate(-50%, -50%); z-index: 1; display: flex; align-items: center; gap: 4px; color: #fff; font-weight: 700; font-size: 13px; background: rgba(0,0,0,.4); padding: 2px 8px 2px 3px; border-radius: 12px; }
    .chip { width: 16px; height: 16px; border-radius: 50%; background: radial-gradient(circle, #fff 30%, #e11d48 32%); border: 2px dashed #fff; }
    .controls { display: flex; justify-content: center; padding: 8px 0 4px; min-height: 90px; }
    .rebuy { display: flex; gap: 14px; align-items: center; color: #fff; font-weight: 600; }
    .rebuy button { background: #16a34a; color: #fff; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
    .panel { width: 300px; background: #120e20; border-left: 1px solid #2a2342; display: flex; flex-direction: column; }
    .tabs { display: flex; border-bottom: 1px solid #2a2342; }
    .tabs button { flex: 1; background: none; border: 0; color: #a99fd0; padding: 12px; font-weight: 700; cursor: pointer; }
    .tabs button.active { color: #fff; box-shadow: inset 0 -2px #7c4dff; }
    .tabs .close { flex: 0 0 44px; }
    .entries { flex: 1; overflow-y: auto; padding: 10px 14px; font-size: 13px; color: #b6add8; display: flex; flex-direction: column; gap: 5px; }
    .entries .sep { color: #ffd54a; margin-top: 8px; font-weight: 700; }
    .msg b { color: #c4b5fd; margin-right: 4px; }
    .msg.mine b { color: #4ade80; }
    .chat-input { display: flex; gap: 6px; padding: 10px; border-top: 1px solid #2a2342; }
    .chat-input input { flex: 1; padding: 9px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; }
    .chat-input button { background: #7c4dff; border: 0; color: #fff; border-radius: 8px; padding: 0 14px; font-weight: 700; cursor: pointer; }
    .hide-lg { display: none; }
    @media (max-width: 900px) {
      .hide-lg { display: inline-block; }
      .hide-sm { display: none; }
      .panel { position: fixed; inset: auto 0 0 0; height: 55dvh; width: auto; z-index: 20; border-left: 0; border-top: 1px solid #2a2342; transform: translateY(100%); transition: transform .25s; }
      .panel.open { transform: none; }
      .main { padding: 8px; }
      .table { aspect-ratio: 1 / 1.25; width: 100%; }
      .felt { inset: 14% 12%; border-width: 8px; }
      .slot, .board app-card { transform: scale(.8); }
    }
    @keyframes pop { from { transform: scale(.6); opacity: 0; } to { transform: none; opacity: 1; } }
  `],
})
export class TableComponent {
  game = inject(GameService);
  media = inject(MediaService);
  scroller = viewChild<ElementRef<HTMLDivElement>>('scroller');
  copied = signal(false);
  tab = signal<'chat' | 'log'>('chat');
  panelOpen = signal(false);
  draft = '';

  /** Ticks 4×/sec so the turn timer bar animates smoothly. */
  private now = signal(Date.now());

  turnFraction = computed(() => {
    const s = this.game.state();
    if (!s?.turnRemainingMs) return null;
    const left = s.turnRemainingMs - (this.now() - this.game.receivedAt());
    return Math.max(0, Math.min(1, left / (s.settings.turnSeconds * 1000)));
  });

  /** Seats around an ellipse, rotated so you are always at the bottom. */
  seats = computed(() => {
    const s = this.game.state();
    if (!s) return [];
    const local = this.media.localStream();
    const remote = this.media.remoteStreams();
    const n = s.players.length;
    const meIdx = Math.max(0, s.players.findIndex(p => p.id === s.youId));
    const narrow = typeof window !== 'undefined' && window.innerWidth < 900;
    const [rx, ry] = narrow ? [40, 44] : [45, 43];
    return s.players.map((player, index) => {
      const angle = Math.PI / 2 + ((index - meIdx) * 2 * Math.PI) / n;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      return {
        player, index,
        stream: player.id === s.youId ? local : remote[player.id] ?? null,
        x: 50 + rx * cos, y: 50 + ry * sin,
        bx: 50 + rx * 0.62 * cos, by: 50 + ry * 0.58 * sin,
        winner: s.winners.find(w => w.playerId === player.id) ?? null,
      };
    });
  });

  emptySlots = computed(() => Array(5 - (this.game.state()?.board.length ?? 0)));

  banner = computed(() => {
    const s = this.game.state();
    if (!s || s.street !== 'showdown' || !s.winners.length) return null;
    return s.winners
      .map(w => `${s.players.find(p => p.id === w.playerId)?.name ?? 'Someone'} wins $${w.amount}${w.handName ? ' — ' + w.handName : ''}`)
      .join(' · ');
  });

  needsRebuy = computed(() => {
    const s = this.game.state();
    const inHand = !!s && ['preflop', 'flop', 'turn', 'river'].includes(s.street);
    return !!this.game.me() && this.game.me()!.chips === 0 && !inHand;
  });

  constructor() {
    const id = setInterval(() => this.now.set(Date.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(id));

    effect(() => {
      this.game.state();
      this.tab();
      const el = this.scroller()?.nativeElement;
      if (el) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    });
  }

  sendChat(): void {
    this.game.chat(this.draft);
    this.draft = '';
  }

  async copyInvite(): Promise<void> {
    const link = this.game.inviteLink();
    try {
      if (navigator.share && window.innerWidth < 900) await navigator.share({ title: "Join my poker table", url: link });
      else await navigator.clipboard.writeText(link);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch { /* user cancelled share */ }
  }

  isWinningCard(c: Card): boolean {
    const s = this.game.state();
    return !!s?.winners.some(w => w.bestCards.some(b => b.rank === c.rank && b.suit === c.suit));
  }
}
