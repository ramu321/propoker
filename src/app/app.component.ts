import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LobbyComponent } from './components/lobby.component';
import { TableComponent } from './components/table.component';
import { GameService } from './poker/game.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [LobbyComponent, TableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (game.state()) { <app-table /> } @else { <app-lobby /> }
  `,
})
export class AppComponent {
  game = inject(GameService);
}
