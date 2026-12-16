import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { VideoTileComponent } from './video-tile.component';
import { GameService } from '../poker/game.service';
import { MediaService } from '../poker/media.service';
import { Card } from '../poker/models';
import { ActionBarComponent } from './action-bar.component';
import { CardComponent } from './card.component';
import { RemoteAudioComponent } from './remote-audio.component';
import { SeatComponent } from './seat.component';
import { IconComponent } from './icon.component';
import { ProfileComponent } from './profile.component';
import { SessionHistoryComponent } from './session-history.component';
import { describeHand } from '../poker/hand-evaluator';
import { AUTO_THEME, THEMES, holidayThemeFor, findTheme, resolveTheme } from '../poker/themes';
import { ProfileService } from '../poker/profile.service';
import { SoundService } from '../poker/sound.service';

export const APP_NAME = 'Poker Pros';

@Component({
  selector: 'app-table',
  standalone: true,
  imports: [SeatComponent, CardComponent, ActionBarComponent, RemoteAudioComponent, FormsModule, ProfileComponent, SessionHistoryComponent, IconComponent, DatePipe, VideoTileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-remote-audio />
    @if (game.state(); as s) {
      <div class="layout" [style]="themeVars()">
        <div class="main">
          <header>
            <button class="ib burger" [class.active]="menuOpen()" (click)="menuOpen.set(!menuOpen())" title="Menu" aria-label="Menu">
              <app-icon name="menu" />
              @if (unread() > 0 && !panelOpen()) { <span class="dot">{{ unread() > 9 ? '9+' : unread() }}</span> }
            </button>
            <div class="title">♠ <span class="hide-sm">{{ appName }} · </span>{{ s.roomId }}</div>
            <div class="meta">
              @if (s.phase === 'playing') { <span class="hide-sm">Hand #{{ s.handNumber }} · </span> }Blinds \${{ s.settings.smallBlind }}/\${{ s.settings.bigBlind }}
              @if (s.paused) { · <b class="paused-tag">Paused</b> }
            </div>
            <div class="spacer"></div>
            @if (!media.micOn()) { <span class="muted-tag" title="Your microphone is muted (menu → Microphone)">🔇</span> }
          </header>

          @if (menuOpen()) {
            <div class="drawer-scrim" (click)="menuOpen.set(false)"></div>
            <nav class="drawer" (keydown.escape)="menuOpen.set(false)">
              <div class="d-head">
                <button class="d-me" (click)="profileTab.set('profile'); menuOpen.set(false)" title="Profile & hand history">
                  <span class="d-avatar">
                    @if (profiles.profile().photo) { <img [src]="profiles.profile().photo" alt="" /> } @else { {{ game.me()?.avatar ?? '🙂' }} }
                  </span>
                  <span><b>{{ profiles.profile().name || 'Profile' }}</b><small>Profile & my hands</small></span>
                </button>
                <button class="d-close" (click)="menuOpen.set(false)" aria-label="Close menu">✕</button>
              </div>

              <div class="d-sec">My seat</div>
              @if (amWatching()) {
                @if (myLinePlace() > 0) {
                  <div class="d-note">In line #{{ myLinePlace() }} — you'll sit down automatically when a seat opens.</div>
                  <button class="d-item" (click)="game.standUp(); menuOpen.set(false)">Just watch (leave the line)</button>
                } @else {
                  <button class="d-item green" (click)="game.sitDown(); menuOpen.set(false)">
                    {{ s.players.length >= s.maxPlayers ? 'Get in line for a seat' : 'Sit down (any open seat)' }}
                  </button>
                }
              } @else if (s.youStandPending) {
                <button class="d-item" (click)="game.sitDown(); menuOpen.set(false)">Stay seated (cancel stand up)</button>
              } @else if (game.me()) {
                @if (canBuyIn()) {
                  <button class="d-item green" (click)="menuOpen.set(false); buyIn()">+ Buy in \${{ s.settings.startingChips.toLocaleString() }}</button>
                }
                <button class="d-item" (click)="game.standUp(); menuOpen.set(false)">Stand up (keep chips, watch)</button>
              }

              <div class="d-sec">Voice & video</div>
              <button class="d-item" (click)="media.toggleMic()">
                <app-icon name="mic" [off]="!media.micOn()" /> Microphone <span class="d-state" [class.on]="media.micOn()">{{ media.micOn() ? 'On' : 'Muted' }}</span>
              </button>
              <button class="d-item" (click)="media.toggleCam()">
                <app-icon name="video" [off]="!media.camOn()" /> Camera <span class="d-state" [class.on]="media.camOn()">{{ media.camOn() ? 'On' : 'Off' }}</span>
              </button>
              <button class="d-item" (click)="sound.setEffects(!sound.effects())">
                <app-icon name="speaker" [off]="!sound.effects()" /> Sound effects <span class="d-state" [class.on]="sound.effects()">{{ sound.effects() ? 'On' : 'Off' }}</span>
              </button>
              <button class="d-item" (click)="profiles.setHandHelper(!profiles.handHelper())">
                <app-icon name="eye" /> Show my hand name <span class="d-state" [class.on]="profiles.handHelper()">{{ profiles.handHelper() ? 'On' : 'Off' }}</span>
              </button>
              <div class="vc">
                <div class="vc-head">Voice connections</div>
                @for (l of voiceLinks(); track l.id) {
                  <div class="vc-row"><span>{{ l.name }}</span><b [class]="'vc-' + l.state">{{ l.label }}</b></div>
                } @empty { <div class="vc-row"><span>Nobody else here yet</span></div> }
                <button class="vc-btn" (click)="media.reconnectAll(); menuOpen.set(false)">Reconnect voice</button>
              </div>

              <div class="d-sec">Table</div>
              <button class="d-item" (click)="togglePanel(); menuOpen.set(false)">
                <app-icon name="chat" /> {{ panelOpen() ? 'Hide chat' : 'Chat, log & money' }}
                @if (unread() > 0 && !panelOpen()) { <span class="d-badge">{{ unread() }}</span> }
              </button>
              <button class="d-item" (click)="copyInvite()">
                <app-icon [name]="copied() ? 'check' : 'link'" /> {{ copied() ? 'Invite link copied!' : 'Copy invite link' }}
              </button>
              @if (s.phase === 'playing') {
                <button class="d-item" (click)="game.pause(!s.paused); menuOpen.set(false)">
                  <app-icon [name]="s.paused ? 'play' : 'pause'" /> {{ s.paused ? 'Resume game' : 'Pause game' }}
                </button>
              }
              <button class="d-item" (click)="historyOpen.set(true); menuOpen.set(false)"><app-icon name="history" /> Table history</button>
              <button class="d-item" (click)="openAdmin(); menuOpen.set(false)"><app-icon name="settings" /> Table controls</button>
              @if (s.spectators.length) {
                <div class="d-note">👀 Watching: {{ watcherNames() }}</div>
              }
              <div class="d-sec">Theme {{ theme().icon }} {{ theme().holiday ? theme().name : '' }}</div>
              <button class="d-item leave" (click)="menuOpen.set(false); game.leave()"><app-icon name="leave" /> Leave table</button>
            </nav>
          }
          @if (!game.connected()) { <div class="toast warn">Reconnecting…</div> }
          @if (media.audioBlocked()) { <div class="toast tap">🔈 Tap anywhere to turn on sound</div> }
          @if (game.error() || media.error(); as msg) { <div class="toast">{{ msg }}</div> }

          @if (announcements().length) {
            <div class="announce" aria-live="polite">
              @for (a of announcements(); track a.id) { <div class="ann" [class.leave]="a.kind === 'leave'">{{ a.text }}</div> }
            </div>
          }

          <div class="stage">
          <div class="table-wrap">
            @if (decorations().length) {
              <div class="decor" aria-hidden="true">
                @for (d of decorations(); track $index) {
                  <span [class]="theme().motion" [style.left.%]="d.x" [style.top.%]="d.y" [style.font-size.px]="d.size"
                        [style.animation-delay.s]="d.delay" [style.animation-duration.s]="d.duration">{{ d.emoji }}</span>
                }
              </div>
            }
            @if (s.spectators.length) {
              <div class="rail" title="Watching — they get the next free seat">
                <div class="rail-head">👀 Watching ({{ s.spectators.length }})</div>
                @for (w of spectatorTiles(); track w.id) {
                  <div class="watcher" [class.me]="w.id === s.youId" [class.offline]="!w.connected">
                    <div class="w-tile">
                      @if (w.cam && w.stream) { <app-video-tile [stream]="w.stream" [mirror]="w.id === s.youId" /> }
                      @else if (w.photo) { <img [src]="w.photo" alt="" /> }
                      @else { <span>{{ w.avatar }}</span> }
                      @if (!w.mic) { <i class="w-mute"><app-icon name="mic" [off]="true" /></i> }
                    </div>
                    <div class="w-name">{{ w.name }}{{ w.id === s.youId ? ' (you)' : '' }}</div>
                    @if (w.waiting) { <div class="w-line">in line</div> }
                  </div>
                }
              </div>
            }
            <div class="table">
              <!-- Ten padded chairs around the rail (players and Sit buttons sit on top). -->
              @for (c of allChairs(); track c.seat) {
                <div class="chair" [style.left.%]="c.cx" [style.top.%]="c.cy" [style.transform]="'translate(-50%, -50%) rotate(' + c.rot + 'deg)'"></div>
              }
              <div class="felt">
                @if (theme().emblem) { <div class="emblem" aria-hidden="true">{{ theme().emblem }}</div> }
                <div class="center">
                  @if (s.phase === 'lobby') {
                    <div class="waiting">
                      <div class="big">{{ s.players.length }} / {{ s.maxPlayers }} seated</div>
                      <div>Share the invite link — friends join with code <b>{{ s.roomId }}</b></div>
                      <div class="muted">Blinds \${{ s.settings.smallBlind }}/\${{ s.settings.bigBlind }} · Buy-in \${{ s.settings.startingChips.toLocaleString() }}</div>
                      <button class="start" [disabled]="s.players.length < 2" (click)="game.start()">
                        {{ s.players.length < 2 ? 'Waiting for a friend…' : 'Deal the cards' }}
                      </button>
                      <div class="muted">Anyone at the table can deal once everyone has joined.</div>
                      @if (amWatching()) {
                        <div class="watching-note">👀 You're watching{{ myLinePlace() > 0 ? ' · #' + myLinePlace() + ' in line for a seat' : '' }}</div>
                      }
                    </div>
                  } @else {
                    <div class="street-name">{{ streetName() }}</div>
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
                      @for (g of boardGroups(); track g.label) {
                        <div class="street" [class.current]="g.current" [class.dealt]="g.dealt">
                          <div class="street-cards">
                            @for (c of g.cards; track $index) {
                              @if (c) { <app-card [card]="c" [highlight]="isWinningCard(c)" [dim]="g.runOut" /> } @else { <div class="slot"></div> }
                            }
                          </div>
                          <div class="street-label">{{ g.label }}{{ g.runOut ? ' · not played' : '' }}</div>
                        </div>
                      }
                    </div>
                    @if (banner(); as b) { <div class="banner">🏆 {{ b }}</div> }
                    @if (nextHandSecs() !== null) {
                      <div class="countdown">Next hand in <b>{{ nextHandSecs() }}s</b></div>
                    }
                    @if (amWatching()) {
                      <div class="watching-note">👀 You're watching{{ myLinePlace() > 0 ? ' · #' + myLinePlace() + ' in line for a seat' : ' · tap Sit down to play' }}</div>
                    }
                  }
                  @if (s.paused) {
                    <div class="paused">
                      <div class="big">⏸ Game paused</div>
                      <div>by {{ s.pausedBy }}</div>
                      <button class="start" (click)="game.pause(false)">▶ Resume</button>
                    </div>
                  }
                </div>
              </div>

              <!-- Open seats: watchers pick one to sit in. -->
              @if (amWatching()) {
                @for (c of emptyChairs(); track c.seat) {
                  <button class="sit-here" [style.left.%]="c.x" [style.top.%]="c.y" (click)="game.sitDown(c.seat)" [title]="'Take seat ' + (c.seat + 1)">
                    Sit<br />down
                  </button>
                }
              }

              @for (seat of seats(); track seat.player.id) {
                <app-seat
                  [style.left.%]="seat.x" [style.top.%]="seat.y"
                  [player]="seat.player" [stream]="seat.stream" [photo]="seat.photo"
                  [isMe]="seat.player.id === s.youId" [cardsLeft]="seat.x > 55" [isHost]="seat.player.id === s.hostId"
                  [isTurn]="s.currentPlayerId === seat.player.id"
                  [isDealer]="s.phase === 'playing' && seat.index === s.dealerIndex"
                  [handActive]="s.phase === 'playing'"
                  [blind]="s.phase !== 'playing' ? null : seat.index === s.smallBlindIndex ? 'SB' : seat.index === s.bigBlindIndex ? 'BB' : null"
                  [turnFraction]="s.currentPlayerId === seat.player.id ? turnFraction() : null"
                  [winnerCards]="seat.winner ? seat.winner.bestCards : null"
                  [winnerAmount]="seat.winner?.amount ?? null"
                  [winnerHandName]="seat.winner?.handName || null"
                  [helperText]="seat.player.id === s.youId ? myHand() : shownHand(seat.player)" />
                @if (seat.player.bet > 0) {
                  <div class="bet" [style.left.%]="seat.bx" [style.top.%]="seat.by">
                    <span class="chip"></span>\${{ seat.player.bet.toLocaleString() }}
                  </div>
                }
              }
            </div>
          </div>

          <!-- Betting panel beside the table (under it on phones held upright): fixed size, so the board never jumps. -->
          @if (s.phase === 'playing') {
            <div class="controls">
              @if (needsRebuy()) {
                <div class="rebuy">
                  <span>You're out of chips!</span>
                  <button (click)="game.rebuy()">Buy in \${{ s.settings.startingChips.toLocaleString() }}</button>
                  <small>You'll be dealt in from the next hand.</small>
                </div>
              } @else {
                <app-action-bar />
              }
            </div>
          }
          </div>
        </div>

        @if (panelOpen()) { <div class="scrim hide-lg" (click)="togglePanel()"></div> }
        <aside class="panel" [class.open]="panelOpen()">
          <div class="tabs">
            <button [class.active]="tab() === 'chat'" (click)="tab.set('chat')">Chat</button>
            <button [class.active]="tab() === 'log'" (click)="tab.set('log')">Log</button>
            <button [class.active]="tab() === 'money'" (click)="tab.set('money')">Money</button>
            <button class="close" (click)="togglePanel()" title="Hide">✕</button>
          </div>
          <div class="entries" #scroller>
            @if (tab() === 'chat') {
              @for (m of s.chat; track m.id) {
                @if (m.system) {
                  <div class="msg sys" [class.leave]="m.system === 'leave'"><span class="time">{{ m.at | date: 'h:mm a' }}</span>{{ m.text }}</div>
                } @else {
                  <div class="msg" [class.mine]="m.from === s.youId"><span class="time">{{ m.at | date: 'h:mm a' }}</span><b>{{ m.name }}</b> {{ m.text }}</div>
                }
              } @empty { <div class="muted">Say hi 👋</div> }
            } @else if (tab() === 'log') {
              <button class="hist-link" (click)="historyOpen.set(true)">📜 Full table history (saved on server)</button>
              @for (l of s.log; track l.id) {
                <div [class.sep]="l.text.startsWith('—')">@if (l.at) { <span class="time">{{ l.at | date: 'h:mm:ss a' }}</span> }{{ l.text }}</div>
              }
            } @else {
              <div class="money">
                <div class="m-row m-head"><span>Player</span><span>Buy-in</span><span>Now</span><span>+/−</span></div>
                @for (r of s.ledger; track r.name) {
                  <div class="m-row" [class.gone]="!r.present">
                    <span class="m-name">{{ r.name }}{{ r.present ? '' : ' (left)' }}</span>
                    <span>\${{ r.buyIn.toLocaleString() }}</span>
                    <span>\${{ r.chips.toLocaleString() }}</span>
                    <b [class.pos]="r.chips > r.buyIn" [class.neg]="r.chips < r.buyIn">{{ signedMoney(r.chips - r.buyIn) }}</b>
                  </div>
                } @empty { <div class="muted">Nobody has bought in yet.</div> }
                <p class="muted">This session: buy-in includes rebuys; "Now" is current chips (or what they left with).</p>
              </div>
            }
          </div>
          @if (tab() === 'chat') {
            <form class="chat-input" (ngSubmit)="sendChat()">
              <input [(ngModel)]="draft" name="draft" maxlength="300" placeholder="Message the table…" autocomplete="off" />
              <button type="submit">Send</button>
            </form>
          }
        </aside>

        @if (historyOpen()) {
          <app-session-history (closed)="historyOpen.set(false)" />
        }
        @if (profileTab(); as t) {
          <app-profile [initialTab]="t" (closed)="profileTab.set(null)" />
        }
        @if (adminOpen()) {
          <div class="modal-scrim" (click)="adminOpen.set(false)">
            <div class="modal" (click)="$event.stopPropagation()">
              <button class="modal-x" (click)="adminOpen.set(false)" aria-label="Close" title="Close">✕</button>
              <h2>⚙ Table controls</h2>
              <p class="muted">Anyone at the table can use these.</p>
              @if (s.named) {
                <p class="muted">Permanent room: <b>{{ inviteLinkText() }}</b> — friends also need the PIN.</p>
              }
              <button class="pause-btn alt" (click)="historyOpen.set(true); adminOpen.set(false)">📜 Table history</button>
              @if (s.phase === 'playing') {
                <button class="pause-btn" (click)="game.pause(!s.paused); adminOpen.set(false)">
                  {{ s.paused ? '▶ Resume game' : '⏸ Pause game' }}
                </button>
              }
              <h3>Timing</h3>
              <div class="grid">
                <label>Seconds between hands<input type="number" min="2" max="60" [(ngModel)]="adminDelay" /></label>
                <label>Seconds to act<input type="number" min="10" max="120" [(ngModel)]="adminTurn" /></label>
              </div>
              <button class="pause-btn alt" (click)="saveTiming()">Save timing (no reset needed)</button>
              <h3>Table theme</h3>
              <p class="muted">Changes the board for everyone at the table.</p>
              <div class="themes">
                <button class="swatch" [class.sel]="s.settings.theme === autoId" (click)="game.setTheme(autoId)" title="Follows holidays automatically">
                  <span class="dot-felt auto">✨</span><span class="t-name">Auto</span>
                  <span class="t-sub">{{ autoLabel() }}</span>
                </button>
                @for (t of themes; track t.id) {
                  <button class="swatch" [class.sel]="s.settings.theme === t.id" (click)="game.setTheme(t.id)" [title]="t.name">
                    <span class="dot-felt" [style.background]="'radial-gradient(circle, ' + t.felt[0] + ', ' + t.felt[2] + ')'" [style.border-color]="t.rail">{{ t.icon }}</span>
                    <span class="t-name">{{ t.name }}</span>
                  </button>
                }
              </div>
              @if (s.named) {
                <h3>Permanent room</h3>
                <div class="pin-row">
                  <input type="password" inputmode="numeric" maxlength="8" placeholder="New PIN (4–8 digits)" [(ngModel)]="newPin" />
                  <button class="pause-btn alt small" [disabled]="!validNewPin()" (click)="changePin()">Change PIN</button>
                </div>
                @if (roomMsg(); as m) { <p class="muted">{{ m }}</p> }
                <button class="danger full" (click)="deleteRoom()">Delete this room permanently</button>
              }
              <h3>Reset chips &amp; restart</h3>
              <p class="muted">Gives every player a fresh stack and returns to the lobby. Use it once everyone has joined, then press <b>Deal the cards</b>.</p>
              <div class="grid">
                <label>Small blind ($)<input type="number" min="1" [(ngModel)]="adminSb" /></label>
                <label>Big blind ($)<input type="number" min="2" [(ngModel)]="adminBb" /></label>
                <label class="wide">Buy-in for everyone ($)<input type="number" min="1" [(ngModel)]="adminBuyIn" /></label>
              </div>
              @if (s.phase === 'playing') {
                <p class="warn-text">A hand is in progress. Resetting cancels it and returns all bets.</p>
              }
              <div class="actions">
                <button class="ghost" (click)="adminOpen.set(false)">Cancel</button>
                <button class="danger" (click)="confirmReset()">Reset chips &amp; restart</button>
              </div>
              @if (s.phase === 'lobby') {
                <button class="start full" [disabled]="s.players.length < 2" (click)="game.start(); adminOpen.set(false)">
                  Start game now ({{ s.players.length }} players)
                </button>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; height: 100dvh; }
    .layout { display: flex; height: 100%; background: var(--page-bg, transparent); transition: background .6s; }
    .emblem { position: absolute; inset: 0; display: grid; place-items: center; font-size: min(34cqh, 22cqw); opacity: .09; pointer-events: none; filter: grayscale(.2); }
    .center { position: relative; z-index: 1; }
    /* Theme decorations drifting behind the table. */
    .decor { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 0; }
    .decor span { position: absolute; opacity: .5; will-change: transform; animation-timing-function: linear; animation-iteration-count: infinite; }
    .decor .fall { top: -8% !important; animation-name: fall; }
    .decor .rise { top: 105% !important; animation-name: rise; }
    .decor .float { animation-name: drift; animation-timing-function: ease-in-out; animation-direction: alternate; }
    @keyframes fall { from { transform: translate(0, 0) rotate(0); } to { transform: translate(6vw, 115cqh) rotate(220deg); } }
    @keyframes rise { from { transform: translate(0, 0); opacity: 0; } 15% { opacity: .55; } to { transform: translate(-4vw, -118cqh); opacity: 0; } }
    @keyframes drift { from { transform: translate(-2vw, 0) scale(.9); opacity: .25; } to { transform: translate(2vw, -6cqh) scale(1.1); opacity: .6; } }
    @media (prefers-reduced-motion: reduce) { .decor span { animation: none !important; } }
    .table-wrap { container-type: size; }
    .main { flex: 1; display: flex; flex-direction: column; min-width: 0; padding: 6px 10px 4px; position: relative; }
    .burger { position: relative; }
    .title { overflow: hidden; text-overflow: ellipsis; }
    .paused-tag { color: #fbbf24; }
    .muted-tag { font-size: 18px; }
    .drawer-scrim { position: fixed; inset: 0; z-index: 35; background: rgba(5,3,12,.55); animation: fade .15s; }
    .drawer {
      position: fixed; top: 0; left: 0; bottom: 0; z-index: 36; width: min(320px, 88vw); overflow-y: auto;
      background: #161127; border-right: 1px solid #3c3360; box-shadow: 12px 0 40px rgba(0,0,0,.6);
      display: flex; flex-direction: column; gap: 4px; padding: 12px 12px 18px; animation: slide-in .2s ease-out;
    }
    @keyframes slide-in { from { transform: translateX(-100%); } to { transform: none; } }
    @keyframes fade { from { opacity: 0; } }
    .d-head { display: flex; align-items: center; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid #2a2342; margin-bottom: 4px; }
    .d-me { all: unset; flex: 1; display: flex; align-items: center; gap: 10px; cursor: pointer; padding: 6px; border-radius: 10px; }
    .d-me:hover { background: #221b3a; }
    .d-me b { display: block; color: #fff; font-size: 15px; }
    .d-me small { color: #a99fd0; font-size: 12px; }
    .d-avatar { width: 42px; height: 42px; border-radius: 50%; background: #2c2547; display: grid; place-items: center; font-size: 22px; overflow: hidden; flex-shrink: 0; }
    .d-avatar img { width: 100%; height: 100%; object-fit: cover; }
    .d-close { background: none; border: 0; color: #a99fd0; font-size: 18px; cursor: pointer; padding: 6px 8px; }
    .d-sec { color: #8b82b3; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; margin: 10px 4px 2px; }
    .d-item {
      display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; background: transparent; border: 0; color: #e8e4ff;
      font: 600 14px system-ui; padding: 10px 10px; border-radius: 10px; cursor: pointer;
    }
    .d-item:hover { background: #221b3a; }
    .d-item app-icon { width: 20px; height: 20px; flex-shrink: 0; }
    .d-item.green { background: #15803d; color: #fff; justify-content: center; }
    .d-item.green:hover { background: #16a34a; }
    .d-item.leave { color: #fca5a5; margin-top: 8px; border-top: 1px solid #2a2342; border-radius: 0 0 10px 10px; }
    .d-state { margin-left: auto; font-size: 12px; font-weight: 800; color: #f87171; }
    .d-state.on { color: #4ade80; }
    .d-badge { margin-left: auto; background: #dc2626; color: #fff; border-radius: 999px; font-size: 11px; padding: 1px 7px; }
    .d-note { color: #c4b5fd; font-size: 12px; padding: 4px 10px; }
    .drawer .vc { border-top: 0; margin: 2px 0 0; padding: 4px 10px; min-width: 0; }
    header { display: flex; align-items: center; gap: 8px; }
    .title { font-size: 19px; font-weight: 800; color: #fff; white-space: nowrap; }
    .code { background: #2c2547; border: 1px solid #3c3360; color: #e8e4ff; border-radius: 8px; padding: 6px 10px; cursor: pointer; font-size: 13px; }
    .meta { color: #a99fd0; font-size: 13px; }
    .spacer { flex: 1; }
    .round, .pill { height: 38px; min-width: 38px; border-radius: 19px; border: 1px solid #3c3360; background: #2c2547; color: #fff; font-size: 17px; cursor: pointer; position: relative; padding: 0 9px; }
    .round.off { background: #7f1d1d; border-color: #b91c1c; }
    .round.warn { background: #92400e; border-color: #f59e0b; }
    /* Circular icon buttons: white ring + solid glyph; red when switched off. */
    .ib {
      --icon-bg: #1a1530;
      position: relative; flex-shrink: 0; width: 40px; height: 40px; border-radius: 50%;
      display: inline-grid; place-items: center; padding: 0; cursor: pointer; font-size: 19px;
      color: #fff; background: var(--icon-bg); border: 2px solid rgba(255,255,255,.85);
      transition: background .15s, border-color .15s, transform .1s;
    }
    .ib:hover { --icon-bg: #2c2547; }
    .ib:active { transform: scale(.94); }
    .ib.off { --icon-bg: #dc2626; border-color: #dc2626; }
    .ib.active { --icon-bg: #3b2a6b; border-color: #a78bfa; }
    .ib.warn { --icon-bg: #b45309; border-color: #f59e0b; }
    .ib.leave:hover { --icon-bg: #7f1d1d; border-color: #f87171; }
    .code { display: inline-flex; align-items: center; gap: 6px; }
    .sound-wrap { position: relative; }
    .menu { position: absolute; right: -60px; top: 46px; z-index: 30; background: #161127; border: 1px solid #3c3360; border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; min-width: 180px; box-shadow: 0 10px 30px rgba(0,0,0,.6); font-size: 14px; }
    .menu label { display: flex; gap: 8px; align-items: center; color: #e8e4ff; white-space: nowrap; cursor: pointer; }
    .menu .test { background: #2c2547; border: 1px solid #3c3360; color: #fff; border-radius: 8px; padding: 6px; cursor: pointer; }
    .me-btn { width: 38px; height: 38px; border-radius: 50%; border: 2px solid #7c4dff; background: #2c2547; overflow: hidden; padding: 0; font-size: 20px; cursor: pointer; flex-shrink: 0; }
    .me-btn img { width: 100%; height: 100%; object-fit: cover; }
    .round.active { border-color: #7c4dff; }
    .pill.admin { font-size: 14px; font-weight: 700; background: #3b2a6b; border-color: #7c4dff; }
    .dot { position: absolute; top: -4px; right: -4px; background: #e11d48; color: #fff; font: 800 10px/16px system-ui; min-width: 16px; height: 16px; border-radius: 8px; padding: 0 3px; }
    .ghost { background: transparent; border: 1px solid #3c3360; color: #cfc6f5; padding: 8px 12px; border-radius: 8px; cursor: pointer; }
    .toast { position: absolute; top: 56px; left: 50%; transform: translateX(-50%); z-index: 10; background: #312a52; color: #fff; padding: 8px 16px; border-radius: 10px; font-size: 13px; box-shadow: 0 6px 20px rgba(0,0,0,.5); }
    .toast.warn { background: #92400e; top: 96px; }
    .toast.tap { background: #7c3aed; top: 136px; cursor: pointer; }

    /* The table fills every pixel left over by the header and action bar.
       All sizes below are relative to the table box (container query units), so
       hiding the chat or rotating a phone makes the board, cards and seats grow. */
    .stage { flex: 1; min-height: 0; display: flex; gap: 8px; }
    .table-wrap { flex: 1; min-height: 0; min-width: 0; position: relative; }
    .table {
      position: absolute; inset: 0; container-type: size;
      --seat-w: clamp(64px, min(11cqw, 15cqh), 190px);
      --card-w: clamp(34px, min(10.5cqw, 15cqh), 130px);
      --card-w-small: clamp(24px, min(3.6cqw, 6.5cqh), 62px);
      --card-w-me: clamp(34px, min(5.5cqw, 10cqh), 96px);
    }
    .felt {
      position: absolute; inset: 15% 10%; border-radius: 999px;
      background: radial-gradient(ellipse at center, var(--felt-1, #3a8b5c) 0%, var(--felt-2, #1f6b40) 55%, var(--felt-3, #154d2e) 100%);
      border: clamp(6px, 1.4cqmin, 16px) solid var(--rail, #4a2f1e);
      box-shadow: inset 0 0 40px rgba(0,0,0,.6), 0 0 0 4px var(--rail-edge, #2a1a10), 0 20px 50px rgba(0,0,0,.6);
      transition: background .6s, border-color .6s;
      display: grid; place-items: center;
    }
    .center { display: flex; flex-direction: column; align-items: center; gap: clamp(6px, 1.5cqh, 16px); text-align: center; }
    .waiting { color: #e8f5ec; display: flex; flex-direction: column; gap: 8px; align-items: center; font-size: clamp(13px, 2cqh, 17px); padding: 0 10px; }
    .waiting .big { font-size: clamp(20px, 4cqh, 34px); font-weight: 800; }
    .start { margin-top: 6px; padding: 12px 26px; border: 0; border-radius: 12px; font: 800 16px system-ui; color: #fff; background: linear-gradient(135deg, #7c4dff, #5a2fae); cursor: pointer; }
    .start:disabled { opacity: .6; cursor: default; }
    .start.full { width: 100%; margin-top: 12px; }
    .muted { color: #a99fd0; font-size: 13px; }
    .pot {
      display: flex; gap: 14px; background: rgba(0,0,0,.45); color: var(--accent, #ffd54a); font-weight: 900;
      padding: .25em .9em; border-radius: 999px; font-size: clamp(20px, 4.4cqh, 40px);
      box-shadow: inset 0 0 0 2px rgba(255,213,74,.35); text-shadow: 0 2px 6px rgba(0,0,0,.5);
    }
    .street-name { color: rgba(255,255,255,.75); font-weight: 800; letter-spacing: .18em; text-transform: uppercase; font-size: clamp(11px, 1.8cqh, 16px); }
    .board { display: flex; gap: clamp(8px, 1.6cqw, 22px); align-items: flex-start; }
    .street { display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .street-cards { display: flex; gap: clamp(4px, .8cqw, 12px); }
    .street-label {
      font-size: clamp(10px, 1.6cqh, 15px); font-weight: 800; letter-spacing: .14em; text-transform: uppercase;
      color: rgba(255,255,255,.35); border-top: 2px solid rgba(255,255,255,.18); padding-top: 3px; width: 100%; text-align: center;
    }
    .street.dealt .street-label { color: rgba(255,255,255,.75); border-color: rgba(255,255,255,.45); }
    .street.current .street-label { color: var(--accent, #ffd54a); border-color: var(--accent, #ffd54a); }
    .paused { position: absolute; inset: 0; border-radius: 999px; background: rgba(8,5,20,.72); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: #fff; z-index: 3; }
    .paused .big { font-size: clamp(20px, 4.5cqh, 38px); font-weight: 900; }
    .slot { width: var(--card-w); height: calc(var(--card-w) * 1.42); border-radius: calc(var(--card-w) * .12); border: 2px dashed rgba(255,255,255,.18); }
    .banner { background: linear-gradient(135deg, rgba(120,80,0,.92), rgba(60,40,0,.92)); color: #ffe27a; font-weight: 900; padding: 8px 18px; border-radius: 12px;
      border: 2px solid #ffd54a; box-shadow: 0 0 24px rgba(255,213,74,.55); animation: pop .4s; font-size: clamp(14px, 2.6cqh, 24px); max-width: 64cqw; text-shadow: 0 1px 3px rgba(0,0,0,.6); }
    .bet { position: absolute; transform: translate(-50%, -50%); z-index: 1; display: flex; align-items: center; gap: 4px; color: #fff; font-weight: 700; font-size: clamp(12px, 1.8cqh, 16px); background: rgba(0,0,0,.4); padding: 2px 8px 2px 3px; border-radius: 12px; }
    .chip { width: 16px; height: 16px; border-radius: 50%; background: radial-gradient(circle, #fff 30%, #e11d48 32%); border: 2px dashed #fff; }
    .controls { flex: 0 0 clamp(230px, 22vw, 290px); min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; padding: 0 0 6px; }
    .rebuy { display: flex; flex-direction: column; gap: 10px; align-items: stretch; text-align: center; color: #fff; font-weight: 600;
      background: rgba(18, 14, 32, .95); border: 1px solid #3c3360; border-radius: 14px; padding: 14px; }
    @media (orientation: portrait) and (max-width: 900px) {
      .stage { flex-direction: column; gap: 4px; }
      .controls { flex: 0 0 112px; justify-content: stretch; padding: 0 0 2px; }
      .rebuy { height: 100%; justify-content: center; flex-direction: row; align-items: center; }
    }
    .announce { position: absolute; top: 54px; left: 50%; transform: translateX(-50%); z-index: 12; display: flex; flex-direction: column;
      align-items: center; gap: 6px; pointer-events: none; }
    .ann { background: rgba(22, 101, 52, .95); color: #fff; font-weight: 800; padding: 8px 18px; border-radius: 999px; font-size: 15px;
      box-shadow: 0 8px 24px rgba(0,0,0,.5); border: 1px solid rgba(74,222,128,.6); white-space: nowrap;
      animation: pop .3s, ann-out .5s ease-in 3.5s forwards; }
    .ann.leave { background: rgba(127, 29, 29, .95); border-color: rgba(248,113,113,.6); }
    @keyframes ann-out { to { opacity: 0; transform: translateY(-8px); } }
    .msg.sys { color: #86efac; font-style: italic; font-size: 12px; }
    .time { color: #6f6796; font-size: 10px; font-style: normal; margin-right: 6px; font-variant-numeric: tabular-nums; }
    .countdown { background: rgba(0,0,0,.5); color: #e8e4ff; padding: 4px 14px; border-radius: 999px; font-size: clamp(12px, 2cqh, 17px); }
    .countdown b { color: var(--accent, #ffd54a); font-variant-numeric: tabular-nums; }
    .watching-note { background: rgba(124,77,255,.35); color: #fff; padding: 4px 12px; border-radius: 999px; font-size: clamp(11px, 1.8cqh, 15px); font-weight: 700; }
    .money { display: flex; flex-direction: column; gap: 4px; }
    .m-row { display: grid; grid-template-columns: 1.4fr 1fr 1fr 1fr; gap: 6px; align-items: center; padding: 5px 6px; border-radius: 6px; background: #0e0b1a; font-variant-numeric: tabular-nums; }
    .m-row span:not(.m-name), .m-row b { text-align: right; }
    .m-head { background: none; color: #8b82b3; font-size: 11px; font-weight: 700; text-transform: uppercase; }
    .m-name { color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .m-row.gone { opacity: .6; }
    .pos { color: #4ade80; } .neg { color: #f87171; }
    .rail { position: absolute; left: 4px; top: 4px; z-index: 4; display: flex; flex-direction: column; gap: 6px; max-height: 30%; overflow-y: auto;
      background: rgba(12,9,26,.75); border: 1px solid #3c3360; border-radius: 12px; padding: 6px; width: clamp(84px, 9cqw, 120px); }
    .rail-head { color: #c4b5fd; font-size: 11px; font-weight: 800; text-align: center; }
    .watcher { display: flex; flex-direction: column; align-items: center; gap: 2px; }
    .watcher.offline { opacity: .5; }
    .w-tile { position: relative; width: 100%; aspect-ratio: 4 / 3; border-radius: 8px; overflow: hidden; background: #2c2547; display: grid; place-items: center; font-size: 26px; border: 2px solid #3c3360; }
    .watcher.me .w-tile { border-color: #7c4dff; }
    .w-tile img, .w-tile app-video-tile { width: 100%; height: 100%; object-fit: cover; }
    .w-mute { position: absolute; top: 2px; left: 2px; --icon-bg: #dc2626; background: #dc2626; color: #fff; border-radius: 50%; width: 18px; height: 18px; display: grid; place-items: center; font-size: 10px; font-style: normal; }
    .vc { border-top: 1px solid #3c3360; margin-top: 4px; padding-top: 8px; display: flex; flex-direction: column; gap: 4px; min-width: 210px; }
    .vc-head { color: #a99fd0; font-size: 11px; font-weight: 800; text-transform: uppercase; }
    .vc-row { display: flex; justify-content: space-between; gap: 10px; font-size: 13px; color: #e8e4ff; }
    .vc-row b { font-size: 12px; }
    .vc-connected, .vc-relay { color: #4ade80; }
    .vc-connecting { color: #fcd34d; }
    .vc-failed { color: #f87171; }
    .vc-btn { margin-top: 4px; background: #3c3360; border: 0; color: #fff; border-radius: 8px; padding: 7px; font-weight: 700; cursor: pointer; }
    .w-line { color: #fcd34d; font-size: 10px; font-weight: 700; }
    .seat-btn { border: 1px solid #4b4175; background: #2c2547; color: #fff; font: 700 13px system-ui; padding: 7px 12px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
    .seat-btn:hover:not(:disabled) { filter: brightness(1.2); }
    .seat-btn.buy { background: #15803d; border-color: #22c55e; }
    /* Padded chair: back rest on the outside, seat cushion tucked under the rail. */
    .chair {
      position: absolute; width: calc(var(--seat-w, 110px) * 1.15); height: calc(var(--seat-w, 110px) * .55); pointer-events: none;
      border-radius: 46% 46% 38% 38% / 60% 60% 40% 40%;
      background:
        repeating-linear-gradient(90deg, transparent 0 22%, rgba(255,255,255,.05) 22% 23%, transparent 23% 33%),
        radial-gradient(ellipse at 50% 30%, #3a3a3e 0%, #1c1c1f 55%, #070708 100%);
      box-shadow: inset 0 2px 2px rgba(255,255,255,.16), inset 0 -6px 10px rgba(0,0,0,.8), 0 6px 14px rgba(0,0,0,.75);
    }
    .chair::after {
      content: ''; position: absolute; left: 6%; right: 6%; bottom: -14%; height: 36%;
      border-radius: 0 0 50% 50% / 0 0 100% 100%;
      background: linear-gradient(to bottom, #151517, #050506); box-shadow: 0 4px 8px rgba(0,0,0,.7);
    }
    /* Round "Sit down" button on open seats (watchers only). */
    .sit-here {
      position: absolute; transform: translate(-50%, -50%); z-index: 2; cursor: pointer;
      width: calc(var(--seat-w, 110px) * .78); aspect-ratio: 1; border-radius: 50%;
      border: clamp(2px, calc(var(--seat-w, 110px) * .028), 4px) solid #e6e6e6;
      background: radial-gradient(circle at 50% 35%, #2b2b2e 0%, #0b0b0c 70%, #000 100%);
      color: #fff; font: 800 clamp(11px, calc(var(--seat-w, 110px) * .15), 20px) / 1.1 system-ui; text-align: center;
      box-shadow: 0 6px 16px rgba(0,0,0,.7), inset 0 1px 2px rgba(255,255,255,.2);
      transition: transform .12s, border-color .15s, box-shadow .15s;
    }
    .sit-here:hover { border-color: #4ade80; box-shadow: 0 0 0 3px rgba(74,222,128,.35), 0 6px 16px rgba(0,0,0,.7); transform: translate(-50%, -50%) scale(1.06); }
    .sit-here:active { transform: translate(-50%, -50%) scale(.97); }
    .rebuy small { color: #a99fd0; font-weight: 500; font-size: 12px; }
    .seat-btn.sit { background: #16a34a; border-color: #22c55e; }
    .seat-btn.sit:disabled { background: #3c3360; border-color: #4b4175; cursor: default; }
    .seat-btn.pending { background: #92400e; border-color: #f59e0b; }
    .watching-chip { color: #c4b5fd; font-size: 13px; font-weight: 700; padding: 0 4px; cursor: default; white-space: nowrap; }
    @media (max-width: 560px) { .seat-btn { padding: 6px 9px; font-size: 12px; } }
    .w-name { color: #e8e4ff; font-size: 11px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .msg.sys.leave { color: #fca5a5; }
    .rebuy button { background: #16a34a; color: #fff; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 700; cursor: pointer; }

    .panel { width: 300px; flex-shrink: 0; background: #120e20; border-left: 1px solid #2a2342; display: none; flex-direction: column; }
    .panel.open { display: flex; }
    .tabs { display: flex; border-bottom: 1px solid #2a2342; }
    .tabs button { flex: 1; background: none; border: 0; color: #a99fd0; padding: 12px; font-weight: 700; cursor: pointer; }
    .tabs button.active { color: #fff; box-shadow: inset 0 -2px #7c4dff; }
    .tabs .close { flex: 0 0 44px; }
    .entries { flex: 1; overflow-y: auto; padding: 10px 14px; font-size: 13px; color: #b6add8; display: flex; flex-direction: column; gap: 5px; }
    .entries .sep { color: #ffd54a; margin-top: 8px; font-weight: 700; }
    .msg b { color: #c4b5fd; margin-right: 4px; }
    .msg.mine b { color: #4ade80; }
    .chat-input { display: flex; gap: 6px; padding: 10px; border-top: 1px solid #2a2342; }
    .chat-input input { flex: 1; padding: 9px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 16px; }
    .chat-input button { background: #7c4dff; border: 0; color: #fff; border-radius: 8px; padding: 0 14px; font-weight: 700; cursor: pointer; }

    .modal-x {
      position: sticky; top: 0; float: right; margin: -6px -6px 0 8px; z-index: 2; width: 36px; height: 36px; border-radius: 50%;
      border: 1px solid #3c3360; background: #221b3a; color: #e8e4ff; font-size: 16px; cursor: pointer; display: grid; place-items: center;
    }
    .modal-x:hover { background: #3c3360; color: #fff; }
    .modal-scrim { position: fixed; inset: 0; z-index: 40; background: rgba(5,3,12,.7); display: grid; place-items: center; padding: 16px; }
    .modal { width: min(420px, 100%); max-height: calc(100dvh - 32px); overflow-y: auto; background: #161127; border: 1px solid #3c3360; border-radius: 16px; padding: 20px; box-shadow: 0 30px 60px rgba(0,0,0,.6); color: #e8e4ff; }
    .modal h2 { margin: 0 0 6px; font-size: 18px; }
    .modal h3 { margin: 16px 0 2px; font-size: 15px; }
    .modal { width: min(520px, 100%); }
    .themes { display: grid; grid-template-columns: repeat(auto-fill, minmax(86px, 1fr)); gap: 8px; margin-top: 8px; }
    .swatch { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 4px; border-radius: 10px; border: 2px solid transparent; background: #0e0b1a; color: #e8e4ff; cursor: pointer; }
    .swatch:hover { background: #221b3a; }
    .swatch.sel { border-color: #a78bfa; background: #2c2547; }
    .dot-felt { width: 42px; height: 42px; border-radius: 50%; border: 4px solid #4a2f1e; display: grid; place-items: center; font-size: 18px; box-shadow: 0 2px 6px rgba(0,0,0,.5); }
    .dot-felt.auto { background: conic-gradient(#b91c1c, #f59e0b, #16a34a, #2563eb, #7c3aed, #b91c1c); border-color: #e5e7eb; }
    .t-name { font-size: 11px; font-weight: 700; text-align: center; line-height: 1.2; }
    .t-sub { font-size: 10px; color: #a99fd0; text-align: center; }
    .pause-btn.alt { background: #2c2547; border-color: #3c3360; }
    .pause-btn.small { width: auto; margin-top: 0; padding: 10px 14px; font-size: 14px; flex-shrink: 0; }
    .pause-btn:disabled { opacity: .5; cursor: default; }
    .pin-row { display: flex; gap: 8px; margin-top: 8px; }
    .pin-row input { flex: 1; min-width: 0; padding: 10px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 16px; }
    .danger.full { width: 100%; margin-top: 10px; }
    .hist-link { background: #2c2547; border: 1px solid #3c3360; color: #fff; border-radius: 8px; padding: 8px; font-weight: 700; cursor: pointer; margin-bottom: 6px; }
    .pause-btn { width: 100%; margin-top: 8px; padding: 12px; border-radius: 10px; border: 1px solid #f59e0b; background: #78350f; color: #fff; font-weight: 800; font-size: 15px; cursor: pointer; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 12px 0; }
    .grid .wide { grid-column: span 2; }
    .grid label { display: flex; flex-direction: column; gap: 5px; font-size: 13px; color: #cfc6f5; min-width: 0; }
    .grid input { width: 100%; min-width: 0; padding: 10px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 16px; }
    .warn-text { color: #fbbf24; font-size: 13px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .danger { background: #b91c1c; color: #fff; border: 0; border-radius: 8px; padding: 10px 16px; font-weight: 800; cursor: pointer; }

    .scrim { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 19; }
    .hide-lg { display: none; }
    @media (max-width: 900px) {
      .hide-lg { display: block; }
      .hide-sm { display: none; }
      .panel { display: flex; position: fixed; inset: auto 0 0 0; height: 55dvh; width: auto; z-index: 20; border-left: 0; border-top: 1px solid #2a2342; transform: translateY(100%); transition: transform .25s; }
      .panel.open { transform: none; }
      .main { padding: 4px 6px 2px; }
      header { gap: 4px; }
      .code { padding: 6px 7px; font-size: 12px; }
      .round, .pill { height: 34px; min-width: 34px; font-size: 15px; padding: 0 6px; }
      .ib { width: 34px; height: 34px; font-size: 16px; }
      .ghost { padding: 7px 9px; }
      .felt { inset: 14% 13%; }
      .me-btn { width: 34px; height: 34px; }
    }
    @keyframes pop { from { transform: scale(.6); opacity: 0; } to { transform: none; opacity: 1; } }
  `],
})
export class TableComponent {
  game = inject(GameService);
  media = inject(MediaService);
  readonly appName = APP_NAME;
  scroller = viewChild<ElementRef<HTMLDivElement>>('scroller');
  copied = signal(false);
  tab = signal<'chat' | 'log' | 'money'>('chat');
  panelOpen = signal(this.initialPanelState());
  adminOpen = signal(false);
  /** The ☰ menu (everything that used to be in the top bar). */
  menuOpen = signal(false);
  historyOpen = signal(false);
  profileTab = signal<'profile' | 'history' | null>(null);
  sound = inject(SoundService);
  profiles = inject(ProfileService);
  draft = '';
  newPin = '';
  roomMsg = signal<string | null>(null);
  adminSb = 1;
  adminBb = 2;
  adminBuyIn = 200;
  adminDelay = 5;
  adminTurn = 30;

  /** Seconds until the next deal (counts down on the board), or null. */
  nextHandSecs = computed(() => {
    const s = this.game.state();
    if (!s || s.nextHandInMs === null || s.paused) return null;
    const left = s.nextHandInMs - (this.now() - this.game.receivedAt());
    return Math.max(0, Math.ceil(left / 1000));
  });

  /** You're in the room without a seat. */
  amWatching = computed(() => {
    const s = this.game.state();
    return !!s && s.spectators.some(w => w.id === s.youId);
  });
  /** Your place in line for a seat (0 = not waiting). */
  myLinePlace = computed(() => {
    const s = this.game.state();
    if (!s) return 0;
    const line = s.spectators.filter(w => w.waiting);
    return line.findIndex(w => w.id === s.youId) + 1;
  });
  watcherNames = computed(() => (this.game.state()?.spectators ?? []).map(w => w.name + (w.waiting ? ' (in line)' : '')).join(', '));

  /** People watching, with their video / photo. */
  spectatorTiles = computed(() => {
    const s = this.game.state();
    if (!s) return [];
    const remote = this.media.remoteStreams();
    const photos = this.game.photos();
    return s.spectators.map(w => ({
      ...w,
      stream: w.id === s.youId ? this.media.localStream() : remote[w.id] ?? null,
      photo: photos[w.id] ?? null,
    }));
  });

  saveTiming(): void {
    this.game.setTiming({ handDelaySeconds: Math.floor(+this.adminDelay || 5), turnSeconds: Math.floor(+this.adminTurn || 30) });
    this.adminOpen.set(false);
  }

  signedMoney(n: number): string {
    return (n > 0 ? '+$' : n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString();
  }

  /** Highest chat message id the user has seen (for the unread badge). */
  private seenChatId = signal(0);
  unread = computed(() => {
    const s = this.game.state();
    return s ? s.chat.filter(m => m.id > this.seenChatId() && m.from !== s.youId && !m.system).length : 0;
  });

  /** "Bob joined the table" / "Bob left the table", shown over the board for a few seconds. */
  announcements = signal<{ id: number; text: string; kind: 'join' | 'leave' }[]>([]);
  private lastNoticeId = -1;

  /** Ticks 4×/sec so the turn timer bar animates smoothly. */
  private now = signal(Date.now());

  turnFraction = computed(() => {
    const s = this.game.state();
    if (!s?.turnRemainingMs) return null;
    const left = s.paused ? s.turnRemainingMs : s.turnRemainingMs - (this.now() - this.game.receivedAt());
    return Math.max(0, Math.min(1, left / (s.settings.turnSeconds * 1000)));
  });

  /** Seats around an ellipse covering the whole table box, rotated so you are always at the bottom. */
  /** You're holding cards in the hand being played right now. */
  inLiveHand = computed(() => {
    const s = this.game.state();
    const me = this.game.me();
    return !!s && !!me && ['preflop', 'flop', 'turn', 'river'].includes(s.street) && me.holeCards.length > 0 && !me.folded;
  });
  /** Top-up / rebuy allowed (not while you're in a live hand). */
  canBuyIn = computed(() => this.game.state()?.phase === 'playing' && !!this.game.me() && !this.inLiveHand());

  buyIn(): void {
    const s = this.game.state();
    if (!s) return;
    const amount = '$' + s.settings.startingChips.toLocaleString();
    if (confirm(`Buy in for ${amount} more? It's added to your stack and to your total buy-in for this table.`)) this.game.rebuy();
  }

  /** The 10 chairs around the table, turned so your own chair is at the bottom. */
  /**
   * Chairs shown around the table: everyone seated plus open chairs for people who could sit
   * (one per person watching, at least one, and never fewer than two chairs in total). The
   * table grows as people join, up to 10, and the chairs are spread evenly around it.
   */
  private visibleChairs = computed(() => {
    const s = this.game.state();
    if (!s) return [] as number[];
    const taken = s.players.map(p => p.seat);
    const free = Array.from({ length: s.maxPlayers }, (_, seat) => seat).filter(seat => !taken.includes(seat));
    const wanted = Math.max(1, s.spectators.length, 2 - taken.length);
    return [...taken, ...free.slice(0, Math.min(free.length, wanted))].sort((a, b) => a - b);
  });

  /** Where chair number `chair` sits: evenly spaced, turned so your own chair is at the bottom. */
  private chairAngle(chair: number): number {
    const s = this.game.state();
    const list = this.visibleChairs();
    const n = Math.max(list.length, 1);
    const mine = s?.players.find(p => p.id === s.youId)?.seat;
    const at = Math.max(0, list.indexOf(chair));
    const base = mine !== undefined ? Math.max(0, list.indexOf(mine)) : 0;
    return Math.PI / 2 + ((at - base) * 2 * Math.PI) / n;
  }

  private chairPos(chair: number): { x: number; y: number; bx: number; by: number } {
    const angle = this.chairAngle(chair);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const [rx, ry] = [42, 38];
    return { x: 50 + rx * cos, y: 50 + ry * sin, bx: 50 + rx * 0.66 * cos, by: 50 + ry * 0.6 * sin };
  }

  /** The chairs, drawn just outside the rail and turned to face the table. */
  allChairs = computed(() =>
    this.visibleChairs().map(seat => {
      const angle = this.chairAngle(seat);
      return { seat, cx: 50 + 46 * Math.cos(angle), cy: 50 + 44.5 * Math.sin(angle), rot: (angle * 180) / Math.PI - 90 };
    }),
  );

  /** Open chairs (with a Sit down button for people watching). */
  emptyChairs = computed(() => {
    const s = this.game.state();
    if (!s) return [];
    const taken = new Set(s.players.map(p => p.seat));
    return this.visibleChairs().filter(seat => !taken.has(seat)).map(seat => ({ seat, ...this.chairPos(seat) }));
  });

  seats = computed(() => {
    const s = this.game.state();
    if (!s) return [];
    const local = this.media.localStream();
    const remote = this.media.remoteStreams();
    const photos = this.game.photos();
    return s.players.map((player, index) => {
      const { x, y, bx, by } = this.chairPos(player.seat);
      return {
        player, index,
        stream: player.id === s.youId ? local : remote[player.id] ?? null,
        photo: photos[player.id] ?? null,
        x, y, bx, by,
        winner: s.winners.find(w => w.playerId === player.id) ?? null,
      };
    });
  });

  readonly themes = THEMES;
  readonly autoId = AUTO_THEME;

  /** The table's theme ("auto" resolves to today's holiday, or the classic board). */
  theme = computed(() => resolveTheme(this.game.state()?.settings.theme));

  /** Theme colours as CSS variables (felt, rail, page, card backs, accent). */
  themeVars = computed(() => {
    const t = this.theme();
    return {
      '--felt-1': t.felt[0], '--felt-2': t.felt[1], '--felt-3': t.felt[2],
      '--rail': t.rail, '--rail-edge': t.railEdge, '--page-bg': t.page,
      '--card-back-a': t.cardBack[0], '--card-back-b': t.cardBack[1], '--accent': t.accent,
    };
  });

  /** Fixed pseudo-random layout of background decorations for the current theme. */
  decorations = computed(() => {
    const t = this.theme();
    if (!t.decorations.length || t.motion === 'none') return [];
    const count = t.motion === 'float' ? 12 : 16;
    return Array.from({ length: count }, (_, i) => {
      const r = (n: number) => ((Math.sin((i + 1) * 9301 + n * 49297) + 1) / 2) % 1;
      return {
        emoji: t.decorations[i % t.decorations.length],
        x: r(1) * 100,
        y: r(2) * 90,
        size: 14 + r(3) * 18,
        delay: -r(4) * 20,
        duration: (t.motion === 'float' ? 5 : 12) + r(5) * 10,
      };
    });
  });

  /** What "Auto" would show today. */
  autoLabel(): string {
    const id = holidayThemeFor();
    return id ? `now: ${findTheme(id).name}` : 'holidays';
  }

  /** Plain-English description of your current best hand (One Pair, Two Pair, Full House…). */
  myHand = computed(() => {
    const s = this.game.state();
    const me = this.game.me();
    if (!s || !me || !this.profiles.handHelper() || s.phase !== 'playing' || me.folded) return null;
    const cards = me.holeCards.filter((c): c is Card => !!c);
    if (cards.length < 2) return null;
    // Cards dealt only for show after everyone folded don't count.
    const board = s.runOutFrom >= 0 ? s.board.slice(0, s.runOutFrom) : s.board;
    const d = describeHand([...cards, ...board]);
    return d ? `${d.name} · ${d.detail}` : null;
  });

  /** Other players: once their cards are face up (showdown or "show cards"), label their hand too. */
  shownHand(p: { id: string; holeCards: (Card | null)[]; folded: boolean }): string | null {
    const s = this.game.state();
    if (!s || s.phase !== 'playing') return null;
    const cards = p.holeCards.filter((c): c is Card => !!c);
    if (cards.length < 2) return null;
    const board = s.runOutFrom >= 0 ? s.board.slice(0, s.runOutFrom) : s.board;
    const d = describeHand([...cards, ...board]);
    return d ? d.name : null;
  }

  /** Voice link to each person, for the sound menu. */
  voiceLinks = computed(() => {
    const s = this.game.state();
    if (!s) return [];
    const links = this.media.links();
    const people = [...s.players.filter(p => p.connected), ...s.spectators.filter(w => w.connected)].filter(p => p.id !== s.youId);
    const label = { connecting: 'Connecting…', connected: 'Connected', relay: 'Connected (relay)', failed: 'Not connected' } as const;
    return people.map(p => {
      const state = links[p.id] ?? 'failed';
      return { id: p.id, name: p.name, state, label: label[state] };
    });
  });

  inviteLinkText(): string {
    return this.game.inviteLink().replace(/^https?:\/\//, '');
  }

  /** Board split into Flop / Turn / River groups with labels. */
  boardGroups = computed(() => {
    const s = this.game.state();
    const b = s?.board ?? [];
    const street = s?.street;
    const at = (i: number) => b[i] ?? null;
    // Cards dealt only to show what would have come after everyone folded.
    const from = s?.runOutFrom ?? -1;
    const runOut = (i: number) => from >= 0 && i >= from;
    return [
      { label: 'Flop', cards: [at(0), at(1), at(2)], dealt: b.length >= 3, current: street === 'flop', runOut: runOut(0) },
      { label: 'Turn', cards: [at(3)], dealt: b.length >= 4, current: street === 'turn', runOut: runOut(3) },
      { label: 'River', cards: [at(4)], dealt: b.length >= 5, current: street === 'river', runOut: runOut(4) },
    ];
  });

  streetName = computed(() => {
    const st = this.game.state()?.street;
    return { waiting: '', preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' }[st ?? 'waiting'];
  });

  banner = computed(() => {
    const s = this.game.state();
    if (!s || s.street !== 'showdown' || !s.winners.length) return null;
    return s.winners
      .map(w => `${s.players.find(p => p.id === w.playerId)?.name ?? 'Someone'} wins $${w.amount.toLocaleString()}${w.handName ? ' — ' + w.handName : ''}`)
      .join(' · ');
  });

  /** Busted: offer a buy-in right away, even while the others play a hand (you join the next deal). */
  needsRebuy = computed(() => {
    const s = this.game.state();
    const me = this.game.me();
    return !!me && me.chips === 0 && s?.phase === 'playing' && !this.inLiveHand();
  });

  constructor() {
    const id = setInterval(() => this.now.set(Date.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(id));

    // Announce people joining / leaving (not the notices that were there before you arrived).
    effect(() => {
      const s = this.game.state();
      if (!s) return;
      const lastId = s.chat[s.chat.length - 1]?.id ?? 0;
      if (this.lastNoticeId < 0) {
        this.lastNoticeId = lastId;
        return;
      }
      const fresh = s.chat.filter(m => m.system && m.id > this.lastNoticeId && m.from !== s.youId);
      this.lastNoticeId = Math.max(this.lastNoticeId, lastId);
      for (const m of fresh) {
        const item = { id: m.id, text: m.text, kind: m.system! };
        this.announcements.update(list => [...list, item].slice(-3));
        setTimeout(() => this.announcements.update(list => list.filter(a => a.id !== item.id)), 4000);
      }
    });

    effect(() => {
      const s = this.game.state();
      this.tab();
      // Reading chat while it's visible marks it as seen.
      if (s && this.panelOpen() && this.tab() === 'chat') {
        const last = s.chat[s.chat.length - 1]?.id ?? 0;
        if (last > this.seenChatId()) this.seenChatId.set(last);
      }
      const el = this.scroller()?.nativeElement;
      if (el) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    });
  }

  togglePanel(): void {
    this.panelOpen.update(v => !v);
    if (!this.isNarrow()) {
      try { localStorage.setItem('poker:chatOpen', String(this.panelOpen())); } catch { /* ignore */ }
    }
  }

  openAdmin(): void {
    const s = this.game.state()!.settings;
    this.adminSb = s.smallBlind;
    this.adminBb = s.bigBlind;
    this.adminBuyIn = s.startingChips;
    this.adminDelay = s.handDelaySeconds;
    this.adminTurn = s.turnSeconds;
    this.adminOpen.set(true);
  }

  validNewPin(): boolean {
    return /^\d{4,8}$/.test(this.newPin);
  }

  async changePin(): Promise<void> {
    const err = await this.game.changePin(this.newPin);
    this.roomMsg.set(err ?? 'PIN changed — share the new PIN with your friends.');
    if (!err) this.newPin = '';
  }

  async deleteRoom(): Promise<void> {
    const name = this.game.state()?.roomId ?? 'this room';
    if (!confirm(`Delete "${name}" for everyone, including all saved hands? This can't be undone.`)) return;
    const err = await this.game.deleteRoom();
    if (err) this.roomMsg.set(err);
  }

  confirmReset(): void {
    const sb = Math.max(1, Math.floor(+this.adminSb || 1));
    const bb = Math.max(sb, 2, Math.floor(+this.adminBb || 2));
    const buyIn = Math.max(bb * 10, Math.floor(+this.adminBuyIn || bb * 100));
    if (!confirm(`Reset everyone to $${buyIn.toLocaleString()} with blinds $${sb}/$${bb}?`)) return;
    this.game.resetTable({ smallBlind: sb, bigBlind: bb, startingChips: buyIn });
    this.adminOpen.set(false);
  }

  sendChat(): void {
    this.game.chat(this.draft);
    this.draft = '';
  }

  async copyInvite(): Promise<void> {
    const link = this.game.inviteLink();
    try {
      if (navigator.share && this.isNarrow()) await navigator.share({ title: `Join my ${APP_NAME} table`, url: link });
      else await navigator.clipboard.writeText(link);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch { /* user cancelled share */ }
  }

  isWinningCard(c: Card): boolean {
    const s = this.game.state();
    return !!s?.winners.some(w => w.bestCards.some(b => b.rank === c.rank && b.suit === c.suit));
  }

  private isNarrow(): boolean {
    return typeof window !== 'undefined' && window.innerWidth <= 900;
  }

  private initialPanelState(): boolean {
    if (this.isNarrow()) return false;
    try { return localStorage.getItem('poker:chatOpen') !== 'false'; } catch { return true; }
  }
}
