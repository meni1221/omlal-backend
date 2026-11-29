import { describe, expect, it } from 'vitest';
import { addBots, createRoom, removeBot, removePlayer } from '../../src/game/engine';
import { projectState } from '../../src/game/sanitize';
import { BOT_NAMES } from '../../src/game/rules';

const now = 1_000;
const rng = () => 0.25;

function lobby(bots = 0): ReturnType<typeof createRoom> {
  const room = createRoom('ABCDE', { id: 'p1', name: 'דנה', avatar: 'panda' }, now);
  if (bots === 0) return room;
  const result = addBots(room, bots, now, rng);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('bots', () => {
  it('seats the requested number of bots in the lobby', () => {
    const state = lobby(3);
    expect(state.players).toHaveLength(4);
    expect(state.players.filter((p) => p.isBot)).toHaveLength(3);
    expect(state.players.slice(1).every((p) => p.connected)).toBe(true);
    expect(new Set(state.players.map((p) => p.name)).size).toBe(4);
    expect(BOT_NAMES).toContain(state.players[1]!.name as (typeof BOT_NAMES)[number]);
  });

  it('refuses to exceed capacity or add bots after the game starts', () => {
    const tooMany = addBots(lobby(6), 2, now, rng);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error.code).toBe('ROOM_FULL');

    const started = { ...lobby(1), phase: 'guessing' as const };
    const late = addBots(started, 1, now, rng);
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.code).toBe('CONFLICT');
  });

  it('never removes a human through the bot endpoint', () => {
    const state = lobby(1);
    const human = removeBot(state, 'p1', now);
    expect(human.ok).toBe(false);
    if (!human.ok) expect(human.error.code).toBe('FORBIDDEN');

    const botId = state.players[1]!.id;
    const removed = removeBot(state, botId, now);
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.value.players).toHaveLength(1);
  });

  it('never promotes a bot to host when the human host leaves', () => {
    const next = removePlayer(lobby(2), 'p1', now + 1);
    expect(next.hostId).toBe('');
    expect(next.players.every((p) => p.isBot)).toBe(true);
  });

  it('projects the isBot flag to clients', () => {
    const view = projectState(lobby(2), 'p1', now);
    expect(view.players.map((p) => p.isBot)).toEqual([false, true, true]);
  });
});
