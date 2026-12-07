import { ChangeDetectionStrategy, Component, ElementRef, effect, input, viewChild } from '@angular/core';

/** A <video> bound to a MediaStream. Always muted — audio is played by <app-remote-audio>. */
@Component({
  selector: 'app-video-tile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<video #v autoplay playsinline muted [class.mirror]="mirror()"></video>`,
  styles: [`
    :host { display: block; width: 100%; height: 100%; }
    video { width: 100%; height: 100%; object-fit: cover; display: block; background: #000; }
    .mirror { transform: scaleX(-1); }
  `],
})
export class VideoTileComponent {
  stream = input<MediaStream | null>(null);
  mirror = input(false);
  private video = viewChild.required<ElementRef<HTMLVideoElement>>('v');

  constructor() {
    effect(() => {
      const el = this.video().nativeElement;
      const s = this.stream();
      if (el.srcObject !== s) {
        el.srcObject = s;
        if (s) el.play().catch(() => {});
      }
    });
  }
}
