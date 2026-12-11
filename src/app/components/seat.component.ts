import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Card } from '../poker/models';
import { PublicPlayer } from '../poker/protocol';
import { CardComponent } from './card.component';
import { VideoTileComponent } from './video-tile.component';
import { IconComponent } from './icon.component';

@Component({
  selector: 'app-seat',
  standalone: true,
  imports: [CardComponent, VideoTileComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (isWinner()) {
      <div class="trophy">🏆 {{ winnerAmount() ? '+$' + winnerAmount()!.toLocaleString() : 'WINNER' }}{{ winnerHandName() ? ' · ' + winnerHandName() : '' }}</div>
    }
    <div class="seat" [class.turn]="isTurn()" [class.folded]="player().folded && handActive()"
         [class.out]="player().sittingOut" [class.winner]="isWinner()" [class.me]="isMe()"
         [class.offline]="!player().connected" [class.cards-left]="cardsLeft() && !isMe()">
      <div class="tile" [class.has-video]="showVideo()">
        @if (showVideo()) {
          <app-video-tile [stream]="stream()" [mirror]="isMe()" />
        } @else if (photo()) {
          <img class="photo" [src]="photo()" alt="" />
        } @else {
          <div class="avatar">{{ player().avatar }}</div>
        }
        <div class="status">
          @if (!player().connected) { <span class="st warn" title="Disconnected"><app-icon name="wifi" [off]="true" /></span> }
          @else if (!player().mic) { <span class="st" title="Muted"><app-icon name="mic" [off]="true" /></span> }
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
      @if (isWinner()) {
        <!-- the trophy above the seat names the hand -->
      } @else if (helperText()) {
        <div class="helper" [class.other]="!isMe()" [title]="isMe() ? 'Your current best hand' : 'Their hand'">{{ isMe() ? '💡 ' : '' }}{{ helperText() }}</div>
      }
    </div>
  `,
  styles: [`
    :host { position: absolute; transform: translate(-50%, -50%); z-index: 2; }
    .seat { display: flex; flex-direction: column; align-items: center; position: relative; transition: opacity .3s; }
    .seat.folded, .seat.out, .seat.offline { opacity: .5; }
    /* Sizes come from --seat-w / --card-w-* defined on the table so seats scale with the screen. */
    .tile {
      --sw: var(--seat-w, 110px);
      position: relative; width: var(--sw); height: calc(var(--sw) * .75); border-radius: calc(var(--sw) * .12); overflow: visible;
      display: grid; place-items: center; background: #2c2547; border: 2px solid #3c3360;
      box-shadow: 0 4px 14px rgba(0,0,0,.5); transition: border-color .2s, box-shadow .2s;
    }
    .tile.has-video app-video-tile { border-radius: calc(var(--sw) * .11); overflow: hidden; }
    .me .tile { --sw: calc(var(--seat-w, 110px) * 1.2); }
    .turn .tile { border-color: #ffd54a; box-shadow: 0 0 16px rgba(255,213,74,.7); }
    .winner .tile { border: 3px solid #ffd54a; animation: win-glow 1.1s ease-in-out infinite alternate; }
    .seat.winner { transform: scale(1.08); z-index: 3; opacity: 1 !important; }
    .seat { transition: opacity .3s, transform .3s; }
    .winner .plate { border-color: #ffd54a; background: linear-gradient(135deg, #5a3d00, #2b1d00); }
    .winner .chips { color: #fff3b0; }
    @keyframes win-glow {
      from { box-shadow: 0 0 10px rgba(255,213,74,.6), 0 0 0 0 rgba(255,213,74,.5); }
      to { box-shadow: 0 0 34px rgba(255,213,74,1), 0 0 0 8px rgba(255,213,74,.18); }
    }
    .trophy {
      position: absolute; left: 50%; top: 0; transform: translate(-50%, -135%); z-index: 4; white-space: nowrap;
      background: linear-gradient(135deg, #ffe27a, #f5b70a); color: #3b2500; font: 900 clamp(11px, calc(var(--seat-w, 110px) * .12), 16px) system-ui;
      padding: 3px 12px; border-radius: 999px; box-shadow: 0 4px 14px rgba(0,0,0,.5), 0 0 16px rgba(255,213,74,.7); animation: trophy-pop .5s ease-out;
    }
    @keyframes trophy-pop { from { transform: translate(-50%, -100%) scale(.4); opacity: 0; } to { transform: translate(-50%, -135%) scale(1); opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .winner .tile, .trophy { animation: none; } }
    .photo { width: 100%; height: 100%; object-fit: cover; border-radius: calc(var(--sw) * .11); }
    .avatar { font-size: calc(var(--sw) * .38); }
    .status { position: absolute; top: 4px; left: 4px; z-index: 2; }
    .st { --icon-bg: #dc2626; display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: #dc2626; color: #fff; font-size: 12px; box-shadow: 0 1px 4px rgba(0,0,0,.5); }
    .st.warn { --icon-bg: #b45309; background: #b45309; }
    .cards { position: absolute; bottom: -12%; right: calc(var(--card-w-small, 42px) * -1.1); display: flex; gap: 2px; }
    .cards-left .cards { right: auto; left: calc(var(--card-w-small, 42px) * -1.1); }
    .me .cards { --card-w: var(--card-w-me, 64px); right: calc(var(--card-w-me, 64px) * -1.6); bottom: -6%; }
    .plate {
      position: relative; margin-top: 6px; text-align: center; min-width: var(--seat-w, 110px);
      background: rgba(20,16,36,.92); border: 1px solid #3c3360; border-radius: 10px; padding: 3px 10px;
    }
    .name { font-weight: 600; font-size: clamp(11px, calc(var(--seat-w, 110px) * .11), 15px); color: #fff; max-width: calc(var(--seat-w, 110px) * 1.2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chips { font-size: clamp(12px, calc(var(--seat-w, 110px) * .12), 17px); color: #ffd54a; font-weight: 700; }
    .badge {
      position: absolute; top: -10px; width: 20px; height: 20px; border-radius: 50%;
      display: grid; place-items: center; font: 800 10px system-ui; box-shadow: 0 2px 4px rgba(0,0,0,.5);
    }
    .dealer { left: -8px; background: #fff; color: #111; }
    .blind { left: 14px; background: #3b82f6; color: #fff; font-size: 8px; }
    .host { right: -8px; background: #7c4dff; color: #fff; }
    .timer { width: var(--seat-w, 100px); height: 4px; margin-top: 4px; background: rgba(255,255,255,.15); border-radius: 2px; overflow: hidden; }
    .timer div { height: 100%; background: #ffd54a; transition: width .25s linear; }
    .timer div.low { background: #ef4444; }
    .action { position: absolute; bottom: -22px; padding: 2px 10px; border-radius: 10px; font-size: 11px; font-weight: 700; background: #6c3cc4; color: #fff; white-space: nowrap; }
    .action.fold { background: #555; }
    .helper {
      position: absolute; top: -26px; white-space: nowrap; z-index: 3;
      background: rgba(12,9,26,.92); color: #ffe08a; border: 1px solid rgba(255,213,74,.5);
      font-size: clamp(11px, calc(var(--seat-w, 110px) * .11), 15px); font-weight: 800; padding: 3px 10px; border-radius: 999px;
    }
    .helper.other { color: #fff; border-color: rgba(255,255,255,.35); }
    .hand-name { position: absolute; top: -20px; background: #4ade80; color: #062; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 8px; white-space: nowrap; }
  `],
})
export class SeatComponent {
  player = input.required<PublicPlayer>();
  stream = input<MediaStream | null>(null);
  /** Profile picture (data URL) shown when the camera is off. */
  photo = input<string | null>(null);
  isMe = input(false);
  /** Seats on the right half put their cards on the inner (left) side so they stay on screen. */
  cardsLeft = input(false);
  isHost = input(false);
  isTurn = input(false);
  isDealer = input(false);
  handActive = input(false);
  blind = input<'SB' | 'BB' | null>(null);
  /** 0..1 of the turn clock remaining, or null. */
  turnFraction = input<number | null>(null);
  winnerCards = input<Card[] | null>(null);
  winnerHandName = input<string | null>(null);
  /** What the winner took from the pot. */
  winnerAmount = input<number | null>(null);
  /** Hand helper text for your own seat, e.g. "Two Pair · Kings and 7s". */
  helperText = input<string | null>(null);

  isWinner = computed(() => this.winnerCards() !== null);
  showVideo = computed(() => this.player().cam && !!this.stream());

  isBest(c: Card | null): boolean {
    return !!c && !!this.winnerCards()?.some(w => w.rank === c.rank && w.suit === c.suit);
  }
}
