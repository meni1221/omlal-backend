import { describe, expect, it } from 'vitest';
import { addPlayer, createRoom, revealRound, startGame, submitGuess } from '../../src/game/engine';
import { projectState } from '../../src/game/sanitize';
import type { Card, EngineContext, RoomState } from '../../src/game/types';
import { sequentialSource } from '../helpers';

const CARDS: Card[] = [
  { id: 'a', text: 'תרחיש סודי עם ניקוד נסתר', category: 'עבודה', misery: 73 },
  { id: 'b', text: 'תרחיש נוסף עם ניקוד נסתר', category: 'בית', misery: 12 },
];

function ctx(now = 1_000): EngineContext {
  return { now, cards: sequentialSource(CARDS), roundSeconds: 45 };
}

function guessingState(): RoomState {
  const room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
  const added = addPlayer(room, { id: 'p2', name: 'יוסי', avatar: 'fox' }, 1_000);
  if (!added.ok) throw new Error('setup failed');
  const started = startGame(added.value, 'p1', ctx());
  if (!started.ok) throw new Error(started.error.message);
  return started.value;
}

describe('sanitization boundary', () => {
  it('never exposes misery or other guesses while guessing', () => {
    let state = guessingState();
    const guessed = submitGuess(state, 'p1', 60, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    state = guessed.value;

    const viewer = projectState(state, 'p2', 1_200);
    const serialized = JSON.stringify(viewer);

    expect(serialized).not.toContain('misery');
    expect(viewer.round?.revealedCard).toBeNull();
    expect(viewer.round?.results).toBeNull();
    expect(viewer.round?.card).toEqual({ id: 'a', text: CARDS[0]!.text, category: 'עבודה' });
    expect(viewer.round?.myGuess).toBeNull();
    expect(viewer.round?.submittedCount).toBe(1);
    expect(viewer.players.find((p) => p.id === 'p1')?.hasGuessed).toBe(true);
    expect(viewer.players.find((p) => p.id === 'p2')?.hasGuessed).toBe(false);
    expect(viewer.players.find((p) => p.id === 'p1')?.isReader).toBe(true);
  });

  it('shows a player their own guess only', () => {
    const guessed = submitGuess(guessingState(), 'p1', 60, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);

    const p1View = projectState(guessed.value, 'p1', 1_200);
    const p2View = projectState(guessed.value, 'p2', 1_200);
    expect(p1View.round?.myGuess).toBe(60);
    expect(p2View.round?.myGuess).toBeNull();
    expect(JSON.stringify(p2View)).not.toContain('"value":60');
  });

  it('exposes the score and results only after the reveal', () => {
    let state = guessingState();
    for (const playerId of ['p1', 'p2']) {
      const submitted = submitGuess(state, playerId, 70, 1_100);
      if (!submitted.ok) throw new Error(submitted.error.message);
      state = submitted.value;
    }
    const revealed = revealRound(state, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);

    const view = projectState(revealed.value, 'p2', 2_100);
    expect(view.phase).toBe('reveal');
    expect(view.round?.revealedCard?.misery).toBe(73);
    expect(view.round?.results).toHaveLength(2);
    expect(view.round?.results?.find((r) => r.playerId === 'p1')?.distance).toBe(3);
    expect(view.round?.deadlineAt).toBeNull();
  });

  it('gives anonymous readers no per-player data', () => {
    const view = projectState(guessingState(), null, 1_200);
    expect(view.round?.myGuess).toBeNull();
    expect(view.round?.results).toBeNull();
    expect(view.round?.totalGuessers).toBe(2);
  });
});
