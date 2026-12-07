import { Injectable, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { ClientEvents, ServerEvents } from './protocol';

/**
 * Single Socket.IO connection to the poker server.
 * Same origin in production (the server hosts the app); `ng serve` proxies /socket.io in dev.
 */
@Injectable({ providedIn: 'root' })
export class SocketService {
  readonly socket: Socket<ServerEvents, ClientEvents> = io({
    transports: ['websocket', 'polling'],
    reconnectionDelayMax: 4000,
  });
  readonly connected = signal(false);

  constructor() {
    this.socket.on('connect', () => this.connected.set(true));
    this.socket.on('disconnect', () => this.connected.set(false));
  }
}
