import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { rankLabel, suitSymbol } from '../poker/deck';
import { Card } from '../poker/models';

@Component({
  selector: 'app-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (card() && !faceDown()) {
      <div class="card face" [class.red]="isRed()" [class.small]="small()" [class.highlight]="highlight()" [class.dim]="dim()">
        <span class="rank">{{ rank() }}</span>
        <span class="suit">{{ suit() }}</span>
        <span class="pip">{{ suit() }}</span>
      </div>
    } @else {
      <div class="card back" [class.small]="small()"></div>
    }
  `,
  styles: [`
    /* Size comes from --card-w set by the parent (board, seat), so cards scale with the table. */
    :host { display: inline-block; --w: var(--card-w, 58px); }
    .card {
      width: var(--w); height: calc(var(--w) * 1.42); border-radius: calc(var(--w) * .12); position: relative;
      box-shadow: 0 3px 8px rgba(0,0,0,.45); user-select: none; font-size: var(--w);
      animation: deal .35s ease-out; transition: transform .2s;
    }
    .card.small { --w: var(--card-w-small, 42px); width: var(--w); height: calc(var(--w) * 1.42); font-size: var(--w); }
    .face { background: linear-gradient(160deg, #fff, #ececec); color: #1b1b1b; }
    .face.red { color: #d42a2a; }
    .face.highlight { box-shadow: 0 0 0 3px #ffd54a, 0 0 18px #ffd54a; transform: translateY(-8%); }
    .face.dim { filter: brightness(.55); }
    .rank { position: absolute; top: 5%; left: 9%; font: 800 .32em/1 system-ui, sans-serif; letter-spacing: -.02em; }
    .suit { position: absolute; top: 30%; left: 10%; font-size: .24em; line-height: 1; }
    .pip { position: absolute; bottom: 5%; right: 8%; font-size: .55em; line-height: 1; }
    .back {
      background: repeating-linear-gradient(45deg, var(--card-back-a, #6c3cc4) 0 6px, var(--card-back-b, #5a2fae) 6px 12px);
      border: calc(var(--w) * .05) solid #fff;
    }
    @keyframes deal { from { transform: translateY(-30px) scale(.6); opacity: 0; } to { transform: none; opacity: 1; } }
  `],
})
export class CardComponent {
  card = input<Card | null | undefined>(null);
  faceDown = input(false);
  small = input(false);
  highlight = input(false);
  dim = input(false);

  rank = computed(() => (this.card() ? rankLabel(this.card()!.rank) : ''));
  suit = computed(() => (this.card() ? suitSymbol(this.card()!.suit) : ''));
  isRed = computed(() => this.card()?.suit === 'h' || this.card()?.suit === 'd');
}
