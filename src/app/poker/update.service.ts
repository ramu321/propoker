import { Injectable, inject, signal } from '@angular/core';
import { SocketService } from './socket.service';

/**
 * Spots a new deployment so nobody keeps playing on an old cached copy of the app.
 * The server reports a version fingerprint at /version; when it changes (checked on every
 * reconnect — a deployment restarts the server — and every few minutes) we offer a reload.
 */
@Injectable({ providedIn: 'root' })
export class UpdateService {
  private socket = inject(SocketService).socket;
  /** The bundle this page is running (main-XXXXXXXX.js), so even a stale cached page knows it's old. */
  private loaded: string | null =
    Array.from(document.querySelectorAll('script[src]'))
      .map(el => (el as HTMLScriptElement).src.match(/main-[A-Z0-9]+\.js/)?.[0])
      .find(Boolean) ?? null;
  /** A newer version of the app is on the server. */
  readonly available = signal(false);

  constructor() {
    void this.check();
    this.socket.on('connect', () => void this.check());
    setInterval(() => void this.check(), 5 * 60_000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.check();
    });
  }

  private async check(): Promise<void> {
    try {
      const res = await fetch('/version', { cache: 'no-store' });
      if (!res.ok) return;
      const { version } = (await res.json()) as { version: string };
      if (!version || version === 'dev') return;
      if (this.loaded === null) this.loaded = version;
      else if (version !== this.loaded) this.available.set(true);
    } catch {
      /* offline: try again later */
    }
  }

  reload(): void {
    location.reload();
  }
}
