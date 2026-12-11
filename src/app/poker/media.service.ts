import { Injectable, inject, signal } from '@angular/core';
import { RtcSignal } from './protocol';
import { SocketService } from './socket.service';

interface Peer {
  pc: RTCPeerConnection;
  stream: MediaStream;
  pendingIce: RTCIceCandidateInit[];
  initiator: boolean;
  createdAt: number;
  /** When the link last went 'disconnected' (it often recovers by itself). */
  disconnectedAt?: number;
}

/** How a voice/video link to one person is doing (shown in the sound menu). */
export type LinkState = 'connecting' | 'connected' | 'relay' | 'failed';

/**
 * Voice & video between players using a WebRTC mesh (every player connects to every other).
 * Fine for a poker table (≤ 9 people at low resolution). The server only relays signaling.
 *
 * Design choice that keeps it simple: every connection always carries one audio and one video
 * transceiver. Turning the camera/mic on or off just swaps or disables the track, so no
 * renegotiation is ever needed.
 */
@Injectable({ providedIn: 'root' })
export class MediaService {
  private socket = inject(SocketService).socket;
  private peers = new Map<string, Peer>();
  private earlyIce = new Map<string, RTCIceCandidateInit[]>();
  private iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

  readonly localStream = signal<MediaStream | null>(null);
  readonly micOn = signal(false);
  readonly camOn = signal(false);
  readonly error = signal<string | null>(null);
  /** Remote streams keyed by player id. */
  readonly remoteStreams = signal<Record<string, MediaStream>>({});
  /** True when the browser blocked audio playback until the user taps the page. */
  readonly audioBlocked = signal(false);
  /** Bumped after the first tap so audio elements retry playing. */
  readonly audioUnlock = signal(0);
  /** Link health per person. */
  readonly links = signal<Record<string, LinkState>>({});

  /** Our member id in the current room (decides who calls whom when both try at once). */
  private myId = '';
  /** People currently in the room with us (connected), and since when each has had no link. */
  private wanted = new Set<string>();
  private missingSince = new Map<string, number>();

  constructor() {
    this.socket.on('rtc:signal', s => void this.handleSignal(s));
    this.socket.on('rtc:peer-left', id => this.closePeer(id));
    if (typeof document !== 'undefined') {
      document.addEventListener('pointerdown', () => {
        if (this.audioBlocked()) {
          this.audioBlocked.set(false);
          this.audioUnlock.update(n => n + 1);
        }
      });
    }
    // Self-repair: re-call anyone we should hear but have no working link with.
    setInterval(() => this.repair(), 4000);
    fetch('/ice-servers')
      .then(r => (r.ok ? r.json() : null))
      .then(list => list && (this.iceServers = list))
      .catch(() => {});
  }

  // ---------------------------------------------------------- local media

