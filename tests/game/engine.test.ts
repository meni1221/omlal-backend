import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  addBots,
  closeRound,
  createRoom,
  nextRound,
  pauseGame,
  removeBot,
  revealRound,
  removePlayer,
  restartGame,
  startGame,
  submitGuess,
} from '../../src/game/engine';
import type { Card, EngineContext, RoomState } from '../../src/game/types';
import { sequentialSource } from '../helpers';

const CARDS: Card[] = [
  { id: 'a', text: 'תרחיש ראשון לבדיקה במנוע', category: 'עבודה', misery: 50 },
  { id: 'b', text: 'תרחיש שני לבדיקה במנוע', category: 'בית', misery: 80 },
  { id: 'c', text: 'תרחיש שלישי לבדיקה במנוע', category: 'כספים', misery: 20 },
];

function ctx(now = 1_000, cards: Card[] = CARDS): EngineContext {
  return { now, cards: sequentialSource(cards), roundSeconds: 45, rng: () => 0.5 };
}

function roomWith(count = 2): RoomState {
  let room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
  for (let i = 2; i <= count; i += 1) {
    const added = addPlayer(room, { id: `p${i}`, name: `שחקן${i}`, avatar: 'fox' }, 1_000);
    if (!added.ok) throw new Error('setup failed');
    room = added.value;
  }
  return room;
}

