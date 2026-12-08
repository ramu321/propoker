import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GameService } from '../poker/game.service';
import { MediaService } from '../poker/media.service';
import { ProfileService } from '../poker/profile.service';
import { AVATARS, ProfileComponent } from './profile.component';

@Component({
  selector: 'app-lobby',
  standalone: true,
  imports: [FormsModule, ProfileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lobby">
      <div class="panel">
        <div class="logo">♠ ♥ ♣ ♦</div>
        <h1>Poker Pros</h1>
        <p>Texas Hold'em with friends — with voice &amp; video.</p>

        <div class="tabs">
          <button [class.active]="mode() === 'join'" (click)="mode.set('join')">Join a table</button>
          <button [class.active]="mode() === 'create'" (click)="mode.set('create')">Create a table</button>
        </div>

        <div class="me">
          <button class="me-photo" (click)="profileTab.set('profile')" title="Edit profile">
            @if (profiles.profile().photo) { <img [src]="profiles.profile().photo" alt="" /> } @else { <span>{{ avatar }}</span> }
            <i>✎</i>
          </button>
          <label>Your name
            <input [(ngModel)]="name" maxlength="16" placeholder="e.g. Ram" />
          </label>
        </div>
        <div class="me-links">
          <button class="link" (click)="profileTab.set('profile')">📷 Photo &amp; profile</button>
          <button class="link" (click)="profileTab.set('history')">🃏 My hand history ({{ profiles.history().length }})</button>
        </div>
        <div class="avatars">
          @for (a of avatars; track a) {
            <button type="button" [class.sel]="avatar === a" (click)="avatar = a">{{ a }}</button>
          }
        </div>

        @if (mode() === 'join') {
          <label>Room code or name
            <input [(ngModel)]="code" maxlength="24" placeholder="ABC123 or AllInAmigos" class="code" autocapitalize="off" autocomplete="off" />
          </label>
          @if (showPin()) {
            <label>PIN
              <input [(ngModel)]="pin" inputmode="numeric" maxlength="8" placeholder="4–8 digits" class="pin" type="password" autocomplete="off" />
            </label>
          }
        } @else {
          <label class="check perm"><input type="checkbox" [(ngModel)]="permanent" /> Permanent room with its own link &amp; PIN</label>
          @if (permanent) {
            <div class="row">
              <label>Room name
                <input [(ngModel)]="roomName" maxlength="24" placeholder="AllInAmigos" autocapitalize="off" autocomplete="off" />
              </label>
              <label class="pin-col">PIN
                <input [(ngModel)]="newPin" class="pin" inputmode="numeric" maxlength="8" placeholder="4–8 digits" type="password" autocomplete="new-password" />
              </label>
            </div>
            <div class="hint">{{ roomName.trim() ? 'Link: ' + origin + '/' + roomName.trim() : 'Letters, numbers, - and _ (3–24)' }} · share the PIN only with friends</div>
            <button type="button" class="link small" (click)="reclaimOpen = !reclaimOpen">Name taken and nobody remembers the PIN?</button>
            @if (reclaimOpen) {
              <div class="reclaim">
                <p>The site owner can delete that room with the server's <b>admin key</b> (ADMIN_KEY on Render). Its saved history is deleted too. Then create it again with a new PIN.</p>
                <div class="row">
                  <label>Room to delete
                    <input [(ngModel)]="reclaimName" maxlength="24" placeholder="AllInAmigos" autocapitalize="off" autocomplete="off" />
                  </label>
                  <label>Admin key
                    <input [(ngModel)]="adminKey" type="password" autocomplete="off" />
                  </label>
                </div>
                <button type="button" class="danger" [disabled]="reclaimBusy() || !reclaimName.trim() || !adminKey" (click)="reclaim()">
                  {{ reclaimBusy() ? 'Deleting…' : 'Delete room & free the name' }}
                </button>
                @if (reclaimMsg(); as m) { <div class="muted">{{ m }}</div> }
              </div>
            }
          }
          <div class="row">
            <label>Blinds (SB / BB)
              <select [(ngModel)]="blindLevel">
                @for (b of blinds; track $index) { <option [ngValue]="$index">\${{ b[0] }} / \${{ b[1] }}</option> }
              </select>
            </label>
            <label>Buy-in ($)
              <input type="number" [min]="minBuyIn()" step="1" [(ngModel)]="buyIn" />
            </label>
          </div>
          <div class="hint">= {{ buyInBB() }} big blinds{{ buyIn < minBuyIn() ? ' — minimum is $' + minBuyIn() : '' }}</div>
          <label>Time to act
            <select [(ngModel)]="turnSeconds">
              <option [ngValue]="20">20 sec</option>
              <option [ngValue]="30">30 sec</option>
              <option [ngValue]="60">60 sec</option>
            </select>
          </label>
        }

        <div class="row checks">
          <label class="check"><input type="checkbox" [(ngModel)]="useCam" /> Camera</label>
          <label class="check"><input type="checkbox" [(ngModel)]="useMic" /> Microphone</label>
        </div>

        <button class="go" [disabled]="!canGo()" (click)="go()">
          {{ busy() ? 'Connecting…' : mode() === 'join' ? 'Join table' : 'Create table' }}
        </button>
        @if (!busy() && whyDisabled(); as why) { <div class="muted">{{ why }}</div> }
        @if (game.error()) { <div class="err">{{ game.error() }}</div> }
        @if (!game.connected()) { <div class="muted">Connecting to server…</div> }
      </div>
    </div>
    @if (profileTab(); as t) {
      <app-profile [initialTab]="t" (closed)="onProfileClosed()" />
    }
  `,
  styles: [`
    .lobby { min-height: 100dvh; display: grid; place-items: center; padding: 16px; overflow-y: auto;
      background: radial-gradient(circle at 50% 30%, #2a1f4d, #0b0816 70%); }
    .panel { width: min(400px, 100%); background: #161127; border: 1px solid #3c3360; border-radius: 18px; padding: 24px;
      display: flex; flex-direction: column; gap: 12px; box-shadow: 0 30px 60px rgba(0,0,0,.6); }
    .logo { text-align: center; font-size: 26px; letter-spacing: 8px; color: #e11d48; }
    h1 { margin: 0; text-align: center; color: #fff; }
    p { margin: 0 0 4px; text-align: center; color: #a99fd0; font-size: 14px; }
    .tabs { display: flex; background: #0e0b1a; border-radius: 10px; padding: 4px; }
    .tabs button { flex: 1; border: 0; background: none; color: #a99fd0; padding: 9px; border-radius: 8px; font-weight: 700; cursor: pointer; }
    .tabs button.active { background: #3c3360; color: #fff; }
    label { display: flex; flex-direction: column; gap: 6px; color: #cfc6f5; font-size: 13px; flex: 1; min-width: 0; }
    .row { display: flex; gap: 12px; }
    .checks { gap: 20px; }
    label.check { flex-direction: row; align-items: center; flex: 0 0 auto; white-space: nowrap; font-size: 14px; gap: 8px; }
    input:not([type=checkbox]), select { width: 100%; min-width: 0; padding: 10px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 16px; }
    .code { letter-spacing: 2px; font-weight: 800; text-align: center; }
    .pin { letter-spacing: 6px; text-align: center; font-weight: 800; }
    .pin::placeholder { letter-spacing: normal; font-weight: 400; }
    .perm { font-size: 14px; }
    .pin-col { flex: 0 0 34%; }
    .me { display: flex; gap: 14px; align-items: flex-end; }
    .me-photo { position: relative; width: 64px; height: 64px; border-radius: 50%; border: 3px solid #7c4dff; background: #2c2547; overflow: hidden; display: grid; place-items: center; font-size: 32px; cursor: pointer; flex-shrink: 0; padding: 0; }
    .me-photo img { width: 100%; height: 100%; object-fit: cover; }
    .me-photo i { position: absolute; bottom: 0; right: 0; left: 0; background: rgba(0,0,0,.55); color: #fff; font-size: 11px; font-style: normal; }
    .me-links { display: flex; gap: 14px; flex-wrap: wrap; }
    .link.small { font-size: 12px; align-self: flex-start; }
    .reclaim { display: flex; flex-direction: column; gap: 10px; background: #0e0b1a; border: 1px solid #7f1d1d; border-radius: 10px; padding: 12px; }
    .reclaim p { margin: 0; text-align: left; font-size: 12px; color: #cfc6f5; }
    .danger { background: #b91c1c; color: #fff; border: 0; border-radius: 8px; padding: 10px; font-weight: 800; cursor: pointer; }
    .danger:disabled { opacity: .5; cursor: default; }
    .link { background: none; border: 0; color: #c4b5fd; font-size: 13px; cursor: pointer; padding: 0; text-decoration: underline; }
    .avatars { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
    .avatars button { font-size: 22px; padding: 4px; border-radius: 8px; border: 2px solid transparent; background: #0e0b1a; cursor: pointer; }
    .avatars button.sel { border-color: #7c4dff; background: #2c2547; }
    .go { margin-top: 6px; padding: 14px; border: 0; border-radius: 10px; font: 800 16px system-ui; color: #fff; cursor: pointer;
      background: linear-gradient(135deg, #7c4dff, #5a2fae); }
    .go:disabled { opacity: .55; cursor: default; }
    .hint { color: #a99fd0; font-size: 12px; margin-top: -6px; }
    .err { color: #fca5a5; font-size: 13px; text-align: center; }
    .muted { color: #a99fd0; font-size: 12px; text-align: center; }
  `],
})
export class LobbyComponent {
  game = inject(GameService);
  private media = inject(MediaService);
  profiles = inject(ProfileService);
  /** Which profile tab is open (null = closed). */
  profileTab = signal<'profile' | 'history' | null>(null);

  readonly avatars = AVATARS;
  readonly blinds = [[1, 2], [2, 5], [5, 10], [10, 20], [25, 50], [50, 100]];
  mode = signal<'join' | 'create'>('create');
  busy = signal(false);

  name = this.profiles.profile().name;
  avatar = this.profiles.profile().avatar || AVATARS[0];
  code = '';
  blindLevel = 0; // $1 / $2
  buyIn = 1000;
  turnSeconds = 30;
  useCam = true;
  useMic = true;

  readonly origin = location.host;
  pin = '';
  permanent = false;
  roomName = '';
  newPin = '';
  reclaimOpen = false;
  reclaimName = '';
  adminKey = '';
  reclaimBusy = signal(false);
  reclaimMsg = signal<string | null>(null);

  async reclaim(): Promise<void> {
    const name = this.reclaimName.trim();
    if (!confirm(`Delete the permanent room "${name}" and all its saved hands? This can't be undone.`)) return;
    this.reclaimBusy.set(true);
    const err = await this.game.ownerDeleteRoom(name, this.adminKey);
    this.reclaimBusy.set(false);
    if (err) {
      this.reclaimMsg.set(err);
      return;
    }
    this.reclaimMsg.set(`"${name}" was deleted — you can create it now.`);
    this.roomName = name;
    this.adminKey = '';
  }

  /** Opened via a permanent room link like /AllInAmigos. */
  private fromPath = false;

  constructor() {
    const fromQuery = new URLSearchParams(location.search).get('room');
    const fromPath = decodeURIComponent(location.pathname.replace(/^\/+|\/+$/g, ''));
    if (fromQuery) {
      this.code = fromQuery.toUpperCase();
      this.mode.set('join');
    } else if (/^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(fromPath) && fromPath !== 'index.html') {
      this.code = fromPath;
      this.fromPath = true;
      this.mode.set('join');
    }
  }

  showPin(): boolean {
    return this.fromPath || this.game.needsPin() || this.code.trim().length > 6;
  }

  /** Short reason shown under the button while it's disabled. */
  whyDisabled(): string | null {
    if (this.canGo()) return null;
    if (!this.name.trim()) return 'Enter your name';
    if (this.mode() === 'join') return 'Enter a room code or name';
    if (this.permanent && !/^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(this.roomName.trim())) return 'Room name: 3–24 letters, numbers, - or _';
    if (this.permanent) return 'PIN: 4–8 digits';
    return null;
  }

  canGo(): boolean {
    if (this.busy() || !this.name.trim()) return false;
    if (this.mode() === 'join') return this.code.trim().length >= 3;
    if (this.permanent) return /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(this.roomName.trim()) && /^\d{4,8}$/.test(this.newPin);
    return true;
  }

  minBuyIn(): number {
    return this.blinds[this.blindLevel][1] * 10;
  }

  buyInBB(): number {
    return Math.floor((Number(this.buyIn) || 0) / this.blinds[this.blindLevel][1]);
  }

  onProfileClosed(): void {
    // Pick up anything changed in the profile dialog.
    this.name = this.profiles.profile().name || this.name;
    this.avatar = this.profiles.profile().avatar;
    this.profileTab.set(null);
  }

  async go(): Promise<void> {
    this.busy.set(true);
    this.profiles.save({ ...this.profiles.profile(), name: this.name.trim(), avatar: this.avatar });
    // Ask for camera/mic first so the stream is ready when calls start.
    if (this.useCam || this.useMic) await this.media.start(this.useCam, this.useMic);

    const [sb, bb] = this.blinds[this.blindLevel];
    const startingChips = Math.max(this.minBuyIn(), Math.floor(Number(this.buyIn) || bb * 100));
    const ok = this.mode() === 'join'
      ? await this.game.join(this.code, this.name.trim(), this.avatar, false, this.pin.trim() || undefined)
      : await this.game.createRoom(
          this.name.trim(), this.avatar,
          { smallBlind: sb, bigBlind: bb, startingChips, turnSeconds: this.turnSeconds, theme: 'auto' },
          this.permanent ? { roomName: this.roomName.trim(), pin: this.newPin } : undefined,
        );
    if (!ok) {
      this.media.stop();
      if (this.permanent && /taken/.test(this.game.error() ?? '')) this.reclaimName = this.roomName.trim();
    }
    this.busy.set(false);
  }
}