  /** Ask for camera + mic. Falls back to audio-only, then to watch/listen-only. */
  async start(wantVideo = true, wantAudio = true): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.error.set('Camera/mic need HTTPS (or localhost).');
      return;
    }
    const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const video: MediaTrackConstraints = { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { max: 20 }, facingMode: 'user' };
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: wantAudio && audio, video: wantVideo && video });
    } catch {
      try {
        if (wantAudio) stream = await navigator.mediaDevices.getUserMedia({ audio });
        this.error.set('Camera unavailable — joined with mic only.');
      } catch {
        this.error.set('No camera/mic access — you can still see and hear others.');
      }
    }
    if (!stream) stream = new MediaStream();
    this.localStream.set(stream);
    this.micOn.set(stream.getAudioTracks().length > 0);
    this.camOn.set(stream.getVideoTracks().length > 0);
    this.pushTracksToPeers();
  }

  async toggleMic(): Promise<void> {
    const track = this.localStream()?.getAudioTracks()[0];
    if (!track) return this.acquire('audio');
    track.enabled = !track.enabled;
    this.micOn.set(track.enabled);
    this.announce();
  }

  async toggleCam(): Promise<void> {
    const track = this.localStream()?.getVideoTracks()[0];
    if (!track) return this.acquire('video');
    track.enabled = !track.enabled;
    this.camOn.set(track.enabled);
    this.announce();
  }

  /** Ask for a device the user didn't grant at first, then hot-swap it into every connection. */
  private async acquire(kind: 'audio' | 'video'): Promise<void> {
    try {
      const s = await navigator.mediaDevices.getUserMedia(
        kind === 'audio' ? { audio: { echoCancellation: true, noiseSuppression: true } } : { video: { width: { ideal: 320 }, height: { ideal: 240 } } },
      );
      const track = s.getTracks()[0];
      const local = this.localStream() ?? new MediaStream();
      local.addTrack(track);
      // New MediaStream object so components re-bind srcObject.
      this.localStream.set(new MediaStream(local.getTracks()));
      (kind === 'audio' ? this.micOn : this.camOn).set(true);
      this.error.set(null);
      this.pushTracksToPeers();
      this.announce();
    } catch {
      this.error.set(`Couldn't access your ${kind === 'audio' ? 'microphone' : 'camera'}. Check browser permissions.`);
    }
  }

  /** Tell the table whether our mic/cam are on (drives the UI on other clients). */
  announce(): void {
    this.socket.emit('media:state', { mic: this.micOn(), cam: this.camOn() });
  }

  stop(): void {
    this.wanted.clear();
    this.myId = '';
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.localStream()?.getTracks().forEach(t => t.stop());
    this.localStream.set(null);
    this.micOn.set(false);
    this.camOn.set(false);
  }

  // -------------------------------------------------------- peer handling

  /** Called right after (re)joining a room: we initiate a call to everyone already there. */
  connectTo(peerIds: string[], myId = this.myId): void {
    this.myId = myId;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.missingSince.clear();
    for (const id of peerIds) void this.call(id);
    this.announce();
  }

  /** Keep the call list in step with who's in the room (called on every table update). */
  sync(myId: string, connectedIds: string[]): void {
    this.myId = myId;
    this.wanted = new Set(connectedIds.filter(id => id !== myId));
    for (const id of [...this.peers.keys()]) if (!this.wanted.has(id)) this.closePeer(id);
  }

  /**
   * Every few seconds: if a link to someone is missing, failed, or stuck connecting, call them
   * again. Only one side of each pair does this (the one with the smaller id), so the two
   * browsers never call each other at the same moment.
   */
  private repair(): void {
    if (!this.myId) return;
    const now = Date.now();
    for (const id of this.wanted) {
      const peer = this.peers.get(id);
      const st = peer?.pc.connectionState;
      const broken = !peer
        || st === 'failed' || st === 'closed'
        || (st === 'disconnected' && now - (peer.disconnectedAt ?? now) > 8000)
        || ((st === 'new' || st === 'connecting') && now - peer.createdAt > 20000);
      if (!broken) {
        this.missingSince.delete(id);
        continue;
      }
      const since = this.missingSince.get(id) ?? now;
      this.missingSince.set(id, since);
      // Give the other side's own call a moment to arrive before stepping in.
      if (this.myId < id && now - since >= 6000) {
        this.missingSince.set(id, now);
        void this.call(id);
      }
    }
  }

  /** Tear down every link and call everyone again (the "Reconnect voice" button). */
  reconnectAll(): void {
    for (const id of this.wanted) void this.call(id);
  }

  private async call(peerId: string): Promise<void> {
    const peer = this.createPeer(peerId, true);
    peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
    peer.pc.addTransceiver('video', { direction: 'sendrecv' });
    await this.attachLocalTracks(peer.pc);
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    this.send(peerId, { kind: 'offer', sdp: offer.sdp! });
  }

  private createPeer(peerId: string, initiator: boolean): Peer {
    this.closePeer(peerId);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { pc, stream: new MediaStream(), pendingIce: this.earlyIce.get(peerId) ?? [], initiator, createdAt: Date.now() };
    this.setLink(peerId, 'connecting');
    this.earlyIce.delete(peerId);
    this.peers.set(peerId, peer);

    pc.onicecandidate = e => {
      if (e.candidate) this.send(peerId, { kind: 'ice', candidate: e.candidate.toJSON() });
    };
    pc.ontrack = e => {
      peer.stream.addTrack(e.track);
      this.remoteStreams.update(m => ({ ...m, [peerId]: peer.stream }));
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(peerId) !== peer) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        peer.disconnectedAt = undefined;
        void this.checkRelay(peerId, peer);
      } else if (st === 'disconnected') {
        peer.disconnectedAt = Date.now();
      } else if (st === 'failed') {
        this.setLink(peerId, 'failed');
        // Try an ICE restart right away (cheap); repair() re-calls if that doesn't help.
        if (peer.initiator) void this.restartIce(peerId, peer);
      } else if (st === 'connecting' || st === 'new') {
        this.setLink(peerId, 'connecting');
      }
    };
    return peer;
  }

  private async handleSignal({ peer: peerId, data }: RtcSignal): Promise<void> {
    try {
      if (data.kind === 'offer') {
        const mine = this.peers.get(peerId);
        // ICE restart on a link that's already set up: answer on the same connection.
        if (mine && data.restart && mine.pc.signalingState === 'stable' && mine.pc.remoteDescription) {
          await mine.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
          const answer = await mine.pc.createAnswer();
          await mine.pc.setLocalDescription(answer);
          this.send(peerId, { kind: 'answer', sdp: answer.sdp! });
          return;
        }
        // Both of us called at the same moment: the one with the bigger id keeps its own call.
        if (mine?.pc.signalingState === 'have-local-offer' && this.myId > peerId) return;
        // Otherwise a fresh offer means a fresh session from that peer.
        const peer = this.createPeer(peerId, false);
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        for (const t of peer.pc.getTransceivers()) t.direction = 'sendrecv';
        await this.attachLocalTracks(peer.pc);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        this.send(peerId, { kind: 'answer', sdp: answer.sdp! });
        await this.flushIce(peer);
      } else if (data.kind === 'answer') {
        const peer = this.peers.get(peerId);
        if (peer?.pc.signalingState === 'have-local-offer') {
          await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
          await this.flushIce(peer);
        }
      } else if (data.kind === 'ice') {
        const peer = this.peers.get(peerId);
        if (!peer) {
          // ICE can race ahead of the offer being processed.
          this.earlyIce.set(peerId, [...(this.earlyIce.get(peerId) ?? []), data.candidate]);
        } else if (peer.pc.remoteDescription) {
          await peer.pc.addIceCandidate(data.candidate);
        } else {
          peer.pendingIce.push(data.candidate);
        }
      }
    } catch (err) {
      console.warn('WebRTC signal error', err);
    }
  }

  private async restartIce(peerId: string, peer: Peer): Promise<void> {
    try {
      if (peer.pc.signalingState !== 'stable') return;
      const offer = await peer.pc.createOffer({ iceRestart: true });
      await peer.pc.setLocalDescription(offer);
      this.send(peerId, { kind: 'offer', sdp: offer.sdp!, restart: true });
    } catch {
      /* repair() will re-call */
    }
  }

  /** Connected: note whether it goes direct or through the relay (TURN). */
  private async checkRelay(peerId: string, peer: Peer): Promise<void> {
    let relay = false;
    try {
      const report = await peer.pc.getStats();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const byId = new Map<string, any>();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      report.forEach((r: any) => byId.set(r.id, r));
      for (const r of byId.values()) {
        if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
          const local = byId.get(r.localCandidateId);
          const remote = byId.get(r.remoteCandidateId);
          if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') relay = true;
        }
      }
    } catch {
      /* stats are only informational */
    }
    if (this.peers.get(peerId) === peer) this.setLink(peerId, relay ? 'relay' : 'connected');
  }

  private setLink(peerId: string, state: LinkState | null): void {
    this.links.update(m => {
      const { [peerId]: _, ...rest } = m;
      return state ? { ...rest, [peerId]: state } : rest;
    });
  }

  private async flushIce(peer: Peer): Promise<void> {
    for (const c of peer.pendingIce.splice(0)) {
      await peer.pc.addIceCandidate(c).catch(() => {});
    }
  }

  private async attachLocalTracks(pc: RTCPeerConnection): Promise<void> {
    const local = this.localStream();
    for (const t of pc.getTransceivers()) {
      const kind = t.receiver.track.kind;
      const track = kind === 'audio' ? local?.getAudioTracks()[0] : local?.getVideoTracks()[0];
      await t.sender.replaceTrack(track ?? null).catch(() => {});
    }
  }

  private pushTracksToPeers(): void {
    for (const p of this.peers.values()) void this.attachLocalTracks(p.pc);
  }

  private closePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    this.peers.delete(peerId);
    this.setLink(peerId, null);
    this.remoteStreams.update(m => {
      const { [peerId]: _, ...rest } = m;
      return rest;
    });
  }

  private send(peer: string, data: RtcSignal['data']): void {
    this.socket.emit('rtc:signal', { peer, data });
  }
}
