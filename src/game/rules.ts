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

/** Hebrew bot personas used when a player chooses to play against bots. */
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
}

/**
 * Pure scoring for a single guess.
 * `distance` is null for a missing (timed-out) guess.
 */
export function scoreGuess(value: number | null, misery: number): ScoreBreakdown {
  if (value === null) {
    return { distance: null, awarded: 0, outcome: 'timeout' };
  }
  const distance = Math.abs(value - misery);
  if (distance <= RULES.perfectRange) {
    return { distance, awarded: RULES.perfectAward, outcome: 'perfect' };
  }
  if (distance <= RULES.closeRange) {
    return { distance, awarded: RULES.closeAward, outcome: 'close' };
  }
  return { distance, awarded: 0, outcome: 'miss' };
}

export function isMisery(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100;
}
