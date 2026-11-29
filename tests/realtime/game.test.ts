import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuntime, type Runtime } from '../../src/runtime';
import type { GameStateView } from '../../src/game/types';
import { testConfig, testDeck } from '../helpers';

interface Ack {
  ok: boolean;
  state?: GameStateView;
  error?: { code: string; message: string };
  submittedCount?: number;
}

let runtime: Runtime;
let url: string;
const openSockets: Socket[] = [];

beforeAll(async () => {
  runtime = createRuntime({ config: testConfig(), deck: testDeck });
  await new Promise<void>((resolve) => {
    runtime.httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = runtime.httpServer.address() as AddressInfo;
  url = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  for (const socket of openSockets) socket.disconnect();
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
    openSockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (error) => reject(error));
  });
}

function emitAck<T extends Ack>(
  socket: Socket,
  event: string,
  payload: Record<string, unknown>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timeout`)), 5000);
    socket.emit(event, payload, (response: T) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function once<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} event timeout`)), 5000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('realtime two-player game', () => {
  it('plays a full round without leaking the hidden score', async () => {
    const hostSession = runtime.service.createRoom({ name: 'דנה', avatar: 'panda' });
    if (!hostSession.ok) throw new Error(hostSession.error.message);
    const code = hostSession.value.roomCode;

    const guestSession = runtime.service.joinRoom(code, { name: 'יוסי', avatar: 'fox' });
    if (!guestSession.ok) throw new Error(guestSession.error.message);

    const host = await connect(hostSession.value.token);
    const guest = await connect(guestSession.value.token);

    const hostStates: GameStateView[] = [];
    const guestStates: GameStateView[] = [];
    host.on('state:update', (state: GameStateView) => hostStates.push(state));
    guest.on('state:update', (state: GameStateView) => guestStates.push(state));

    const subscribed = await emitAck<Ack>(guest, 'room:subscribe', {
      roomCode: code,
      token: guestSession.value.token,
    });
    expect(subscribed.ok).toBe(true);

    const started = await emitAck<Ack>(host, 'game:start', { roomCode: code });
    expect(started.ok).toBe(true);
    expect(started.state?.phase).toBe('guessing');

    const guestView = await emitAck<Ack>(guest, 'room:state', { roomCode: code });
    expect(guestView.state?.round?.card).toBeTruthy();
    expect(guestView.state?.round?.revealedCard).toBeNull();
    expect(guestView.state?.round?.results).toBeNull();
    expect(JSON.stringify(guestView.state)).not.toContain('misery');

    const first = await emitAck<Ack>(host, 'guess:submit', { roomCode: code, value: 40 });
    expect(first.ok).toBe(true);
    expect(first.submittedCount).toBe(1);

    const conflict = await emitAck<Ack>(host, 'guess:submit', { roomCode: code, value: 41 });
    expect(conflict.ok).toBe(false);
    expect(conflict.error?.code).toBe('CONFLICT');

    const revealPromise = once<{ roundIndex: number; card: { misery: number } }>(
      guest,
      'round:revealed',
    );
    const second = await emitAck<Ack>(guest, 'guess:submit', { roomCode: code, value: 50 });
    expect(second.ok).toBe(true);

    const reveal = await revealPromise;
    expect(reveal.roundIndex).toBe(1);
    expect(reveal.card.misery).toBeGreaterThanOrEqual(1);

    const revealedState = await emitAck<Ack>(host, 'room:state', { roomCode: code });
    expect(revealedState.state?.phase).toBe('reveal');
    expect(revealedState.state?.round?.results).toHaveLength(2);
    expect(revealedState.state?.round?.revealedCard?.misery).toBe(reveal.card.misery);

    // No pre-reveal state update may contain the hidden score.
    for (const state of [...hostStates, ...guestStates]) {
      if (state.phase === 'guessing') {
        expect(JSON.stringify(state)).not.toContain('misery');
      }
    }

    const next = await emitAck<Ack>(guest, 'round:next', { roomCode: code });
    expect(next.ok).toBe(true);
    expect(next.state?.phase).toBe('guessing');
    expect(next.state?.round?.index).toBe(2);
  });

  it('reconnects the same player and keeps their seat', async () => {
    const hostSession = runtime.service.createRoom({ name: 'רון' });
    if (!hostSession.ok) throw new Error(hostSession.error.message);
    const code = hostSession.value.roomCode;
    const guestSession = runtime.service.joinRoom(code, { name: 'מאיה' });
    if (!guestSession.ok) throw new Error(guestSession.error.message);

    const guest = await connect(guestSession.value.token);
    const subscribed = await emitAck<Ack>(guest, 'room:subscribe', {
      roomCode: code,
      token: guestSession.value.token,
    });
    expect(subscribed.ok).toBe(true);
    expect(subscribed.state?.players).toHaveLength(2);

    guest.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const resumed = await connect(guestSession.value.token);
    const resumedAck = await emitAck<Ack>(resumed, 'room:subscribe', {
      roomCode: code,
      token: guestSession.value.token,
    });
    expect(resumedAck.ok).toBe(true);
    expect(resumedAck.state?.players).toHaveLength(2);
    expect(resumedAck.state?.players.find((p) => p.id === guestSession.value.playerId)?.connected).toBe(
      true,
    );
  });

  it('rejects unauthenticated and foreign-room subscriptions', async () => {
    const hostSession = runtime.service.createRoom({ name: 'דנה' });
    if (!hostSession.ok) throw new Error(hostSession.error.message);
    const other = runtime.service.createRoom({ name: 'אחר' });
    if (!other.ok) throw new Error(other.error.message);

    const socket = await connect(hostSession.value.token);
    const foreign = await emitAck<Ack>(socket, 'room:subscribe', {
      roomCode: other.value.roomCode,
      token: hostSession.value.token,
    });
    expect(foreign.ok).toBe(false);
    expect(foreign.error?.code).toBe('UNAUTHORIZED');

    const anonymous = ioClient(url, { transports: ['websocket'], forceNew: true });
    openSockets.push(anonymous);
    await new Promise<void>((resolve) => anonymous.once('connect', resolve));
    const denied = await emitAck<Ack>(anonymous, 'room:subscribe', {
      roomCode: hostSession.value.roomCode,
    });
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('UNAUTHORIZED');
  });
});
