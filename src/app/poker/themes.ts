/**
 * Table themes: everyday boards plus holiday themes.
 * Colours are applied as CSS variables; decorations are emoji that drift across the background.
 */
export interface Theme {
  id: string;
  name: string;
  icon: string;
  holiday: boolean;
  /** Felt gradient: centre, middle, edge. */
  felt: [string, string, string];
  /** Wooden/leather rail and its outer edge. */
  rail: string;
  railEdge: string;
  /** Page background behind the table. */
  page: string;
  /** Card back stripes. */
  cardBack: [string, string];
  /** Accent for highlights (pot, current street). */
  accent: string;
  /** Background decorations and how they move. */
  decorations: string[];
  motion: 'fall' | 'rise' | 'float' | 'none';
  /** Faint emblem printed in the middle of the felt. */
  emblem?: string;
}

const base = { holiday: false, motion: 'none' as const, decorations: [] as string[] };

export const THEMES: Theme[] = [
  // ------------------------------------------------------------ everyday boards
  {
    ...base, id: 'classic', name: 'Classic Green', icon: '♠',
    felt: ['#3a8b5c', '#1f6b40', '#154d2e'], rail: '#4a2f1e', railEdge: '#2a1a10',
    page: 'radial-gradient(circle at 50% 20%, #221a3d, #0b0816 75%)', cardBack: ['#6c3cc4', '#5a2fae'], accent: '#ffd54a',
  },
  {
    ...base, id: 'midnight', name: 'Midnight Blue', icon: '🌙',
    felt: ['#2f5fa8', '#1d3f7a', '#122a55'], rail: '#1b1b24', railEdge: '#0a0a10',
    page: 'radial-gradient(circle at 50% 20%, #142040, #05070f 75%)', cardBack: ['#1e3a8a', '#172f6e'], accent: '#7dd3fc',
  },
  {
    ...base, id: 'royal', name: 'Royal Purple', icon: '👑',
    felt: ['#7b4bc4', '#57309a', '#3b1f6e'], rail: '#3a2a12', railEdge: '#1e1508',
    page: 'radial-gradient(circle at 50% 20%, #2d1a4d, #0d0716 75%)', cardBack: ['#b8860b', '#8b6508'], accent: '#facc15',
  },
  {
    ...base, id: 'crimson', name: 'Casino Red', icon: '🎰',
    felt: ['#b33a3a', '#8a2323', '#5e1616'], rail: '#1f1410', railEdge: '#0c0806',
    page: 'radial-gradient(circle at 50% 20%, #3a1414, #0d0505 75%)', cardBack: ['#111827', '#1f2937'], accent: '#fde047',
  },
  {
    ...base, id: 'charcoal', name: 'Charcoal', icon: '🖤',
    felt: ['#4b5563', '#374151', '#1f2937'], rail: '#111111', railEdge: '#000000',
    page: 'radial-gradient(circle at 50% 20%, #1f2430, #07080b 75%)', cardBack: ['#b91c1c', '#991b1b'], accent: '#f59e0b',
  },

  // ------------------------------------------------------------------ holidays
  {
    id: 'christmas', name: 'Christmas', icon: '🎄', holiday: true,
    felt: ['#2f8a4c', '#1b6a35', '#0f4a24'], rail: '#8b1a1a', railEdge: '#4a0b0b',
    page: 'radial-gradient(circle at 50% 15%, #1c3350, #070d18 75%)', cardBack: ['#b91c1c', '#e5e7eb'], accent: '#fde68a',
    decorations: ['❄️', '❄️', '❅', '🎄', '⭐', '🎁', '❆'], motion: 'fall', emblem: '🎄',
  },
  {
    id: 'newyear', name: 'New Year', icon: '🎆', holiday: true,
    felt: ['#22223a', '#15152a', '#0a0a18'], rail: '#b8902b', railEdge: '#6b5216',
    page: 'radial-gradient(circle at 50% 10%, #241a3d, #04030a 70%)', cardBack: ['#d4af37', '#1a1a2e'], accent: '#fcd34d',
    decorations: ['🎆', '✨', '🎇', '🥂', '🎉', '✨'], motion: 'float', emblem: '🥂',
  },
  {
    id: 'lunarnewyear', name: 'Lunar New Year', icon: '🧧', holiday: true,
    felt: ['#c23a2b', '#9b2318', '#6e170f'], rail: '#d4a017', railEdge: '#7a5c0b',
    page: 'radial-gradient(circle at 50% 15%, #4a1010, #120404 75%)', cardBack: ['#d4a017', '#b91c1c'], accent: '#fde047',
    decorations: ['🏮', '🧧', '🧨', '🐉', '🍊', '🏮'], motion: 'float', emblem: '🏮',
  },
  {
    id: 'valentine', name: "Valentine's Day", icon: '💘', holiday: true,
    felt: ['#c4436d', '#9c2c52', '#6e1c3a'], rail: '#f0f0f0', railEdge: '#b9a5ad',
    page: 'radial-gradient(circle at 50% 15%, #4a1430, #12040b 75%)', cardBack: ['#e11d48', '#fda4af'], accent: '#fecdd3',
    decorations: ['💖', '💕', '❤️', '💘', '🌹', '💗'], motion: 'rise', emblem: '💘',
  },
  {
    id: 'holi', name: 'Holi', icon: '🎨', holiday: true,
    felt: ['#0ea5a3', '#0a7f8a', '#075c6e'], rail: '#f59e0b', railEdge: '#9a5b06',
    page: 'linear-gradient(135deg, #3b0a45 0%, #0b3a4a 50%, #4a2a05 100%)', cardBack: ['#ec4899', '#22c55e'], accent: '#fde047',
    decorations: ['🟣', '🟡', '🟢', '🔵', '🟠', '🌸', '🎨'], motion: 'float', emblem: '🎨',
  },
  {
    id: 'stpatrick', name: "St. Patrick's Day", icon: '☘️', holiday: true,
    felt: ['#38a352', '#23803a', '#155e27'], rail: '#d4a017', railEdge: '#7a5c0b',
    page: 'radial-gradient(circle at 50% 15%, #123a1d, #031007 75%)', cardBack: ['#16a34a', '#facc15'], accent: '#fde047',
    decorations: ['☘️', '🍀', '🌈', '🪙', '☘️'], motion: 'fall', emblem: '🍀',
  },
  {
    id: 'easter', name: 'Easter', icon: '🐣', holiday: true,
    felt: ['#7cc6a4', '#56a684', '#3a8466'], rail: '#e9d5ff', railEdge: '#a78bfa',
    page: 'linear-gradient(160deg, #2a2148, #13202e 60%, #2b1f33)', cardBack: ['#f9a8d4', '#a5f3fc'], accent: '#fef08a',
    decorations: ['🐣', '🥚', '🌷', '🐰', '🌼', '🥚'], motion: 'float', emblem: '🐰',
  },
  {
    id: 'july4', name: '4th of July', icon: '🎇', holiday: true,
    felt: ['#2b4c9b', '#1d3878', '#132654'], rail: '#b91c1c', railEdge: '#5e0e0e',
    page: 'radial-gradient(circle at 50% 10%, #1a2550, #04060f 70%)', cardBack: ['#b91c1c', '#f8fafc'], accent: '#fca5a5',
    decorations: ['🎆', '🎇', '⭐', '🇺🇸', '✨', '🎆'], motion: 'float', emblem: '⭐',
  },
  {
    id: 'halloween', name: 'Halloween', icon: '🎃', holiday: true,
    felt: ['#3b2a4f', '#2a1c3a', '#170f22'], rail: '#e8730c', railEdge: '#7a3a04',
    page: 'radial-gradient(circle at 50% 15%, #2a1530, #050208 75%)', cardBack: ['#ea580c', '#111827'], accent: '#fb923c',
    decorations: ['🎃', '🦇', '👻', '🕸️', '🦇', '🍬'], motion: 'float', emblem: '🎃',
  },
  {
    id: 'diwali', name: 'Diwali', icon: '🪔', holiday: true,
    felt: ['#7a1f5c', '#5c1445', '#3d0d2e'], rail: '#d4a017', railEdge: '#7a5c0b',
    page: 'radial-gradient(circle at 50% 15%, #3d1a05, #0f0502 75%)', cardBack: ['#f59e0b', '#9d174d'], accent: '#fcd34d',
    decorations: ['🪔', '✨', '🎆', '🪔', '🌼', '✨'], motion: 'rise', emblem: '🪔',
  },
  {
    id: 'thanksgiving', name: 'Thanksgiving', icon: '🦃', holiday: true,
    felt: ['#9a5b2a', '#7a431c', '#552d12'], rail: '#3b2412', railEdge: '#1c1008',
    page: 'radial-gradient(circle at 50% 15%, #3a2210, #0e0703 75%)', cardBack: ['#c2410c', '#a16207'], accent: '#fdba74',
    decorations: ['🍂', '🍁', '🍂', '🦃', '🌽', '🥧'], motion: 'fall', emblem: '🦃',
  },
  {
    id: 'hanukkah', name: 'Hanukkah', icon: '🕎', holiday: true,
    felt: ['#2f5fb0', '#20468a', '#152f60'], rail: '#d1d5db', railEdge: '#8b95a5',
    page: 'radial-gradient(circle at 50% 15%, #13244a, #03060f 75%)', cardBack: ['#2563eb', '#e5e7eb'], accent: '#bfdbfe',
    decorations: ['✡️', '🕎', '✨', '🪙', '❄️'], motion: 'fall', emblem: '🕎',
  },
];

