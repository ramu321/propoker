import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, viewChild } from '@angular/core';
import { MediaService } from '../poker/media.service';

@Component({
  selector: 'app-audio-sink',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<audio #a autoplay></audio>`,
})
export class AudioSinkComponent {
  private media = inject(MediaService);
  stream = input.required<MediaStream>();
  private audio = viewChild.required<ElementRef<HTMLAudioElement>>('a');

  constructor() {
    effect(() => {
      this.media.audioUnlock(); // retry after the user taps
      const el = this.audio().nativeElement;
      if (el.srcObject !== this.stream()) el.srcObject = this.stream();
      el.play().catch(() => this.media.audioBlocked.set(true));
    });
  }
}

/** Plays every remote player's audio, independent of where (or whether) their video is shown. */
@Component({
  selector: 'app-remote-audio',
  standalone: true,
  imports: [AudioSinkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (entry of streams(); track entry[0]) {
      <app-audio-sink [stream]="entry[1]" />
    }
  `,
  styles: [`:host { display: none; }`],
})
export class RemoteAudioComponent {
  private media = inject(MediaService);
  streams = computed(() => Object.entries(this.media.remoteStreams()));
}
