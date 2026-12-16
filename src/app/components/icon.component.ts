import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type IconName =
  | 'video' | 'mic' | 'speaker' | 'chat' | 'pause' | 'play' | 'history' | 'settings'
  | 'leave' | 'link' | 'check' | 'wifi' | 'eye' | 'menu';

/**
 * Simple solid icons drawn as inline SVG (24×24 grid), coloured with `currentColor`.
 * `off` draws a diagonal slash (muted mic, camera off, sound off…).
 */
@Component({
  selector: 'app-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      @switch (name()) {
        @case ('menu') {
          <path class="line" d="M4 6.5h16M4 12h16M4 17.5h16" />
        }
        @case ('video') {
          <rect x="2" y="6" width="13" height="12" rx="3" />
          <path d="M16.5 10.2 22 7v10l-5.5-3.2z" />
        }
        @case ('mic') {
          <rect x="8.5" y="2" width="7" height="12.5" rx="3.5" />
          <path class="line" d="M5 11a7 7 0 0 0 14 0M12 18v3.5M8 21.5h8" />
        }
        @case ('speaker') {
          <path d="M3 9h4l5-4.2v14.4L7 15H3z" />
          <path class="line" d="M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8" />
        }
        @case ('chat') {
          <path fill-rule="evenodd"
            d="M5 3.5h14A2.5 2.5 0 0 1 21.5 6v9.5A2.5 2.5 0 0 1 19 18h-9l-4.5 3.8V18H5a2.5 2.5 0 0 1-2.5-2.5V6A2.5 2.5 0 0 1 5 3.5zM7 8.3h10v1.8H7zm0 3.8h6.5v1.8H7z" />
        }
        @case ('pause') {
          <rect x="6" y="5" width="4.2" height="14" rx="1.2" />
          <rect x="13.8" y="5" width="4.2" height="14" rx="1.2" />
        }
        @case ('play') {
          <path d="M7.5 4.8a1 1 0 0 1 1.5-.86l10.2 6.2a1 1 0 0 1 0 1.72L9 18.06a1 1 0 0 1-1.5-.86z" />
        }
        @case ('history') {
          <path fill-rule="evenodd"
            d="M6 2.5h9.5L20 7v13a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20V4A1.5 1.5 0 0 1 6 2.5zM8 10h8v1.6H8zm0 3.5h8v1.6H8zm0 3.5h5v1.6H8z" />
        }
        @case ('settings') {
          <path class="line" d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h3M11 12h9" />
          <circle cx="15" cy="7" r="2.4" /><circle cx="9" cy="17" r="2.4" />
        }
        @case ('leave') {
          <path class="line" d="M10 4H6a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 6 20h4M15 8l4 4-4 4M19 12H9.5" />
        }
        @case ('link') {
          <path class="line" d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1-1" />
        }
        @case ('check') {
          <path class="line" d="M5 12.5l4.5 4.5L19 7.5" />
        }
        @case ('eye') {
          <path fill-rule="evenodd" d="M12 5c5 0 8.8 3.6 10 7-1.2 3.4-5 7-10 7S3.2 15.4 2 12c1.2-3.4 5-7 10-7zm0 3.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z" />
          <circle cx="12" cy="12" r="1.8" />
        }
        @case ('wifi') {
          <path class="line" d="M2.5 9a14 14 0 0 1 19 0M5.8 12.6a9 9 0 0 1 12.4 0M9.2 16.1a4 4 0 0 1 5.6 0" />
          <circle cx="12" cy="19.5" r="1.4" />
        }
      }
      @if (off()) {
        <path class="slash-bg" d="M4 3 21 20" />
        <path class="slash" d="M3.5 3.5 20.5 20.5" />
      }
    </svg>
  `,
  styles: [`
    :host { display: inline-flex; width: 1.25em; height: 1.25em; }
    svg { width: 100%; height: 100%; fill: currentColor; overflow: visible; }
    .line { fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
    .slash { fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; }
    /* Thin gap next to the slash so it reads clearly over the glyph. */
    .slash-bg { fill: none; stroke: var(--icon-bg, #000); stroke-width: 2.4; stroke-linecap: round; }
  `],
})
export class IconComponent {
  name = input.required<IconName>();
  off = input(false);
}