export const DEFAULT_THEME = 'classic';
export const AUTO_THEME = 'auto';

export function findTheme(id: string | null | undefined): Theme {
  return THEMES.find(t => t.id === id) ?? THEMES[0];
}

// --------------------------------------------------------------- auto by date

/** Holidays whose date moves each year (start day of the main celebration), 2026–2030. */
const MOVING: Record<string, Record<number, [number, number]>> = {
  lunarnewyear: { 2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13], 2030: [2, 3] },
  holi: { 2026: [3, 4], 2027: [3, 22], 2028: [3, 11], 2029: [3, 1], 2030: [3, 20] },
  easter: { 2026: [4, 5], 2027: [3, 28], 2028: [4, 16], 2029: [4, 1], 2030: [4, 21] },
  diwali: { 2026: [11, 8], 2027: [10, 29], 2028: [10, 17], 2029: [11, 5], 2030: [10, 26] },
  hanukkah: { 2026: [12, 4], 2027: [12, 24], 2028: [12, 12], 2029: [12, 1], 2030: [12, 20] },
};

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const DAY = 86_400_000;

/** Fourth Thursday of November. */
function thanksgiving(year: number): number {
  const nov1 = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  return day(year, 11, 1 + ((4 - nov1 + 7) % 7) + 21);
}

