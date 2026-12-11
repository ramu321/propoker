import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { LobbyComponent } from './components/lobby.component';
import { TableComponent } from './components/table.component';
import { GameService } from './poker/game.service';
import { UpdateService } from './poker/update.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [LobbyComponent, TableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (game.state()) { <app-table /> } @else { <app-lobby /> }
    @if (updates.available() && game.state()) {
      <div class="update">
        <span>✨ A new version of Poker Pros is ready.</span>
        <button (click)="updates.reload()">Update now</button>
        <small>You'll come straight back to this table.</small>
      </div>
    }
  `,
  styles: [`
    .update { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 100; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      justify-content: center; background: #1d1636; border: 2px solid #7c4dff; color: #fff; padding: 10px 14px; border-radius: 14px;
      box-shadow: 0 10px 30px rgba(0,0,0,.6); font: 600 14px system-ui; max-width: calc(100vw - 20px); }
    .update button { background: #7c4dff; color: #fff; border: 0; border-radius: 9px; padding: 8px 14px; font-weight: 800; cursor: pointer; }
    .update small { color: #a99fd0; flex-basis: 100%; text-align: center; }
  `],
})
export class AppComponent {
  game = inject(GameService);
  updates = inject(UpdateService);

  constructor() {
    // Not at a table: just load the new version.
    effect(() => {
      if (this.updates.available() && !this.game.state()) this.updates.reload();
    });
  }
}
