import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GameService } from '../poker/game.service';
import { IconComponent } from './icon.component';

@Component({
  selector: 'app-action-bar',
  standalone: true,
  imports: [FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (legal(); as l) {
      <div class="bar act">
        @if (l.canBet || l.canRaise) {
          <div class="raise">
            <div class="amount-row">
              <button class="step" (click)="step(-1)" [disabled]="amount() <= l.minRaiseTo" aria-label="Less (one big blind)" title="− \${{ bigBlind() }}">−</button>
              <label class="money" title="Type an amount (↑ / ↓ keys also work)">
                <span>$</span>
                <input type="number" inputmode="numeric" [min]="l.minRaiseTo" [max]="l.maxRaiseTo" [step]="bigBlind()"
                       [ngModel]="amount()" (ngModelChange)="typed($event)" (blur)="clampAmount()"
                       (keydown.enter)="raise()" (focus)="selectAll($event)" aria-label="Bet or raise amount" />
              </label>
              <button class="step" (click)="step(1)" [disabled]="amount() >= l.maxRaiseTo" aria-label="More (one big blind)" title="+ \${{ bigBlind() }}">+</button>
            </div>
            <div class="presets">
              <button (click)="amount.set(l.minRaiseTo)">Min</button>
              <button (click)="preset(0.5)">½ Pot</button>
              <button (click)="preset(0.75)">¾ Pot</button>
              <button (click)="preset(1)">Pot</button>
              <button (click)="amount.set(l.maxRaiseTo)">All-in</button>
            </div>
            <div class="hint">
              @if (amount() < l.minRaiseTo) {
                Minimum is \${{ l.minRaiseTo }}
              } @else {
                {{ l.canBet ? 'Bet' : 'Raise to' }} \${{ l.minRaiseTo }} – \${{ l.maxRaiseTo }}
              }
            </div>
          </div>
        }
        <div class="buttons">
          @if (l.canBet || l.canRaise) {
            <button class="raise-btn" (click)="raise()">
              {{ amount() >= l.maxRaiseTo ? 'All-in' : l.canBet ? 'Bet' : 'Raise to' }} \${{ clamped() }}
            </button>
          }
          <div class="pair">
            <button class="fold" (click)="game.act({ type: 'fold' })">Fold</button>
            @if (l.canCheck) {
              <button class="check" (click)="game.act({ type: 'check' })">Check</button>
            } @else {
              <button class="call" (click)="game.act({ type: 'call' })">
                {{ l.callAmount >= myChips() ? 'All-in' : 'Call' }} \${{ l.callAmount }}
              </button>
            }
          </div>
        </div>
      </div>
    } @else if (watching()) {
      <div class="bar waiting">
        @if (watching()!.place > 0) {
          👀 You're #{{ watching()!.place }} in line — you'll sit down automatically when a seat opens.
        } @else {
          <span>👀 You're watching.</span>
          <button class="sit-btn" (click)="game.sitDown()">{{ watching()!.full ? 'Get in line for a seat' : 'Sit down & play' }}</button>
        }
      </div>
    } @else if (showState()) {
      <div class="bar waiting show-bar">
        @if (showState() === 'can') {
          <span>Hand over.{{ nextIn() !== null ? ' Next hand in ' + nextIn() + 's' : '' }}</span>
          <button class="show-btn" (click)="game.showCards()"><app-icon name="eye" /> Show my cards</button>
        } @else {
          <span class="shown"><app-icon name="check" /> Your cards are shown to the table</span>
        }
      </div>
    } @else if (game.state()?.paused) {
      <div class="bar waiting">⏸ Game paused — anyone can resume</div>
    } @else if (waiting()) {
      <div class="bar waiting pre">
        <span>Waiting for <b>{{ waiting() }}</b>…</span>
        @if (canPreAct()) {
          <label class="pre-opt" [class.on]="checkFold()">
            <input type="checkbox" [checked]="checkFold()" (change)="checkFold.set(!checkFold())" />
            <span>Check / Fold</span>
            <small>{{ facingBet() ? 'will fold — there is a bet' : 'checks if no one bets' }}</small>
          </label>
        }
      </div>
    } @else if (nextIn() !== null) {
      <div class="bar waiting">Next hand in <b>{{ nextIn() }}s</b></div>
    } @else {
      <div class="bar waiting">Waiting for players…</div>
    }
  `,
  styles: [`
    :host { display: block; }
    .bar {
      display: flex; flex-direction: column; gap: 10px;
      background: rgba(18, 14, 32, .95); border: 1px solid #3c3360; border-radius: 14px; padding: 10px;
    }
    .waiting { color: #a99fd0; font-size: 14px; padding: 16px 12px; text-align: center; align-items: center; justify-content: center; }
    .waiting b { color: #fff; }
    button {
      border: 0; border-radius: 10px; padding: 12px 10px; font: 700 15px system-ui; color: #fff; cursor: pointer;
      transition: transform .1s, filter .1s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    button:hover { filter: brightness(1.15); }
    button:active { transform: scale(.96); }
    .fold { background: #b91c1c; }
    .check, .call { background: #2563eb; }
    .raise-btn { background: #16a34a; width: 100%; font-size: 16px; }
    .raise { display: flex; flex-direction: column; gap: 8px; }
    .amount-row { display: flex; align-items: stretch; gap: 6px; }
    .step {
      flex: 0 0 44px; height: 44px; padding: 0; border-radius: 10px; background: #2c2547; border: 1px solid #4b4175;
      font-size: 24px; font-weight: 800; line-height: 1;
    }
    .step:disabled { opacity: .35; cursor: default; }
    .money {
      flex: 1; min-width: 0; display: flex; align-items: center; gap: 2px;
      background: #0e0b1a; border: 2px solid #16a34a; border-radius: 10px; padding: 0 8px;
    }
    .money span { color: #4ade80; font-weight: 800; font-size: 18px; }
    .money input {
      width: 100%; min-width: 0; padding: 8px 2px; border: 0; background: transparent; color: #fff; text-align: center;
      font: 800 20px system-ui; outline: none; -moz-appearance: textfield;
    }
    .money input::-webkit-outer-spin-button, .money input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
    .presets { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; }
    .presets button { padding: 7px 0; font-size: 12px; background: #3c3360; border-radius: 8px; }
    .hint { font-size: 11px; color: #a99fd0; text-align: center; margin-top: -2px; }
    .buttons { display: flex; flex-direction: column; gap: 8px; }
    .pair { display: flex; gap: 8px; }
    .pair button { flex: 1; min-width: 0; }
    .show-bar { gap: 10px; }
    .sit-btn { background: #16a34a; font-size: 15px; padding: 10px 16px; }
    .pre { gap: 10px; }
    .pre-opt { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; background: #2c2547; border: 2px solid #4b4175;
      border-radius: 10px; padding: 9px 14px; color: #fff; font-weight: 800; font-size: 15px; cursor: pointer; user-select: none; }
    .pre-opt.on { border-color: #f59e0b; background: #3b2a12; }
    .pre-opt input { width: 20px; height: 20px; accent-color: #f59e0b; margin: 0; }
    .pre-opt small { flex-basis: 100%; text-align: center; color: #a99fd0; font-weight: 600; font-size: 11px; }
    .show-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; background: #7c3aed; font-size: 15px; padding: 10px 18px; }
    .shown { display: inline-flex; align-items: center; gap: 6px; color: #4ade80; font-weight: 700; }
    /* Phones held upright: the panel sits under the table in a fixed-height strip, two columns side by side. */
    @media (orientation: portrait) and (max-width: 900px) {
      :host { height: 100%; }
      .bar { height: 100%; }
      .bar.act { flex-direction: row; align-items: stretch; gap: 8px; padding: 8px; }
      .raise, .buttons { flex: 1 1 0; min-width: 0; justify-content: space-between; }
      .raise { gap: 6px; }
      .hint { display: none; }
      button { padding: 8px 6px; font-size: 14px; }
      .raise-btn { font-size: 14px; flex: 1; }
      .pair { flex: 1; }
      .step { flex-basis: 38px; height: 38px; font-size: 20px; }
      .money input { font-size: 17px; padding: 6px 2px; }
      .presets button { padding: 6px 0; font-size: 11px; }
      .show-bar { flex-direction: row; }
    }
  `],
})
export class ActionBarComponent {
  game = inject(GameService);
  legal = this.game.legal;
  amount = signal(0);
  myChips = computed(() => this.game.me()?.chips ?? 0);
  waiting = computed(() => {
    const s = this.game.state();
    if (!s?.currentPlayerId) return null;
    return s.players.find(p => p.id === s.currentPlayerId)?.name ?? null;
  });

  constructor() {
    // Check / Fold: act as soon as it's your turn (check if free, otherwise fold). Reset every hand.
    effect(() => {
      const s = this.game.state();
      if (!s) return;
      if (s.handNumber !== this.checkFoldHand) {
        this.checkFoldHand = s.handNumber;
        if (this.checkFold()) this.checkFold.set(false);
        return;
      }
      const l = s.legal;
      if (l && this.checkFold()) {
        this.checkFold.set(false);
        this.game.act({ type: l.canCheck ? 'check' : 'fold' });
      }
    });
    const tick = setInterval(() => this.now.set(Date.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));
    // Pre-fill the minimum raise only when a new decision starts — not on every broadcast (chat, media…).
    let lastKey = '';
    effect(() => {
      const l = this.legal();
      const s = this.game.state();
      const key = l && s ? `${s.handNumber}:${s.street}:${l.minRaiseTo}:${l.callAmount}` : '';
      if (l && key !== lastKey) this.amount.set(l.minRaiseTo);
      lastKey = key;
    });
  }

  bigBlind = computed(() => this.game.state()?.settings.bigBlind ?? 2);

  /** Ticks so the next-hand countdown updates. */
  private now = signal(Date.now());
  nextIn = computed(() => {
    const s = this.game.state();
    if (!s || s.nextHandInMs === null || s.paused) return null;
    return Math.max(0, Math.ceil((s.nextHandInMs - (this.now() - this.game.receivedAt())) / 1000));
  });
  /** You're in the room without a seat: your place in line (0 = just watching) and whether the table is full. */
  watching = computed(() => {
    const s = this.game.state();
    const me = s?.spectators.find(w => w.id === s.youId);
    if (!s || !me) return null;
    return { place: me.waiting ? s.spectators.filter(w => w.waiting).findIndex(w => w.id === s.youId) + 1 : 0, full: s.players.length >= s.maxPlayers };
  });

  /** Pre-selected "Check / Fold" for when your turn comes (this hand only). */
  checkFold = signal(false);
  private checkFoldHand = -1;
  /** You're still in this hand and can act later. */
  canPreAct = computed(() => {
    const s = this.game.state();
    const me = this.game.me();
    return !!s && !!me && s.phase === 'playing' && !s.paused && s.street !== 'showdown'
      && me.holeCards.length > 0 && !me.folded && !me.allIn && !s.legal;
  });
  /** Someone has bet more than you, so Check / Fold would fold. */
  facingBet = computed(() => {
    const s = this.game.state();
    const me = this.game.me();
    if (!s || !me) return false;
    return Math.max(0, ...s.players.map(p => p.bet)) > me.bet;
  });

  /** The amount that will actually be sent (typed values are kept inside the allowed range). */
  clamped = computed(() => {
    const l = this.legal();
    return l ? Math.max(l.minRaiseTo, Math.min(this.amount() || l.minRaiseTo, l.maxRaiseTo)) : 0;
  });

  /** Tapping the box selects the number so you can type over it. */
  selectAll(e: Event): void {
    const el = e.target as HTMLInputElement;
    setTimeout(() => el.select());
  }

  /**
   * Between hands: 'can' when you may reveal your cards (you folded, or won without a showdown),
   * 'done' once you have, null otherwise.
   */
  showState = computed<'can' | 'done' | null>(() => {
    const s = this.game.state();
    const me = this.game.me();
    if (!s || !me || s.phase !== 'playing' || s.street !== 'showdown' || s.paused) return null;
    if (me.holeCards.length !== 2) return null;
    if (s.shownIds.includes(me.id)) return 'done';
    const alreadyVisible = s.board.length === 5 && !me.folded && s.runOutFrom < 0;
    return alreadyVisible ? null : 'can';
  });

  /** − / + buttons move by one big blind (from the allowed range). */
  step(direction: 1 | -1): void {
    const l = this.legal();
    if (!l) return;
    const next = this.clamped() + direction * this.bigBlind();
    this.amount.set(Math.max(l.minRaiseTo, Math.min(next, l.maxRaiseTo)));
  }

  /** Typing: keep exactly what was typed until the field loses focus or the raise is sent. */
  typed(value: unknown): void {
    const n = Math.floor(Number(value));
    this.amount.set(Number.isFinite(n) ? n : 0);
  }

  clampAmount(): void {
    const l = this.legal();
    if (l) this.amount.set(Math.max(l.minRaiseTo, Math.min(this.amount() || l.minRaiseTo, l.maxRaiseTo)));
  }

  preset(fraction: number): void {
    const l = this.legal();
    const s = this.game.state();
    if (!l || !s) return;
    const callAmt = l.callAmount;
    const base = l.canBet ? 0 : s.players.reduce((m, p) => Math.max(m, p.bet), 0);
    const target = Math.round(base + (s.totalPot + callAmt) * fraction);
    this.amount.set(Math.max(l.minRaiseTo, Math.min(target, l.maxRaiseTo)));
  }

  raise(): void {
    const l = this.legal();
    if (!l) return;
    const amt = Math.max(l.minRaiseTo, Math.min(this.amount(), l.maxRaiseTo));
    if (amt >= l.maxRaiseTo) this.game.act({ type: 'allin' });
    else this.game.act({ type: l.canBet ? 'bet' : 'raise', amount: amt });
  }
}