/** The holiday theme for a date (in the viewer's local calendar), or null on ordinary days. */
export function holidayThemeFor(date = new Date()): string | null {
  const y = date.getFullYear();
  const t = day(y, date.getMonth() + 1, date.getDate());
  const within = (start: number, before: number, after: number) => t >= start - before * DAY && t <= start + after * DAY;
  const moving = (id: string, before: number, after: number) => {
    const d = MOVING[id]?.[y];
    return !!d && within(day(y, d[0], d[1]), before, after);
  };

  if (within(day(y, 12, 31), 1, 1) || within(day(y, 1, 1), 1, 1)) return 'newyear';
  if (within(day(y, 12, 25), 7, 1)) return 'christmas';
  if (moving('hanukkah', 0, 7)) return 'hanukkah';
  if (moving('diwali', 3, 1)) return 'diwali';
  if (moving('lunarnewyear', 3, 4)) return 'lunarnewyear';
  if (moving('holi', 2, 1)) return 'holi';
  if (moving('easter', 3, 1)) return 'easter';
  if (within(day(y, 2, 14), 4, 1)) return 'valentine';
  if (within(day(y, 3, 17), 3, 1)) return 'stpatrick';
  if (within(day(y, 7, 4), 3, 1)) return 'july4';
  if (within(day(y, 10, 31), 7, 1)) return 'halloween';
  if (within(thanksgiving(y), 3, 3)) return 'thanksgiving';
  return null;
}

/** Resolve a room's theme setting ("auto" or an id) to an actual theme. */
export function resolveTheme(setting: string | null | undefined, date = new Date()): Theme {
  if (!setting || setting === AUTO_THEME) return findTheme(holidayThemeFor(date) ?? DEFAULT_THEME);
  return findTheme(setting);
}
