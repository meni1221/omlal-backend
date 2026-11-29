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
  correctPlacement: boolean;
}

/**
 * Which slot between/around the player's collected cards does a value fall into?
 * 0 = below them all, values.length = above them all, otherwise the gap index.
 */
export function slotOf(value: number, cardValues: number[]): number {
  return cardValues.filter((card) => card < value).length;
}

/**
 * Position decides, not precision: the guess wins a card when it lands in the
 * same slot relative to the player's cards as the true misery score.
 */
export function scorePlacement(
  guess: number | null,
  misery: number,
  cardValues: number[],
): ScoreBreakdown {
  if (guess === null) {
    return { distance: null, awarded: 0, outcome: 'timeout', correctPlacement: false };
  }
  const correctPlacement = slotOf(guess, cardValues) === slotOf(misery, cardValues);
  return {
    distance: Math.abs(guess - misery),
    awarded: correctPlacement ? 1 : 0,
    outcome: correctPlacement ? 'close' : 'miss',
    correctPlacement,
  };
}

/** Two original starting cards with distinct ratings, sorted low to high. */
export function randomStartingCards(rng: () => number): number[] {
  const first = 1 + Math.floor(rng() * 100);
  const drawn = 1 + Math.floor(rng() * 100);
  // Deterministic RNGs may return the same value twice — never loop forever.
  const second = drawn === first ? (first === 100 ? first - 1 : first + 1) : drawn;
  return [first, second].sort((a, b) => a - b);
}

export function isMisery(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100;
}
