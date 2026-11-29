export type GamePhase = 'lobby' | 'guessing' | 'reveal' | 'game_over';

/** A scenario card as published to players. Never carries the hidden score. */
export interface PublicCard {
  id: string;
  text: string;
  category: string;
}

/** Server-only card: adds the hidden misery score (1..100). */
export interface RevealedCard extends PublicCard {
  misery: number;
}

export type Card = RevealedCard;

export interface Player {
  id: string;
  name: string;
  avatar: string;
  cards: number;
  connected: boolean;
  joinedAt: number;
  lastSeenAt: number;
  /** Two starting cards form this player's personal guessing range. */
  rangeLow: number;
  rangeHigh: number;
  isBot: boolean;
}

export interface Guess {
  playerId: string;
  value: number;
  submittedAt: number;
}

export type GuessOutcome = 'perfect' | 'close' | 'miss' | 'timeout';

export interface GuessResult {
  playerId: string;
  value: number | null;
  distance: number | null;
  awarded: number;
  outcome: GuessOutcome;
  /** True when the true score landed inside the player's personal range. */
  inRange: boolean;
}

export interface TurnRecord {
  /** 1-based turn number the guess belonged to. */
  index: number;
  result: GuessResult;
}

export interface Round {
  /** 1-based turn number. Each turn uses a different scenario card. */
  index: number;
  /** The one player whose turn it is. */
  playerId: string;
  card: Card;
  guess: Guess | null;
  startedAt: number;
  deadlineAt: number;
  revealedAt: number | null;
  result: GuessResult | null;
}

export interface RoomState {
  roomCode: string;
  phase: GamePhase;
  hostId: string;
  players: Player[];
  round: Round | null;
  targetCards: number;
  winnerIds: string[];
  version: number;
  createdAt: number;
  updatedAt: number;
  usedCardIds: string[];
  /** All revealed turns, so the scale can keep every placed guess on screen. */
  history: TurnRecord[];
}

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'ROOM_FULL'
  | 'ROOM_STARTED'
  | 'NOT_ENOUGH_PLAYERS'
  | 'NAME_TAKEN'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'AI_DISABLED'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL';

export interface GameError {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: GameError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T = never>(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): Result<T> {
  return { ok: false, error: { code, message, details } };
}

export interface CardSource {
  draw(excludeIds: string[]): Card | null;
}

export interface EngineContext {
  now: number;
  cards: CardSource;
  roundSeconds?: number;
  rng?: () => number;
}

/* ------------------------- network projections ------------------------- */

export interface PlayerView {
  id: string;
  name: string;
  avatar: string;
  cards: number;
  isHost: boolean;
  isReader: boolean;
  isBot: boolean;
  connected: boolean;
  hasGuessed: boolean;
  rangeLow: number;
  rangeHigh: number;
}

export interface RoundView {
  index: number;
  playerId: string;
  card: PublicCard | null;
  revealedCard: RevealedCard | null;
  myGuess: number | null;
  submittedCount: number;
  totalGuessers: number;
  deadlineAt: string | null;
  results: GuessResult[] | null;
}

export interface GameStateView {
  roomCode: string;
  phase: GamePhase;
  hostId: string;
  players: PlayerView[];
  round: RoundView | null;
  targetCards: number;
  winnerIds: string[];
  history: TurnRecord[];
  version: number;
  updatedAt: string;
  serverTime: string;
}
