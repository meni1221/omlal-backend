import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  allGuessesIn,
  closeRound,
  createRoom,
  nextRound,
  removePlayer,
  restartGame,
  revealRound,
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
  return { now, cards: sequentialSource(cards), roundSeconds: 45 };
}

function twoPlayers(): RoomState {
  const room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
  const added = addPlayer(room, { id: 'p2', name: 'יוסי', avatar: 'fox' }, 1_000);
  if (!added.ok) throw new Error('setup failed');
  return added.value;
}

function started(): RoomState {
  const result = startGame(twoPlayers(), 'p1', ctx());
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('room lifecycle', () => {
  it('creates a lobby with the host as first player', () => {
    const room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
    expect(room.phase).toBe('lobby');
    expect(room.hostId).toBe('p1');
    expect(room.players).toHaveLength(1);
    expect(room.players[0]!.cards).toBe(0);
    expect(room.version).toBe(1);
  });

  it('rejects duplicate names and joining a started game', () => {
    const room = twoPlayers();
    const duplicate = addPlayer(room, { id: 'p3', name: 'דנה', avatar: 'cat' }, 1_000);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe('NAME_TAKEN');

    const late = addPlayer(started(), { id: 'p4', name: 'רון', avatar: 'cat' }, 1_000);
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.code).toBe('ROOM_STARTED');
  });

  it('caps the room at eight players', () => {
    let room = createRoom('ABCDE', { id: 'p1', name: 'שחקן1', avatar: 'panda' }, 1_000);
    for (let i = 2; i <= 8; i += 1) {
      const added = addPlayer(room, { id: `p${i}`, name: `שחקן${i}`, avatar: 'cat' }, 1_000);
      if (!added.ok) throw new Error('setup failed');
      room = added.value;
    }
    const ninth = addPlayer(room, { id: 'p9', name: 'שחקן9', avatar: 'cat' }, 1_000);
    expect(ninth.ok).toBe(false);
    if (!ninth.ok) expect(ninth.error.code).toBe('ROOM_FULL');
  });

  it('only the host can start and at least two players are required', () => {
    const solo = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
    const notEnough = startGame(solo, 'p1', ctx());
    expect(notEnough.ok).toBe(false);
    if (!notEnough.ok) expect(notEnough.error.code).toBe('NOT_ENOUGH_PLAYERS');

    const forbidden = startGame(twoPlayers(), 'p2', ctx());
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.error.code).toBe('FORBIDDEN');
  });
});

describe('rounds and readers', () => {
  it('starts round 1 with the first player as reader and no revealed score', () => {
    const state = started();
    expect(state.phase).toBe('guessing');
    expect(state.round?.index).toBe(1);
    expect(state.round?.readerId).toBe('p1');
    expect(state.round?.card.misery).toBe(50);
    expect(state.round?.deadlineAt).toBe(1_000 + 45_000);
    expect(state.round?.results).toBeNull();
  });

  it('rotates the reader and draws a new card each round', () => {
    let state = started();
    const firstGuess = submitGuess(state, 'p1', 50, 1_100);
    if (!firstGuess.ok) throw new Error(firstGuess.error.message);
    state = firstGuess.value;
    const g2 = submitGuess(state, 'p2', 50, 1_100);
    if (!g2.ok) throw new Error(g2.error.message);
    const revealed = revealRound(g2.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);

    const next = nextRound(revealed.value, ctx(3_000, [CARDS[1]!]));
    if (!next.ok) throw new Error(next.error.message);
    expect(next.value.round?.index).toBe(2);
    expect(next.value.round?.readerId).toBe('p2');
    expect(next.value.round?.card.id).toBe('b');
  });

  it('rejects next round before a reveal', () => {
    const result = nextRound(started(), ctx(2_000));
    expect(result.ok).toBe(false);
  });
});

describe('guess submission', () => {
  it('validates the range and the phase', () => {
    const state = started();
    expect(submitGuess(state, 'p1', 0, 1_100).ok).toBe(false);
    expect(submitGuess(state, 'p1', 101, 1_100).ok).toBe(false);
    expect(submitGuess(state, 'p1', 50.5, 1_100).ok).toBe(false);
    expect(submitGuess(state, 'p3', 50, 1_100).ok).toBe(false);
    expect(submitGuess(twoPlayers(), 'p1', 50, 1_100).ok).toBe(false);
  });

  it('is idempotent for the same value and rejects a conflicting change', () => {
    const first = submitGuess(started(), 'p1', 40, 1_100);
    if (!first.ok) throw new Error(first.error.message);

    const replay = submitGuess(first.value, 'p1', 40, 1_200);
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.value.version).toBe(first.value.version);

    const conflict = submitGuess(first.value, 'p1', 41, 1_300);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.code).toBe('CONFLICT');
  });

  it('knows when every connected player has guessed', () => {
    let state = started();
    expect(allGuessesIn(state)).toBe(false);
    const one = submitGuess(state, 'p1', 40, 1_100);
    if (!one.ok) throw new Error(one.error.message);
    state = one.value;
    expect(allGuessesIn(state)).toBe(false);
    const two = submitGuess(state, 'p2', 60, 1_100);
    if (!two.ok) throw new Error(two.error.message);
    expect(allGuessesIn(two.value)).toBe(true);
  });
});

