/**
 * Live smoke test against the running API (default http://localhost:4000).
 * Usage: npx tsx scripts/smoke.ts
 */
import { io } from 'socket.io-client';

const BASE = process.env.SMOKE_URL ?? 'http://localhost:4000';

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = (await response.json()) as T;
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${JSON.stringify(body)}`);
  return body;
}

interface Session {
  roomCode: string;
  playerId: string;
  token: string;
  state: {
    phase: string;
    round?: { playerId: string };
    players: Array<{ id: string; rangeLow: number; rangeHigh: number }>;
  };
}

interface Ack {
  ok: boolean;
  error?: { code: string; message: string };
  state?: {
    phase: string;
    round?: { index: number; playerId: string };
    players: Array<{ id: string; rangeLow: number; rangeHigh: number }>;
  };
}

function connect(token: string) {
  return new Promise<ReturnType<typeof io>>((resolve, reject) => {
    const socket = io(BASE, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function ack(socket: ReturnType<typeof io>, event: string, payload: Record<string, unknown>) {
  return new Promise<Ack>((resolve) => {
    socket.emit(event, payload, (response: Ack) => resolve(response));
  });
}

async function main(): Promise<void> {
  const host = await json<Session>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ name: 'דנה', avatar: 'panda', bots: 1 }),
  });
  const guest = await json<Session>(`/api/rooms/${host.roomCode}/join`, {
    method: 'POST',
    body: JSON.stringify({ name: 'יוסי', avatar: 'fox' }),
  });
  console.log(`room ${host.roomCode}: host=${host.playerId} guest=${guest.playerId}`);

  const a = await connect(host.token);
  const b = await connect(guest.token);
  try {
    const start = await ack(a, 'game:start', { roomCode: host.roomCode });
    console.log(`start: ${start.ok} phase=${start.state?.phase}`);
    if (!start.ok) throw new Error(JSON.stringify(start.error));

    const turnPlayer = start.state?.players.find((p) => p.id === start.state?.round?.playerId);
    const wrongTurn = await ack(b, 'guess:submit', { roomCode: host.roomCode, value: 50 });
    console.log(`non-turn guess rejected: ${!wrongTurn.ok}`);

    const reveal = new Promise<{ card: { misery: number }; results: unknown[] }>((resolve) => {
      b.once('round:revealed', resolve);
    });
    const guess = await ack(a, 'guess:submit', {
      roomCode: host.roomCode,
      value: turnPlayer?.rangeLow ?? 1,
    });
    const payload = await reveal;

    console.log(`turn guess: ${guess.ok} value=${turnPlayer?.rangeLow}`);
    console.log(
      `revealed: meter=${payload.card.misery} results=${payload.results.length}`,
    );
    console.log('SMOKE OK');
  } finally {
    a.disconnect();
    b.disconnect();
  }
}

main().catch((error) => {
  console.error('SMOKE FAILED', error);
  process.exit(1);
});
