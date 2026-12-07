import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { GameService } from '../poker/game.service';
import { HistoryResponse, StoredHand } from '../poker/protocol';
import { CardComponent } from './card.component';

/** Modal: every hand saved on the server for this table, grouped by play session. */
@Component({
  selector: 'app-session-history',
  standalone: true,
  imports: [CardComponent, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scrim" (click)="closed.emit()">
      <div class="modal" (click)="$event.stopPropagation()">
        <header>
          <h2>📜 Table history</h2>
          <button class="x" (click)="closed.emit()">✕</button>
        </header>

        @if (data(); as d) {
          @if (d.sessions.length) {
            <div class="controls">
              <label>Session
                <select [value]="d.sessionId" (change)="load($any($event.target).value)">
                  @for (s of d.sessions; track s.id) {
                    <option [value]="s.id">
                      {{ s.startedAt | date: 'MMM d, h:mm a' }} · {{ s.handCount }} hands{{ s.id === currentSession() ? ' (now)' : '' }}
                    </option>
                  }
                </select>
              </label>
            </div>
            @if (totals().length) {
              <div class="totals">
                @for (t of totals(); track t.id) {
                  <div class="total" [class.me]="t.id === d.youId">
                    <span>{{ t.name }}</span>
                    <b [class.pos]="t.net > 0" [class.neg]="t.net < 0">{{ signed(t.net) }}</b>
                  </div>
                }
              </div>
            }
          }

          <div class="list">
            @for (h of reversed(); track h.id) {
              <div class="hand">
                <div class="hand-head" (click)="toggle(h.id)">
                  <b>#{{ h.handNumber }}</b>
                  <span class="dim">{{ h.endedAt | date: 'h:mm a' }} · \${{ h.smallBlind }}/\${{ h.bigBlind }}</span>
                  <span class="board">@for (c of h.board; track $index) { <app-card [card]="c" /> }</span>
                  <span class="win">{{ winnerText(h) }}</span>
                  <span class="chev">{{ open().has(h.id) ? '▾' : '▸' }}</span>
                </div>
                @if (open().has(h.id)) {
                  <div class="players">
                    @for (p of h.players; track p.id) {
                      <div class="p" [class.me]="p.id === d.youId" [class.folded]="p.folded">
                        <span class="name">{{ p.name }}</span>
                        <span class="cards">
                          @for (c of p.cards; track $index) { <app-card [card]="c" [faceDown]="!c" /> }
                        </span>
                        <span class="hn">{{ p.folded ? 'Folded' : (p.handName ?? '') }}</span>
                        <b [class.pos]="p.net > 0" [class.neg]="p.net < 0">{{ signed(p.net) }}</b>
                      </div>
                    }
                    <details>
                      <summary>Actions</summary>
                      <ol>@for (a of h.actions; track $index) { <li>{{ a.text }}</li> }</ol>
                    </details>
                  </div>
                }
              </div>
            } @empty {
              <div class="empty">No hands saved yet for this session.</div>
            }
          </div>
        } @else {
          <div class="empty">{{ loading() ? 'Loading…' : 'Could not load the history.' }}</div>
        }
        <p class="note">Every hand is saved on the server. Other players' cards appear only if they showed them at showdown.</p>
      </div>
    </div>
  `,
  styles: [`
    .scrim { position: fixed; inset: 0; z-index: 50; background: rgba(5,3,12,.75); display: grid; place-items: center; padding: 12px; }
    .modal { width: min(720px, 100%); max-height: 92dvh; display: flex; flex-direction: column; background: #161127; border: 1px solid #3c3360; border-radius: 16px; color: #e8e4ff; overflow: hidden; box-shadow: 0 30px 60px rgba(0,0,0,.6); }
    header { display: flex; align-items: center; padding: 14px 16px; border-bottom: 1px solid #2a2342; }
    h2 { margin: 0; font-size: 17px; flex: 1; }
    .x { background: none; border: 0; color: #a99fd0; font-size: 18px; cursor: pointer; }
    .controls { padding: 10px 16px 0; }
    label { display: flex; gap: 8px; align-items: center; font-size: 13px; color: #cfc6f5; }
    select { flex: 1; padding: 8px; border-radius: 8px; border: 1px solid #3c3360; background: #0e0b1a; color: #fff; font-size: 14px; }
    .totals { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 16px 0; }
    .total { background: #0e0b1a; border: 1px solid #2a2342; border-radius: 8px; padding: 5px 9px; font-size: 12px; display: flex; gap: 6px; }
    .total.me { border-color: #7c4dff; }
    .list { overflow-y: auto; padding: 10px 16px; display: flex; flex-direction: column; gap: 6px; }
    .hand { background: #0e0b1a; border: 1px solid #2a2342; border-radius: 10px; }
    .hand-head { display: flex; align-items: center; gap: 10px; padding: 8px 10px; cursor: pointer; flex-wrap: wrap; --card-w: 24px; }
    .board { display: flex; gap: 2px; }
    .win { flex: 1; text-align: right; font-size: 12px; color: #4ade80; min-width: 120px; }
    .chev { color: #a99fd0; }
    .players { padding: 4px 10px 10px; display: flex; flex-direction: column; gap: 4px; }
    .p { display: grid; grid-template-columns: 1fr auto 1.3fr auto; gap: 8px; align-items: center; font-size: 13px; padding: 4px 6px; border-radius: 6px; --card-w: 26px; }
    .p.me { background: rgba(124,77,255,.15); }
    .p.folded { opacity: .6; }
    .cards { display: flex; gap: 2px; }
    .hn { color: #cfc6f5; font-size: 12px; }
    details { margin-top: 6px; font-size: 12px; color: #b6add8; }
    summary { cursor: pointer; }
    ol { margin: 6px 0 0; padding-left: 20px; display: flex; flex-direction: column; gap: 2px; }
    .dim { color: #8b82b3; font-size: 12px; }
    .pos { color: #4ade80; } .neg { color: #f87171; }
    .empty { text-align: center; color: #a99fd0; padding: 30px 0; }
    .note { margin: 0; padding: 10px 16px 14px; font-size: 12px; color: #8b82b3; border-top: 1px solid #2a2342; }
  `],
})
export class SessionHistoryComponent {
  private game = inject(GameService);
  closed = output<void>();

  data = signal<HistoryResponse | null>(null);
  loading = signal(true);
  open = signal(new Set<string>());
  currentSession = computed(() => this.game.state()?.sessionId ?? null);

  reversed = computed(() => [...(this.data()?.hands ?? [])].reverse());

  /** Net result per player across the selected session. */
  totals = computed(() => {
    const map = new Map<string, { id: string; name: string; net: number }>();
    for (const h of this.data()?.hands ?? []) {
      for (const p of h.players) {
        const t = map.get(p.id) ?? { id: p.id, name: p.name, net: 0 };
        t.net += p.net;
        t.name = p.name;
        map.set(p.id, t);
      }
    }
    return [...map.values()].sort((a, b) => b.net - a.net);
  });

  constructor() {
    void this.load();
  }

  async load(sessionId?: string): Promise<void> {
    this.loading.set(true);
    this.data.set(await this.game.history(sessionId));
    this.open.set(new Set());
    this.loading.set(false);
  }

  toggle(id: string): void {
    const next = new Set(this.open());
    next.has(id) ? next.delete(id) : next.add(id);
    this.open.set(next);
  }

  winnerText(h: StoredHand): string {
    return h.winners
      .map(w => {
        const p = h.players.find(x => x.id === w.playerId);
        return `${p?.name ?? '?'} +${w.amount}${w.handName ? ` (${w.handName})` : ''}`;
      })
      .join(', ');
  }

  signed(n: number): string {
    return n > 0 ? `+${n}` : String(n);
  }
}
