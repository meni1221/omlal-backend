import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuntime, type Runtime } from '../../src/runtime';
import type { GameStateView } from '../../src/game/types';
import { testConfig, testDeck } from '../helpers';

interface Ack {
  ok: boolean;
  error?: { code: string; message: string };
  state?: GameStateView;
  submittedCount?: number;
}

let runtime: Runtime;
let url: string;
const open: Socket[] = [];

beforeAll(async () => {
  runtime = createRuntime({ config: testConfig(), deck: testDeck });
  await new Promise<void>((resolve) => runtime.httpServer.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(runtime.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const socket of open) socket.disconnect();
  await runtime.close();
});

function connect(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    open.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function emitAck<T extends Ack>(socket: Socket, event: string, payload: Record<string, unknown>) {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false } as T), 5_000);
    socket.emit(event, payload, (response: T) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function once<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} timeout`)), 5_000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('turn-based realtime game', () => {
  it('reveals the meter immediately after each player guess', async () => {
    const hostSession = runtime.service.createRoom({ name: 'דנה' });
    if (!hostSession.ok) throw new Error(hostSession.error.message);
    const guestSession = runtime.service.joinRoom(hostSession.value.roomCode, { name: 'יוסי' });
    if (!guestSession.ok) throw new Error(guestSession.error.message);
    const code = hostSession.value.roomCode;

    const host = await connect(hostSession.value.token);
    const guest = await connect(guestSession.value.token);
    const states: GameStateView[] = [];
    guest.on('state:update', (state: GameStateView) => states.push(state));

    const started = await emitAck(host, 'game:start', { roomCode: code });
    expect(started.state?.round?.playerId).toBe(hostSession.value.playerId);

    const guestTurn = await emitAck(guest, 'guess:submit', { roomCode: code, value: 50 });
    expect(guestTurn.ok).toBe(false);
    expect(guestTurn.error?.code).toBe('FORBIDDEN');

    const reveal = once<{ card: { misery: number }; results: unknown[] }>(guest, 'round:revealed');
    const hostGuessValue = started.state!.players.find(
      (p) => p.id === hostSession.value.playerId,
    )!.cardValues[0] ?? 50;
    const firstGuess = await emitAck(host, 'guess:submit', {
      roomCode: code,
      value: hostGuessValue,
    });
    expect(firstGuess.ok).toBe(true);
    const firstReveal = await reveal;
    expect(firstReveal.results).toHaveLength(1);
    expect(firstGuess.state?.phase).toBe('reveal');
    expect(firstGuess.state?.round?.revealedCard?.misery).toBeTypeOf('number');

    const next = await emitAck(guest, 'round:next', { roomCode: code });
    expect(next.state?.round?.playerId).toBe(guestSession.value.playerId);

    const secondReveal = once<{ card: { misery: number } }>(host, 'round:revealed');
    const secondGuess = await emitAck(guest, 'guess:submit', {
      roomCode: code,
      value:
        next.state?.players.find((p) => p.id === guestSession.value.playerId)?.cardValues[0] ??
        1,
    }).catch(() => ({ ok: false } as Ack));
    expect(secondGuess.ok).toBe(true);
    expect(await secondReveal).toBeTruthy();

    for (const state of states) {
      if (state.phase === 'guessing') expect(JSON.stringify(state)).not.toContain('misery');
    }
  });

  it('reconnects the same seat with a valid token', async () => {
    const session = runtime.service.createRoom({ name: 'רון' });
    if (!session.ok) throw new Error(session.error.message);
    const guest = runtime.service.joinRoom(session.value.roomCode, { name: 'מאיה' });
    if (!guest.ok) throw new Error(guest.error.message);

    const socket = await connect(guest.value.token);
    const subscribed = await emitAck(socket, 'room:subscribe', {
      roomCode: session.value.roomCode,
      token: guest.value.token,
    });
    expect(subscribed.ok).toBe(true);
    socket.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 40));

    const resumed = await connect(guest.value.token);
    const ack = await emitAck(resumed, 'room:subscribe', {
      roomCode: session.value.roomCode,
      token: guest.value.token,
    });
    expect(ack.state?.players).toHaveLength(2);
    expect(ack.state?.players.find((p) => p.id === guest.value.playerId)?.connected).toBe(true);
  });
});