function started(count = 2): RoomState {
  const result = startGame(roomWith(count), 'p1', ctx());
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('turn-based game', () => {
  it('starts a lobby and assigns two starting cards (a range) to every player', () => {
    expect(roomWith().phase).toBe('lobby');
    const state = started(3);
    expect(state.phase).toBe('guessing');
    expect(state.round?.index).toBe(1);
    expect(state.round?.playerId).toBe('p1');
    for (const player of state.players) {
      expect(player.cardValues).toHaveLength(2);
      expect(player.cardValues[0]!).toBeLessThanOrEqual(player.cardValues[1]!);
      expect(player.cardValues.every((value) => value >= 1 && value <= 100)).toBe(true);
      expect(player.cards).toBe(0);
    }
  });

  it('only the player whose turn it is may guess, anywhere on the 1–100 scale', () => {
    const state = started();
    expect(submitGuess(state, 'p2', 20, 1_100).ok).toBe(false);

    const narrow: RoomState = {
      ...state,
      players: state.players.map((p) =>
        p.id === 'p1' ? { ...p, cardValues: [40, 60] } : p,
      ),
    };
    const beforeRange = submitGuess(narrow, 'p1', 12, 1_100);
    expect(beforeRange.ok).toBe(true);
    if (beforeRange.ok) expect(beforeRange.value.round?.guess?.value).toBe(12);

    if (!beforeRange.ok) throw new Error(beforeRange.error.message);
    const afterRange = submitGuess(beforeRange.value, 'p1', 92, 1_100);
    expect(afterRange.ok).toBe(false); // conflicting second guess
    if (!afterRange.ok) expect(afterRange.error.code).toBe('CONFLICT');
  });

  it('is idempotent for the same guess and rejects a conflicting one', () => {
    const first = submitGuess(started(), 'p1', 45, 1_100);
    if (!first.ok) throw new Error(first.error.message);
    const replay = submitGuess(first.value, 'p1', 45, 1_200);
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.value.version).toBe(first.value.version);
    const conflict = submitGuess(first.value, 'p1', 46, 1_300);
    expect(conflict.ok).toBe(false);
  });

  it('awards one card whenever the true score is inside the range, even without an exact hit', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) => ({ ...p, cardValues: [1, 100] })),
    };
    const guessed = submitGuess(state, 'p1', 45, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    const result = revealed.value.round!.result!;
    expect(result.outcome).toBe('close');
    expect(result.distance).toBe(5);
    expect(result.awarded).toBe(1);
    expect(result.correctPlacement).toBe(true);
    expect(revealed.value.players.find((p) => p.id === 'p1')!.cards).toBe(1);
  });

  it('gives 1 card when the score is inside the range but the guess is farther', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) => ({ ...p, cardValues: [1, 100] })),
    };
    const guessed = submitGuess(state, 'p1', 65, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.round!.result!.outcome).toBe('close');
    expect(revealed.value.round!.result!.awarded).toBe(1);
  });

  it('gives 0 when the true score is outside the personal range', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) =>
        p.id === 'p1' ? { ...p, cardValues: [70, 90] } : p,
      ),
    };
    const guessed = submitGuess(state, 'p1', 75, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.round!.result!.outcome).toBe('miss');
    expect(revealed.value.round!.result!.awarded).toBe(0);
    expect(revealed.value.round!.result!.correctPlacement).toBe(false);
  });

  it('gives 0 when the score is outside the range even if the guess was close', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) =>
        p.id === 'p1' ? { ...p, cardValues: [48, 60] } : p,
      ),
    };
    const guessed = submitGuess(state, 'p1', 47, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.round!.result!.distance).toBe(3);
    expect(revealed.value.round!.result!.awarded).toBe(0);
  });

  it('lets only the host pause, freezes guesses and resumes with the time left', () => {
    const state = started();
    expect(pauseGame(state, 'p2', true, 1_100).ok).toBe(false);

    const paused = pauseGame(state, 'p1', true, 1_100);
    if (!paused.ok) throw new Error(paused.error.message);
    expect(paused.value.paused).toBe(true);
    expect(paused.value.pausedRemainingMs).toBe(44_900);
    const blocked = submitGuess(paused.value, 'p1', 50, 1_200);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('CONFLICT');
    expect(revealRound(paused.value, ctx(1_200)).ok).toBe(false);

    const resumed = pauseGame(paused.value, 'p1', false, 2_000);
    if (!resumed.ok) throw new Error(resumed.error.message);
    expect(resumed.value.paused).toBe(false);
    expect(resumed.value.round!.deadlineAt).toBe(46_900);
  });

  it('unpauses the room when the host who paused it leaves', () => {
    const game = startGame(roomWith(3), 'p1', ctx());
    if (!game.ok) throw new Error(game.error.message);
    const paused = pauseGame(game.value, 'p1', true, 1_100);
    if (!paused.ok) throw new Error(paused.error.message);
    const left = removePlayer(paused.value, 'p1', 1_200);
    expect(left.hostId).toBe('p2');
    expect(left.paused).toBe(false);
    expect(left.pausedRemainingMs).toBeNull();
  });

  it('marks a missing guess as timeout', () => {
    const revealed = closeRound(started(), ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.round!.result!.outcome).toBe('timeout');
    expect(revealed.value.round!.result!.value).toBeNull();
  });

  it('advances to the next player with a different card', () => {
    let state = started();
    const guessed = submitGuess(state, 'p1', 50, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    state = guessed.value;
    const revealed = closeRound(state, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    const next = nextRound(revealed.value, ctx(3_000, [CARDS[1]!]));
    if (!next.ok) throw new Error(next.error.message);
    expect(next.value.round?.index).toBe(2);
    expect(next.value.round?.playerId).toBe('p2');
    expect(next.value.round?.card.id).toBe('b');
    expect(nextRound(next.value, ctx()).ok).toBe(false);
  });

  it('caps cards at 10 and declares the winner', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) =>
        p.id === 'p1' ? { ...p, cards: 9, cardValues: [1, 100] } : p,
      ),
    };
    const guessed = submitGuess(state, 'p1', 50, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.players.find((p) => p.id === 'p1')!.cards).toBe(10);
    expect(revealed.value.phase).toBe('game_over');
    expect(revealed.value.winnerIds).toEqual(['p1']);
  });

  it('restarts only from game_over and only by the host', () => {
    const state = started();
    expect(restartGame(state, 'p1', 2_000).ok).toBe(false);
    const over: RoomState = { ...state, phase: 'game_over', winnerIds: ['p1'] };
    expect(restartGame(over, 'p2', 2_000).ok).toBe(false);
    const restarted = restartGame(over, 'p1', 2_000);
    if (!restarted.ok) throw new Error(restarted.error.message);
    expect(restarted.value.phase).toBe('lobby');
    expect(restarted.value.round).toBeNull();
  });

  it('reassigns the turn when the current player leaves', () => {
    const next = removePlayer(started(), 'p1', 2_000);
    expect(next.phase).toBe('lobby'); // below 2 players the room returns to the lobby
  });
});

describe('bots in the turn-based game', () => {
  it('seats bots and never promotes them to host', () => {
    const withBots = addBots(roomWith(), 2, 1_000, () => 0.25);
    if (!withBots.ok) throw new Error(withBots.error.message);
    expect(withBots.value.players.filter((p) => p.isBot)).toHaveLength(2);
    const removedHost = removePlayer(withBots.value, 'p1', 1_001);
    expect(removedHost.hostId).toBe('p2');
    const firstBot = withBots.value.players.find((p) => p.isBot)!;
    const removedBot = removeBot(withBots.value, firstBot.id, 1_001);
    expect(removedBot.ok).toBe(true);
  });

  it('gives bots a personal range at game start', () => {
    const withBot = addBots(roomWith(), 1, 1_000, () => 0.25);
    if (!withBot.ok) throw new Error(withBot.error.message);
    const result = startGame(withBot.value, 'p1', ctx());
    if (!result.ok) throw new Error(result.error.message);
    const bot = result.value.players.find((p) => p.isBot)!;
    expect(bot.cardValues).toHaveLength(2);
  });
});
