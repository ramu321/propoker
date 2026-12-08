import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { GameService } from '../poker/game.service';
import { HandRecord, ProfileService, computeStats, recordFromStoredHand } from '../poker/profile.service';
import { AccountService } from '../poker/account.service';
import { CardComponent } from './card.component';

export const AVATARS = ['😎', '🦊', '🐻', '🐼', '🐸', '🦁', '🐯', '🐙', '🤠', '👽', '🤖', '🦄'];

/** Modal: edit your profile (photo, name, emoji) and browse your hand history. */
@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [FormsModule, CardComponent, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scrim" (click)="closed.emit()">
      <div class="modal" (click)="$event.stopPropagation()">
        <div class="tabs">
          <button [class.active]="tab() === 'profile'" (click)="tab.set('profile')">Profile</button>
          <button [class.active]="tab() === 'history'" (click)="openHistory()">My hands ({{ records().length }})</button>
          <button class="x" (click)="closed.emit()">✕</button>
        </div>

        @if (tab() === 'profile') {
          <div class="body">
            <div class="photo-row">
              <div class="photo">
                @if (photo()) { <img [src]="photo()" alt="Profile photo" /> } @else { <span>{{ avatar }}</span> }
              </div>
              <div class="photo-actions">
                <label class="btn">📁 Upload photo
                  <input type="file" accept="image/*" (change)="pick($event)" hidden />
                </label>
                <label class="btn">📷 Take photo
                  <input type="file" accept="image/*" capture="user" (change)="pick($event)" hidden />
                </label>
                @if (photo()) { <button class="btn ghost" (click)="photo.set(null)">Remove photo</button> }
              </div>
            </div>
            <label>Username
              <input [(ngModel)]="name" maxlength="16" placeholder="e.g. Ram" />
            </label>
            <div class="label">Emoji (shown when you have no photo or camera)</div>
            <div class="avatars">
              @for (a of avatars; track a) {
                <button type="button" [class.sel]="avatar === a" (click)="avatar = a">{{ a }}</button>
              }
            </div>
            @if (err()) { <div class="err">{{ err() }}</div> }
            <div class="actions">
              <button class="btn ghost" (click)="closed.emit()">Cancel</button>
              <button class="btn primary" [disabled]="!name.trim()" (click)="save()">Save profile</button>
            </div>
            @if (accounts.account()) {
              <div class="devices">
                <div class="label">Signed-in devices</div>
                @for (d of devices(); track d.id) {
                  <div class="dev" [class.cur]="d.current">
                    <span>{{ d.device }}{{ d.current ? ' (this device)' : '' }}</span>
                    <span class="dim">last used {{ d.lastUsedAt | date: 'MMM d, h:mm a' }}</span>
                  </div>
                } @empty { <div class="dim">Loading…</div> }
                @if (devices().length > 1) {
                  <button class="btn ghost" (click)="logoutOthers()">Log out all other devices</button>
                }
                <div class="dim small">Devices unused for 30 days are signed out automatically.</div>
              </div>
            }
            @if (accounts.account(); as a) {
              <p class="note">Signed in as <b>&#64;{{ a.username }}</b> — your profile and hand history are saved to your account and follow you to any device.</p>
            } @else {
              <p class="note">Playing as a guest: your profile and hand history are saved in this browser only. Sign up on the start screen to keep them on every device.</p>
            }
          </div>
        } @else {
          <div class="body">
            <div class="stats">
              <div><b>{{ stats().played }}</b><span>Hands</span></div>
              <div><b>{{ stats().winRate }}%</b><span>Won</span></div>
              <div><b [class.pos]="stats().net > 0" [class.neg]="stats().net < 0">{{ signed(stats().net) }}</b><span>Net chips</span></div>
              <div><b>{{ stats().biggestWin ? '+' + stats().biggestWin : '—' }}</b><span>Biggest win</span></div>
              <div class="wide"><b>{{ stats().bestHand ?? '—' }}</b><span>Best hand</span></div>
            </div>
            <div class="list">
              @if (loadingHistory()) { <div class="empty">Loading your hands…</div> }
              @for (h of records(); track h.id) {
                <div class="hand">
                  <div class="cards">@for (c of h.cards; track $index) { <app-card [card]="c" /> }</div>
                  <div class="info">
                    <div class="top">
                      <span class="result" [class]="h.result">{{ resultLabel(h.result) }}</span>
                      <span [class.pos]="h.net > 0" [class.neg]="h.net < 0">{{ signed(h.net) }}</span>
                    </div>
                    <div class="sub">{{ h.handName ?? 'No showdown' }} · {{ h.players }} players · pot \${{ h.pot }}</div>
                    <div class="sub dim">{{ h.at | date: 'MMM d, h:mm a' }} · table {{ h.roomId }} · #{{ h.hand }}</div>
                  </div>
                  <div class="board">@for (c of h.board; track $index) { <app-card [card]="c" /> }</div>
                </div>
              } @empty {
                <div class="empty">No hands yet — they'll show up here after you play.</div>
              }
            </div>
            @if (records().length && !accounts.account()) {
              <div class="actions"><button class="btn ghost" (click)="clear()">Clear history</button></div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    .scrim { position: fixed; inset: 0; z-index: 50; background: rgba(5,3,12,.75); display: grid; place-items: center; padding: 12px; }
    .modal { width: min(560px, 100%); max-height: 92dvh; display: flex; flex-direction: column; background: #161127; border: 1px solid #3c3360; border-radius: 16px; box-shadow: 0 30px 60px rgba(0,0,0,.6); color: #e8e4ff; overflow: hidden; }
    .tabs { display: flex; border-bottom: 1px solid #2a2342; }
    .tabs button { flex: 1; background: none; border: 0; color: #a99fd0; padding: 14px; font-weight: 700; cursor: pointer; font-size: 14px; }
    .tabs button.active { color: #fff; box-shadow: inset 0 -2px #7c4dff; }
    .tabs .x { flex: 0 0 48px; }
    .body { padding: 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
    .photo-row { display: flex; gap: 16px; align-items: center; }
    .photo { width: 96px; height: 96px; border-radius: 50%; overflow: hidden; background: #2c2547; display: grid; place-items: center; font-size: 48px; border: 3px solid #7c4dff; flex-shrink: 0; }
    .photo img { width: 100%; height: 100%; object-fit: cover; }
    .photo-actions { display: flex; flex-direction: column; gap: 6px; }
    label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #cfc6f5; }
    .label { font-size: 13px; color: #cfc6f5; }
    input:not([type=file]) { padding: 10px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 16px; }
    .avatars { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
    .avatars button { font-size: 22px; padding: 4px; border-radius: 8px; border: 2px solid transparent; background: #0e0b1a; cursor: pointer; }
    .avatars button.sel { border-color: #7c4dff; background: #2c2547; }
    .btn { display: inline-block; text-align: center; border: 1px solid #3c3360; background: #2c2547; color: #fff; border-radius: 8px; padding: 9px 14px; font-weight: 700; font-size: 13px; cursor: pointer; flex-direction: row; }
    .btn.primary { background: linear-gradient(135deg, #7c4dff, #5a2fae); border: 0; }
    .btn.primary:disabled { opacity: .5; }
    .btn.ghost { background: transparent; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .note { margin: 0; font-size: 12px; color: #8b82b3; }
    .err { color: #fca5a5; font-size: 13px; }
    .devices { display: flex; flex-direction: column; gap: 6px; background: #0e0b1a; border: 1px solid #2a2342; border-radius: 10px; padding: 10px; }
    .dev { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; flex-wrap: wrap; }
    .dev.cur span:first-child { color: #4ade80; font-weight: 700; }
    .small { font-size: 11px; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .stats div { background: #0e0b1a; border: 1px solid #2a2342; border-radius: 10px; padding: 10px 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
    .stats .wide { grid-column: span 4; }
    .stats b { font-size: 18px; color: #fff; }
    .stats span { font-size: 11px; color: #a99fd0; }
    .pos { color: #4ade80 !important; } .neg { color: #f87171 !important; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .hand { display: flex; gap: 10px; align-items: center; background: #0e0b1a; border: 1px solid #2a2342; border-radius: 10px; padding: 8px; --card-w: 30px; flex-wrap: wrap; }
    .cards, .board { display: flex; gap: 2px; }
    .board { --card-w: 24px; margin-left: auto; }
    .info { flex: 1; min-width: 150px; }
    .top { display: flex; gap: 8px; align-items: center; font-weight: 800; }
    .result { font-size: 11px; text-transform: uppercase; padding: 2px 7px; border-radius: 6px; background: #3c3360; }
    .result.won { background: #166534; } .result.split { background: #854d0e; } .result.lost { background: #7f1d1d; }
    .sub { font-size: 12px; color: #cfc6f5; } .dim { color: #8b82b3; }
    .empty { text-align: center; color: #a99fd0; padding: 30px 0; }
  `],
})
export class ProfileComponent {
  profiles = inject(ProfileService);
  private game = inject(GameService);
  initialTab = input<'profile' | 'history'>('profile');
  closed = output<void>();

  readonly avatars = AVATARS;
  tab = signal<'profile' | 'history'>('profile');
  photo = signal<string | null>(this.profiles.profile().photo);
  name = this.profiles.profile().name;
  avatar = this.profiles.profile().avatar;
  err = signal<string | null>(null);
  accounts = inject(AccountService);
  /** Server-side hands for signed-in players (all devices and rooms). */
  private remote = signal<HandRecord[] | null>(null);
  loadingHistory = signal(false);
  records = computed(() => (this.accounts.account() ? this.remote() ?? [] : this.profiles.history()));
  stats = computed(() => computeStats(this.records()));

  devices = signal<import('../poker/protocol').DeviceInfo[]>([]);

  async loadDevices(): Promise<void> {
    if (!this.accounts.account()) return;
    this.devices.set((await this.accounts.devices()) ?? []);
  }

  async logoutOthers(): Promise<void> {
    if (!confirm('Sign out all your other devices?')) return;
    if (await this.accounts.logoutOthers()) await this.loadDevices();
  }

  ngOnInit(): void {
    void this.loadDevices();
    if (this.initialTab() === 'history') this.openHistory();
    else this.tab.set('profile');
  }

  async openHistory(): Promise<void> {
    this.tab.set('history');
    const a = this.accounts.account();
    if (!a || this.remote()) return;
    this.loadingHistory.set(true);
    const res = await this.accounts.myHands();
    this.loadingHistory.set(false);
    if (res) this.remote.set(res.hands.map(h => recordFromStoredHand(h, a.id)).filter((x): x is HandRecord => !!x));
  }

  async pick(e: Event): Promise<void> {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      this.photo.set(await this.profiles.makePhoto(file));
      this.err.set(null);
    } catch {
      this.err.set("Couldn't read that image — try a JPG or PNG.");
    }
  }

  async save(): Promise<void> {
    const p = { name: this.name, avatar: this.avatar, photo: this.photo() };
    this.profiles.save(p);
    if (this.accounts.account()) {
      const err = await this.accounts.updateProfile(p); // saved to the account (and your seat, if at a table)
      if (err) {
        this.err.set(err);
        return;
      }
    } else {
      this.game.updateProfile(p); // guests: live update if you're at a table
    }
    this.closed.emit();
  }

  clear(): void {
    if (confirm('Delete your saved hand history on this device?')) this.profiles.clearHistory();
  }

  signed(n: number): string {
    return n > 0 ? `+${n}` : String(n);
  }

  resultLabel(r: string): string {
    return { won: 'Won', split: 'Split', lost: 'Lost', folded: 'Folded' }[r] ?? r;
  }
}
