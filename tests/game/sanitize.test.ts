import { describe, expect, it } from 'vitest';
import { addPlayer, closeRound, createRoom, startGame, submitGuess } from '../../src/game/engine';
import { projectState } from '../../src/game/sanitize';
import type { Card, EngineContext, RoomState } from '../../src/game/types';
import { sequentialSource } from '../helpers';

const CARDS: Card[] = [
  { id: 'a', text: 'תרחיש סודי עם ניקוד נסתר', category: 'עבודה', misery: 73 },
  { id: 'b', text: 'תרחיש נוסף עם ניקוד נסתר', category: 'בית', misery: 12 },
];

function ctx(now = 1_000): EngineContext {
  return { now, cards: sequentialSource(CARDS), roundSeconds: 45, rng: () => 0.5 };
}

function guessing(): RoomState {
  const room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, 1_000);
  const added = addPlayer(room, { id: 'p2', name: 'יוסי', avatar: 'fox' }, 1_000);
  if (!added.ok) throw new Error(added.error.message);
  const started = startGame(added.value, 'p1', ctx());
  if (!started.ok) throw new Error(started.error.message);
  return started.value;
}

describe('sanitization boundary', () => {
  it('hides misery and the single guess until the reveal', () => {
    let state = guessing();
    const guessed = submitGuess(state, 'p1', 45, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    state = guessed.value;

    const viewer = projectState(state, 'p2', 1_200);
    expect(JSON.stringify(viewer)).not.toContain('misery');
    expect(viewer.round?.revealedCard).toBeNull();
    expect(viewer.round?.results).toBeNull();
    expect(viewer.round?.myGuess).toBeNull();
    expect(viewer.round?.playerId).toBe('p1');
    expect(viewer.round?.card).toEqual({ id: 'a', text: CARDS[0]!.text, category: 'עבודה' });
    expect(viewer.players.find((p) => p.id === 'p1')?.hasGuessed).toBe(true);
    expect(viewer.players.find((p) => p.id === 'p1')?.isReader).toBe(true);
  });

  it('shows the guess only to the player whose turn it is', () => {
    const guessed = submitGuess(guessing(), 'p1', 45, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    expect(projectState(guessed.value, 'p1', 1_200).round?.myGuess).toBe(45);
    expect(projectState(guessed.value, 'p2', 1_200).round?.myGuess).toBeNull();
  });

  it('reveals the score and result only after the turn closes', () => {
    const guessed = submitGuess(guessing(), 'p1', 45, 1_100);
    if (!guessed.ok) throw new Error(guessed.error.message);
    const revealed = closeRound(guessed.value, ctx(2_000));
    if (!revealed.ok) throw new Error(revealed.error.message);

    const view = projectState(revealed.value, 'p2', 2_100);
    expect(view.phase).toBe('reveal');
    expect(view.round?.revealedCard?.misery).toBe(73);
    expect(view.round?.results).toHaveLength(1);
    expect(view.round?.results?.[0]?.distance).toBe(28);
    expect(view.round?.deadlineAt).toBeNull();
  });

  it('publishes both range cards to every player', () => {
    const view = projectState(guessing(), null, 1_200);
    expect(view.players).toHaveLength(2);
    for (const player of view.players) {
      expect(player.cardValues).toHaveLength(2);
      expect(player.cardValues.every((value) => value >= 1 && value <= 100)).toBe(true);
    }
    expect(view.round?.myGuess).toBeNull();
  });
});
