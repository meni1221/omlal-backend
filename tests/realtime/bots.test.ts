import { describe, expect, it } from 'vitest';
import { CardRepository } from '../../src/cards/repository';
import { GameService } from '../../src/services/gameService';
import { testDeck } from '../helpers';

function service(): GameService {
  const cards = new CardRepository(testDeck);
  return new GameService({
    now: () => Date.now(),
    cards: cards.source(() => 0.5),
    authSecret: 'test-secret-0123456789abcdef0123456789',
    tokenTtlHours: 1,
    reconnectGraceMs: 100,
    roomTtlMs: 600_000,
    roundSeconds: 45,
    rng: () => 0.5,
    botThinkMs: 0,
    botThinkJitterMs: 0,
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('bot turns', () => {
  it('guesses only on its own turn and within its two starting cards', async () => {
    const runtime = service();
    const host = runtime.createRoom({ name: 'דנה', bots: 1 });
    if (!host.ok) throw new Error(host.error.message);
    const code = host.value.roomCode;

    const started = runtime.start(code, host.value.playerId);
    if (!started.ok) throw new Error(started.error.message);
    const bot = started.value.players.find((p) => p.isBot)!;
    expect(bot.rangeLow).toBeGreaterThanOrEqual(1);
    expect(bot.rangeHigh).toBeLessThanOrEqual(100);

    // Turn 1 belongs to the human: no bot guess yet.
    await wait(30);
    const before = runtime.getRoom(code);
    if (!before.ok) throw new Error(before.error.message);
    expect(before.value.round?.guess).toBeNull();

    const hostGuess = runtime.guess(code, host.value.playerId, bot.rangeLow + 1);
    if (!hostGuess.ok) throw new Error(hostGuess.error.message);
    expect(hostGuess.value.phase).toBe('reveal');
    expect(hostGuess.value.round?.result).toBeTruthy();

    const next = runtime.nextRound(code, host.value.playerId);
    if (!next.ok) throw new Error(next.error.message);
    expect(next.value.round?.playerId).toBe(bot.id);

    await wait(50);
    const after = runtime.getRoom(code);
    if (!after.ok) throw new Error(after.error.message);
    expect(after.value.round?.guess).toBeTruthy();
    const value = after.value.round!.guess!.value;
    expect(value).toBeGreaterThanOrEqual(bot.rangeLow);
    expect(value).toBeLessThanOrEqual(bot.rangeHigh);
    expect(after.value.phase).toBe('reveal');
    expect(after.value.round?.result?.playerId).toBe(bot.id);
    runtime.dispose();
  });

  it('enforces host authorization on bot management', () => {
    const runtime = service();
    const host = runtime.createRoom({ name: 'דנה' });
    if (!host.ok) throw new Error(host.error.message);
    const guest = runtime.joinRoom(host.value.roomCode, { name: 'יוסי' });
    if (!guest.ok) throw new Error(guest.error.message);

    expect(runtime.addBots(host.value.roomCode, guest.value.playerId, 1).ok).toBe(false);
    const added = runtime.addBots(host.value.roomCode, host.value.playerId, 1);
    expect(added.ok).toBe(true);
    runtime.dispose();
  });
});
