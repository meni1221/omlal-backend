import { describe, expect, it } from 'vitest';
import { CardRepository } from '../../src/cards/repository';
import type { Card } from '../../src/game/types';
import { GameService } from '../../src/services/gameService';
import { testDeck } from '../helpers';

function service(deck: Card[] = testDeck): GameService {
  const cards = new CardRepository(deck);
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

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('bot gameplay', () => {
  it('auto-guesses and lets a human finish the round', async () => {
    const runtime = service();
    const host = runtime.createRoom({ name: 'דנה', bots: 1 });
    if (!host.ok) throw new Error(host.error.message);
    const guest = runtime.joinRoom(host.value.roomCode, { name: 'יוסי' });
    if (!guest.ok) throw new Error(guest.error.message);

    const code = host.value.roomCode;
    const started = runtime.start(code, host.value.playerId);
    if (!started.ok) throw new Error(started.error.message);
    expect(started.value.players.filter((p) => p.isBot)).toHaveLength(1);

    await wait(30);
    const afterBot = runtime.getRoom(code);
    if (!afterBot.ok) throw new Error(afterBot.error.message);
    const botId = afterBot.value.players.find((p) => p.isBot)!.id;
    expect(afterBot.value.round?.guesses[botId]).toBeTruthy();
    expect(afterBot.value.phase).toBe('guessing');

    const guestGuess = runtime.guess(code, guest.value.playerId, 50);
    if (!guestGuess.ok) throw new Error(guestGuess.error.message);
    const guessed = runtime.guess(code, host.value.playerId, 50);
    if (!guessed.ok) throw new Error(guessed.error.message);
    expect(guessed.value.phase).toBe('reveal');
    expect(guessed.value.round?.results).toHaveLength(3);
    expect(guessed.value.round?.results?.find((r) => r.playerId === botId)?.value).toBeTypeOf(
      'number',
    );
    runtime.dispose();
  });

  it('enforces host authorization on bot management', () => {
    const runtime = service();
    const host = runtime.createRoom({ name: 'דנה' });
    if (!host.ok) throw new Error(host.error.message);
    const guest = runtime.joinRoom(host.value.roomCode, { name: 'יוסי' });
    if (!guest.ok) throw new Error(guest.error.message);

    const denied = runtime.addBots(host.value.roomCode, guest.value.playerId, 1);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('FORBIDDEN');

    const allowed = runtime.addBots(host.value.roomCode, host.value.playerId, 2);
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.value.players.filter((p) => p.isBot)).toHaveLength(2);
      const botId = allowed.value.players.find((p) => p.isBot)!.id;
      const removed = runtime.removeBot(host.value.roomCode, host.value.playerId, botId);
      expect(removed.ok).toBe(true);
    }
    expect(runtime.createRoom({ name: 'רון', bots: 8 }).ok).toBe(false);
    runtime.dispose();
  });
});
