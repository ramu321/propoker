import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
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
      <div class="bar">
        @if (l.canBet || l.canRaise) {
          <div class="raise">
            <div class="presets">
              <button (click)="amount.set(l.minRaiseTo)">Min</button>
              <button (click)="preset(0.5)">½ Pot</button>
              <button (click)="preset(0.75)">¾ Pot</button>
              <button (click)="preset(1)">Pot</button>
              <button (click)="amount.set(l.maxRaiseTo)">All-in</button>
            </div>
            <div class="amount-row">
              <button class="step" (click)="step(-1)" [disabled]="amount() <= l.minRaiseTo" aria-label="Decrease">−</button>
              <input class="range" type="range" [min]="l.minRaiseTo" [max]="l.maxRaiseTo" [step]="1"
                     [ngModel]="amount()" (ngModelChange)="amount.set(+$event)" aria-label="Raise amount slider" />
              <button class="step" (click)="step(1)" [disabled]="amount() >= l.maxRaiseTo" aria-label="Increase">+</button>
              <label class="money" title="Type an amount">
                <span>$</span>
                <input type="number" inputmode="numeric" [min]="l.minRaiseTo" [max]="l.maxRaiseTo" [step]="bigBlind()"
                       [ngModel]="amount()" (ngModelChange)="typed($event)" (blur)="clampAmount()"
                       (keydown.enter)="raise()" aria-label="Raise amount" />
              </label>
            </div>
            <div class="hint">
              @if (amount() < l.minRaiseTo) {
                Minimum is \${{ l.minRaiseTo }} — it will be raised to that
              } @else {
                {{ l.canBet ? 'Bet' : 'Raise to' }} \${{ l.minRaiseTo }}–\${{ l.maxRaiseTo }} · type, slide or tap a preset
              }
            </div>
          </div>
        }
        <div class="buttons">
          <button class="fold" (click)="game.act({ type: 'fold' })">Fold</button>
          @if (l.canCheck) {
            <button class="check" (click)="game.act({ type: 'check' })">Check</button>
          } @else {
            <button class="call" (click)="game.act({ type: 'call' })">
              {{ l.callAmount >= myChips() ? 'All-in' : 'Call' }} {{ l.callAmount }}
            </button>
          }
          @if (l.canBet || l.canRaise) {
            <button class="raise-btn" (click)="raise()">
              {{ amount() >= l.maxRaiseTo ? 'All-in' : l.canBet ? 'Bet' : 'Raise to' }} {{ amount() }}
            </button>
          }
        </div>
      </div>
    } @else if (showState(); as show) {
      <div class="bar waiting show-bar">
        @if (show === 'can') {
          <span>Hand over.</span>
          <button class="show-btn" (click)="game.showCards()"><app-icon name="eye" /> Show my cards</button>
        } @else {
          <span class="shown"><app-icon name="check" /> Your cards are shown to the table</span>
        }
      </div>
    } @else if (game.state()?.paused) {
      <div class="bar waiting">⏸ Game paused — anyone can resume</div>
    } @else if (waiting()) {
      <div class="bar waiting">Waiting for {{ waiting() }}…</div>
    }
  `,
  styles: [`
    .bar {
      display: flex; gap: 16px; align-items: flex-end; justify-content: center; flex-wrap: wrap;
      background: rgba(18, 14, 32, .95); border: 1px solid #3c3360; border-radius: 14px; padding: 12px 16px;
    }
    .waiting { color: #a99fd0; font-size: 14px; padding: 18px; }
    .buttons { display: flex; gap: 10px; }
    button {
      border: 0; border-radius: 10px; padding: 12px 22px; font: 700 15px system-ui; color: #fff; cursor: pointer;
      transition: transform .1s, filter .1s;
    }
    button:hover { filter: brightness(1.15); }
    button:active { transform: scale(.96); }
    .fold { background: #b91c1c; }
    .check, .call { background: #2563eb; }
    .raise-btn { background: #16a34a; min-width: 140px; }
    .raise { display: flex; flex-direction: column; gap: 8px; min-width: min(420px, 100%); flex: 1 1 360px; max-width: 520px; }
    .presets { display: flex; gap: 6px; flex-wrap: wrap; }
    .presets button { padding: 7px 11px; font-size: 13px; background: #3c3360; }
    .amount-row { display: flex; align-items: center; gap: 8px; }
    .range { flex: 1; min-width: 90px; accent-color: #16a34a; height: 28px; }
    .step { width: 36px; height: 36px; padding: 0; border-radius: 50%; background: #2c2547; border: 1px solid #3c3360; font-size: 20px; line-height: 1; flex-shrink: 0; }
    .step:disabled { opacity: .4; cursor: default; }
    .money {
      display: flex; align-items: center; gap: 2px; flex-shrink: 0;
      background: #0e0b1a; border: 2px solid #16a34a; border-radius: 10px; padding: 0 8px;
    }
    .money span { color: #4ade80; font-weight: 800; font-size: 17px; }
    .money input {
      width: 92px; padding: 8px 2px; border: 0; background: transparent; color: #fff;
      font: 800 18px system-ui; outline: none; -moz-appearance: textfield;
    }
    .money input::-webkit-outer-spin-button, .money input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
    .hint { font-size: 12px; color: #a99fd0; }
    .show-bar { display: flex; align-items: center; justify-content: center; gap: 14px; padding: 10px 16px; }
    .show-btn { display: inline-flex; align-items: center; gap: 8px; background: #7c3aed; font-size: 15px; padding: 10px 18px; }
    .shown { display: inline-flex; align-items: center; gap: 6px; color: #4ade80; font-weight: 700; }
    @media (max-width: 700px) {
      .bar { flex-direction: column; align-items: stretch; gap: 10px; padding: 10px; }
      .raise { min-width: 0; max-width: none; flex: none; }
      .buttons { justify-content: space-between; }
      .buttons button { flex: 1; padding: 12px 8px; }
      .raise-btn { min-width: 0; }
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
    // Reset the slider only when a new decision starts — not on every broadcast (chat, media…).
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
    const alreadyVisible = s.board.length === 5 && !me.folded;
    return alreadyVisible ? null : 'can';
  });

  /** − / + buttons move by one big blind. */
  step(direction: 1 | -1): void {
    const l = this.legal();
    if (!l) return;
    const next = this.amount() + direction * this.bigBlind();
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