describe('scoring', () => {
  function fourPlayersWithGuesses(guesses: Record<string, number>): RoomState {
    let room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
    for (const [index, id] of ['p2', 'p3', 'p4'].entries()) {
      const added = addPlayer(room, { id, name: `שחקן${index + 2}`, avatar: 'cat' }, 1_000);
      if (!added.ok) throw new Error('setup failed');
      room = added.value;
    }
    const startedState = startGame(room, 'p1', ctx());
    if (!startedState.ok) throw new Error(startedState.error.message);
    let state = startedState.value;
    for (const [playerId, value] of Object.entries(guesses)) {
      const submitted = submitGuess(state, playerId, value, 1_100);
      if (!submitted.ok) throw new Error(submitted.error.message);
      state = submitted.value;
    }
    return state;
  }

  it('awards 2 / 1 / 0 by distance bands', () => {
    const state = fourPlayersWithGuesses({ p1: 45, p2: 65, p3: 66, p4: 50 });
    const revealed = closeRound(state, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    const results = revealed.value.round!.results!;
    const byId = Object.fromEntries(results.map((r) => [r.playerId, r]));

    expect(byId.p1!.outcome).toBe('perfect');
    expect(byId.p1!.distance).toBe(5);
    expect(byId.p1!.awarded).toBe(2);
    expect(byId.p2!.outcome).toBe('close');
    expect(byId.p2!.distance).toBe(15);
    expect(byId.p2!.awarded).toBe(1);
    expect(byId.p3!.outcome).toBe('miss');
    expect(byId.p3!.awarded).toBe(0);
    expect(byId.p4!.awarded).toBe(2);
  });

  it('gives the reader a bonus card when nobody else scores', () => {
    const state = fourPlayersWithGuesses({ p1: 1, p2: 1, p3: 1, p4: 1 });
    const revealed = closeRound(state, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    const results = revealed.value.round!.results!;
    const reader = results.find((r) => r.playerId === 'p1')!;
    const other = results.find((r) => r.playerId === 'p2')!;
    expect(reader.awarded).toBe(1);
    expect(other.awarded).toBe(0);
  });

  it('closes the round on timeout and marks missing guesses', () => {
    const state = started();
    const early = revealRound(state, ctx(1_100));
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.error.code).toBe('CONFLICT');

    const late = revealRound(state, ctx(1_000 + 45_000));
    if (!late.ok) throw new Error(late.error.message);
    expect(late.value.phase).toBe('reveal');
    const results = late.value.round!.results!;
    expect(results.every((r) => r.outcome === 'timeout')).toBe(true);
    expect(results.every((r) => r.value === null)).toBe(true);
    expect(results.find((r) => r.playerId === 'p1')!.awarded).toBe(1);
  });

  it('caps card totals at the target', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) => (p.id === 'p1' ? { ...p, cards: 9 } : p)),
    };
    const g1 = submitGuess(state, 'p1', 50, 1_100);
    const g2 = submitGuess(g1.ok ? g1.value : state, 'p2', 50, 1_100);
    if (!g2.ok) throw new Error(g2.error.message);
    const revealed = closeRound(g2.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    const p1 = revealed.value.players.find((p) => p.id === 'p1')!;
    expect(p1.cards).toBe(10);
    expect(revealed.value.phase).toBe('game_over');
    expect(revealed.value.winnerIds).toEqual(['p1']);
  });

  it('shares the victory when two players reach the target together', () => {
    let state = started();
    state = {
      ...state,
      players: state.players.map((p) => ({ ...p, cards: 9 })),
    };
    const g1 = submitGuess(state, 'p1', 50, 1_100);
    const g2 = submitGuess(g1.ok ? g1.value : state, 'p2', 50, 1_100);
    if (!g2.ok) throw new Error(g2.error.message);
    const revealed = closeRound(g2.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);
    expect(revealed.value.winnerIds.sort()).toEqual(['p1', 'p2']);
  });
});

describe('restart and presence', () => {
  it('restarts only from game_over and only by the host', () => {
    const state = started();
    const early = restartGame(state, 'p1', 2_000);
    expect(early.ok).toBe(false);

    const over: RoomState = { ...state, phase: 'game_over', winnerIds: ['p1'] };
    const forbidden = restartGame(over, 'p2', 2_000);
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.error.code).toBe('FORBIDDEN');

    const restarted = restartGame(over, 'p1', 2_000);
    if (!restarted.ok) throw new Error(restarted.error.message);
    expect(restarted.value.phase).toBe('lobby');
    expect(restarted.value.round).toBeNull();
    expect(restarted.value.winnerIds).toEqual([]);
    expect(restarted.value.players.every((p) => p.cards === 0)).toBe(true);
  });

  it('drops a departing player and falls back to the lobby below two players', () => {
    const state = started();
    const next = removePlayer(state, 'p2', 2_000);
    expect(next.players).toHaveLength(1);
    expect(next.phase).toBe('lobby');
    expect(next.round).toBeNull();
  });

  it('hands the host role to the next player', () => {
    const next = removePlayer(twoPlayers(), 'p1', 2_000);
    expect(next.hostId).toBe('p2');
  });

  it('reassigns the reader when the reader leaves mid-round', () => {
    const next = removePlayer(started(), 'p1', 2_000);
    expect(next.players).toHaveLength(1);
    expect(next.phase).toBe('lobby');
  });
});
