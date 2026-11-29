import type {
  Card,
  GameStateView,
  PlayerView,
  PublicCard,
  RoomState,
  RoundView,
} from './types';

export function toPublicCard(card: Card): PublicCard {
  return { id: card.id, text: card.text, category: card.category };
}

function toPlayerView(state: RoomState, playerId: string): PlayerView {
  const player = state.players.find((p) => p.id === playerId);
  return {
    id: player?.id ?? playerId,
    name: player?.name ?? '',
    avatar: player?.avatar ?? 'panda',
    cards: player?.cards ?? 0,
    isHost: player?.id === state.hostId,
    isReader: Boolean(state.round && state.round.readerId === player?.id),
    isBot: player?.isBot ?? false,
    connected: player?.connected ?? false,
    hasGuessed: Boolean(state.round?.guesses[playerId]),
  };
}

function toRoundView(
  state: RoomState,
  viewerId: string | null,
): RoundView | null {
  const round = state.round;
  if (!round) return null;
  const revealed = round.revealedAt !== null;
  const guess = viewerId ? round.guesses[viewerId] : undefined;

  return {
    index: round.index,
    readerId: round.readerId,
    card: toPublicCard(round.card),
    // Hidden score is only ever projected after the reveal.
    revealedCard: revealed ? round.card : null,
    myGuess: guess ? guess.value : null,
    submittedCount: Object.keys(round.guesses).length,
    totalGuessers: round.totalGuessers,
    deadlineAt:
      state.phase === 'guessing' ? new Date(round.deadlineAt).toISOString() : null,
    // Other players' guesses stay secret until the reveal.
    results: revealed ? round.results : null,
  };
}

/**
 * Per-recipient projection. This is the security boundary: a client can only
 * ever receive the state built for its own player id (or the anonymous
 * projection with `viewerId = null`).
 */
export function projectState(
  state: RoomState,
  viewerId: string | null,
  now: number,
): GameStateView {
  return {
    roomCode: state.roomCode,
    phase: state.phase,
    hostId: state.hostId,
    players: state.players.map((p) => toPlayerView(state, p.id)),
    round: toRoundView(state, viewerId),
    targetCards: state.targetCards,
    winnerIds: [...state.winnerIds],
    version: state.version,
    updatedAt: new Date(state.updatedAt).toISOString(),
    serverTime: new Date(now).toISOString(),
  };
}
