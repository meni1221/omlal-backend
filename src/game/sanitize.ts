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
    isReader: Boolean(state.round && state.round.playerId === player?.id),
    isBot: player?.isBot ?? false,
    connected: player?.connected ?? false,
    hasGuessed: Boolean(state.round?.guess && state.round.guess.playerId === playerId),
    cardValues: player ? [...player.cardValues] : [],
    guessedCards: player ? player.guessedCards.map((card) => ({ ...card })) : [],
  };
}

function toRoundView(state: RoomState, viewerId: string | null): RoundView | null {
  const round = state.round;
  if (!round) return null;
  const revealed = round.revealedAt !== null;
  const myGuess =
    round.guess && viewerId === round.guess.playerId ? round.guess.value : null;

  return {
    index: round.index,
    playerId: round.playerId,
    card: toPublicCard(round.card),
    revealedCard: revealed ? round.card : null,
    myGuess,
    submittedCount: round.guess ? 1 : 0,
    totalGuessers: 1,
    deadlineAt: state.phase === 'guessing' ? new Date(round.deadlineAt).toISOString() : null,
    results: revealed && round.result ? [round.result] : null,
  };
}

/** Per-recipient projection — the security boundary for hidden scores. */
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
    history: state.history.map((item) => ({
      index: item.index,
      result: { ...item.result },
    })),
    paused: state.paused,
    pausedRemainingMs: state.pausedRemainingMs,
    version: state.version,
    updatedAt: new Date(state.updatedAt).toISOString(),
    serverTime: new Date(now).toISOString(),
  };
}
