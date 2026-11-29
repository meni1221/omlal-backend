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
  /** Server-controlled bot. Bots never hold a token or socket. */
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
}

export interface Round {
  index: number;
  readerId: string;
  card: Card;
  guesses: Record<string, Guess>;
  startedAt: number;
  deadlineAt: number;
  revealedAt: number | null;
  results: GuessResult[] | null;
  /** Connected players frozen when the round started. */
  totalGuessers: number;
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
  /** Internal: prevents repeating a card before the deck is exhausted. */
  usedCardIds: string[];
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
  /** Returns a card that is not in `excludeIds`, or null when the deck is exhausted. */
  draw(excludeIds: string[]): Card | null;
}

export interface EngineContext {
  now: number;
  cards: CardSource;
  /** Overrides RULES.roundSeconds when provided by configuration. */
  roundSeconds?: number;
}

/* ------------------------------------------------------------------ */
/* Public projections (what the network sees)                          */
/* ------------------------------------------------------------------ */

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
}

export interface RoundView {
  index: number;
  readerId: string;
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
  version: number;
  updatedAt: string;
  serverTime: string;
}
