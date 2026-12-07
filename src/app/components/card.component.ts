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
    :host { display: inline-block; }
    .card {
      width: 58px; height: 82px; border-radius: 7px; position: relative;
      box-shadow: 0 3px 8px rgba(0,0,0,.45); user-select: none;
      animation: deal .35s ease-out;
    }
    .card.small { width: 42px; height: 60px; }
    .face { background: linear-gradient(160deg, #fff, #ececec); color: #1b1b1b; }
    .face.red { color: #d42a2a; }
    .face.highlight { box-shadow: 0 0 0 3px #ffd54a, 0 0 18px #ffd54a; transform: translateY(-6px); }
    .face.dim { filter: brightness(.55); }
    .rank { position: absolute; top: 4px; left: 6px; font: 700 18px/1 system-ui, sans-serif; }
    .suit { position: absolute; top: 23px; left: 6px; font-size: 14px; }
    .pip { position: absolute; bottom: 4px; right: 6px; font-size: 30px; line-height: 1; }
    .small .rank { font-size: 14px; top: 3px; left: 4px; }
    .small .suit { top: 18px; left: 4px; font-size: 11px; }
    .small .pip { font-size: 20px; right: 4px; }
    .back {
      background: repeating-linear-gradient(45deg, #6c3cc4 0 6px, #5a2fae 6px 12px);
      border: 3px solid #fff;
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
