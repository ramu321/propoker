import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Card } from '../poker/models';
import { PublicPlayer } from '../poker/protocol';
import { CardComponent } from './card.component';
import { VideoTileComponent } from './video-tile.component';

@Component({
  selector: 'app-seat',
  standalone: true,
  imports: [CardComponent, VideoTileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="seat" [class.turn]="isTurn()" [class.folded]="player().folded && handActive()"
         [class.out]="player().sittingOut" [class.winner]="isWinner()" [class.me]="isMe()"
         [class.offline]="!player().connected">
      <div class="tile" [class.has-video]="showVideo()">
        @if (showVideo()) {
          <app-video-tile [stream]="stream()" [mirror]="isMe()" />
        } @else {
          <div class="avatar">{{ player().avatar }}</div>
        }
        <div class="status">
          @if (!player().connected) { <span title="Disconnected">📡</span> }
          @else if (!player().mic) { <span title="Muted">🔇</span> }
        </div>
        <div class="cards">
          @for (c of player().holeCards; track $index) {
            <app-card [card]="c" [faceDown]="!c" [small]="!isMe()" [highlight]="isBest(c)" [dim]="player().folded" />
          }
        </div>
      </div>
      <div class="plate">
        <div class="name">{{ player().name }}{{ isMe() ? ' (you)' : '' }}</div>
        <div class="chips">{{ player().sittingOut && player().chips === 0 ? 'Busted' : '$' + player().chips.toLocaleString() }}</div>
        @if (isDealer()) { <span class="badge dealer">D</span> }
        @if (blind()) { <span class="badge blind">{{ blind() }}</span> }
        @if (isHost()) { <span class="badge host" title="Host">★</span> }
      </div>
      @if (isTurn() && turnFraction() !== null) {
        <div class="timer"><div [style.width.%]="turnFraction()! * 100" [class.low]="turnFraction()! < 0.25"></div></div>
      }
      @if (player().lastAction) {
        <div class="action" [class.fold]="player().lastAction === 'Fold'">{{ player().lastAction }}</div>
      }
      @if (winnerHandName()) { <div class="hand-name">{{ winnerHandName() }}</div> }
    </div>
  `,
  styles: [`
    :host { position: absolute; transform: translate(-50%, -50%); z-index: 2; }
    .seat { display: flex; flex-direction: column; align-items: center; position: relative; transition: opacity .3s; }
    .seat.folded, .seat.out, .seat.offline { opacity: .5; }
    .tile {
      position: relative; width: 110px; height: 82px; border-radius: 14px; overflow: visible;
      display: grid; place-items: center; background: #2c2547; border: 2px solid #3c3360;
      box-shadow: 0 4px 14px rgba(0,0,0,.5); transition: border-color .2s, box-shadow .2s;
    }
    .tile.has-video app-video-tile { border-radius: 12px; overflow: hidden; }
    .me .tile { width: 132px; height: 98px; }
    .turn .tile { border-color: #ffd54a; box-shadow: 0 0 16px rgba(255,213,74,.7); }
    .winner .tile { border-color: #4ade80; box-shadow: 0 0 22px rgba(74,222,128,.9); }
    .avatar { font-size: 40px; }
    .status { position: absolute; top: 4px; left: 6px; font-size: 13px; }
    .cards { position: absolute; bottom: -14px; right: -26px; display: flex; gap: 2px; }
    .me .cards { right: -60px; bottom: -8px; }
    .plate {
      position: relative; margin-top: 6px; text-align: center; min-width: 110px;
      background: rgba(20,16,36,.92); border: 1px solid #3c3360; border-radius: 10px; padding: 3px 10px;
    }
    .name { font-weight: 600; font-size: 12px; color: #fff; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chips { font-size: 13px; color: #ffd54a; font-weight: 700; }
    .badge {
      position: absolute; top: -10px; width: 20px; height: 20px; border-radius: 50%;
      display: grid; place-items: center; font: 800 10px system-ui; box-shadow: 0 2px 4px rgba(0,0,0,.5);
    }
    .dealer { left: -8px; background: #fff; color: #111; }
    .blind { left: 14px; background: #3b82f6; color: #fff; font-size: 8px; }
    .host { right: -8px; background: #7c4dff; color: #fff; }
    .timer { width: 100px; height: 4px; margin-top: 4px; background: rgba(255,255,255,.15); border-radius: 2px; overflow: hidden; }
    .timer div { height: 100%; background: #ffd54a; transition: width .25s linear; }
    .timer div.low { background: #ef4444; }
    .action { position: absolute; bottom: -22px; padding: 2px 10px; border-radius: 10px; font-size: 11px; font-weight: 700; background: #6c3cc4; color: #fff; white-space: nowrap; }
    .action.fold { background: #555; }
    .hand-name { position: absolute; top: -20px; background: #4ade80; color: #062; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 8px; white-space: nowrap; }
    @media (max-width: 700px) {
      .tile { width: 74px; height: 56px; } .me .tile { width: 96px; height: 72px; }
      .avatar { font-size: 28px; } .plate { min-width: 74px; padding: 2px 6px; }
      .cards { right: -18px; } .me .cards { right: -44px; }
    }
  `],
})
export class SeatComponent {
  player = input.required<PublicPlayer>();
  stream = input<MediaStream | null>(null);
  isMe = input(false);
  isHost = input(false);
  isTurn = input(false);
  isDealer = input(false);
  handActive = input(false);
  blind = input<'SB' | 'BB' | null>(null);
  /** 0..1 of the turn clock remaining, or null. */
  turnFraction = input<number | null>(null);
  winnerCards = input<Card[] | null>(null);
  winnerHandName = input<string | null>(null);

  isWinner = computed(() => this.winnerCards() !== null);
  showVideo = computed(() => this.player().cam && !!this.stream());

  isBest(c: Card | null): boolean {
    return !!c && !!this.winnerCards()?.some(w => w.rank === c.rank && w.suit === c.suit);
  }
}
