import type { GuessOutcome } from './types';

export const RULES = {
  minPlayers: 2,
  maxPlayers: 8,
  targetCards: 10,
  perfectRange: 5,
  closeRange: 15,
  perfectAward: 2,
  closeAward: 1,
  roundSeconds: 45,
  reconnectGraceSeconds: 60,
  /** Width of the two starting range cards. */
  rangeMinWidth: 18,
  rangeMaxWidth: 30,
} as const;

export const AVATARS = [
  'panda',
  'fox',
  'cat',
  'frog',
  'penguin',
  'lion',
  'koala',
  'owl',
  'shark',
  'dino',
] as const;

export const BOT_NAMES = [
  'אומללית',
  'שמעון',
  'דפנה',
  'חיים',
  'נועה',
  'אהרון',
  'גילי',
  'רבקה',
  'יואב',
  'שולה',
  'איתמר',
  'לאה',
] as const;

export const CATEGORIES = [
  'עבודה',
  'משפחה',
  'זוגיות',
  'תחבורה',
  'כספים',
  'בריאות',
  'טכנולוגיה',
  'חופשות',
  'שכנים',
  'חברה',
  'אוכל',
  'ספורט',
  'ביורוקרטיה',
  'בית',
  'קניות',
] as const;

export type Category = (typeof CATEGORIES)[number];

export interface ScoreBreakdown {
  distance: number | null;
  awarded: number;
  outcome: GuessOutcome;
  inRange: boolean;
}

/**
 * Turn scoring. The player's two starting cards define a personal range.
 * - accurate (≤5) AND score inside the range → 2 cards ("perfect")
 * - score inside the range → 1 card ("close")
 * - otherwise → 0 cards ("miss")
 */
export function scoreTurn(
  guess: number | null,
  misery: number,
  rangeLow: number,
  rangeHigh: number,
): ScoreBreakdown {
  if (guess === null) {
    return { distance: null, awarded: 0, outcome: 'timeout', inRange: false };
  }
  const distance = Math.abs(guess - misery);
  const inRange = misery >= rangeLow && misery <= rangeHigh;
  if (inRange && distance <= RULES.perfectRange) {
    return { distance, awarded: RULES.perfectAward, outcome: 'perfect', inRange: true };
  }
  if (inRange) {
    return { distance, awarded: RULES.closeAward, outcome: 'close', inRange: true };
  }
  return { distance, awarded: 0, outcome: 'miss', inRange: false };
}

/** Generates the two starting cards for a player (low + high bound). */
export function randomRange(rng: () => number): { rangeLow: number; rangeHigh: number } {
  const width =
    RULES.rangeMinWidth +
    Math.floor(rng() * (RULES.rangeMaxWidth - RULES.rangeMinWidth + 1));
  const low = 1 + Math.floor(rng() * (100 - width));
  return { rangeLow: low, rangeHigh: low + width };
}

export function isMisery(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100;
}
