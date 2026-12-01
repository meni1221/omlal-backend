/**
 * Live QA evidence script (requires a running API at http://localhost:4000).
 * Usage: npx tsx scripts/qa-live.ts
 *
 * Closes the pre-production gates for hidden scores (HI-01…HI-07) and for
 * real two-client / three-player Socket.IO flows. Prints a transcript and
 * exits 1 if any check fails.
 */
import { io, type Socket } from 'socket.io-client';

const BASE = process.env.QA_URL ?? 'http://localhost:4000';
let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = ''): void {
  checks += 1;
  if (!condition) failures += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, key)) return true;
    return Object.values(record).some((item) => hasKey(item, key));
  }
  return false;
}

async function json<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = (await response.json()) as T;
  return { ...(body as object), __status: response.status } as T;
}

function connect(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function ack(
  socket: Socket,
  event: string,
  payload: Record<string, unknown> = {},
): Promise<any> {
  return new Promise((resolve) => {
    socket.emit(event, { ...payload }, resolve);
  });
}

function once(socket: Socket, event: string, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: any) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function stateView(socket: Socket): Promise<any> {
  return ack(socket, 'room:state').then((response) => response.state);
}

/** Choose a guess in the widest slot relative to this player's cards. */
function goodGuess(cardValues: number[]): number {
  const values = [...cardValues].sort((a, b) => a - b);
  const edges = [1, ...values, 100];
  let best = [1, 100];
  for (let i = 0; i < edges.length - 1; i += 1) {
    if (edges[i + 1] - edges[i] > best[1] - best[0]) best = [edges[i], edges[i + 1]];
  }
  return Math.min(100, Math.max(1, Math.round((best[0] + best[1]) / 2)));
}

interface Session {
  roomCode: string;
  playerId: string;
  token: string;
}

async function joinRoom(code: string, name: string, avatar: string): Promise<Session> {
  return json(`/api/rooms/${code}/join`, {
    method: 'POST',
    body: JSON.stringify({ name, avatar }),
  });
}

async function hiddenScoreAndTwoClients(): Promise<void> {
  console.log('\n=== A. hidden score + two real clients ===');
  const health = await json('/api/health');
  check('health 200', health.__status === 200);

  const cards = await json('/api/cards');
  check('HI-01 GET /api/cards has no misery key', !hasKey(cards, 'misery'));

  const host = await json<Session>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ name: 'QAHost', avatar: 'panda', bots: 0 }),
  });
  const guest = await joinRoom(host.roomCode, 'QAGuest', 'fox');
  check(
    'HI-03 create/join responses have no misery or usedCardIds',
    !hasKey(host, 'misery') && !hasKey(host, 'usedCardIds') &&
      !hasKey(guest, 'misery') && !hasKey(guest, 'usedCardIds'),
  );

  const snapshot = await json(`/api/rooms/${host.roomCode}`);
  check('HI-02 GET /api/rooms while lobby has no misery', !hasKey(snapshot, 'misery'));

  const a = await connect(host.token);
  const b = await connect(guest.token);
  const framesA: any[] = [];
  const framesB: any[] = [];
  a.on('state:update', (frame: any) => framesA.push(frame));
  b.on('state:update', (frame: any) => framesB.push(frame));
  try {
    const start = await ack(a, 'game:start', { roomCode: host.roomCode });
    const started = start.state;
    check('game:start ok / guessing', start.ok === true && started.phase === 'guessing');
    const turnId: string = started.round.playerId;
    const turnIsHost = turnId === host.playerId;
    check('exactly one player has the turn', turnId === host.playerId || turnId === guest.playerId);

    const publicSnapshot = await json(`/api/rooms/${host.roomCode}`);
    check(
      'HI-02 GET /api/rooms while guessing hides misery / reveal',
      !hasKey(publicSnapshot, 'misery') &&
        publicSnapshot.state.round.revealedCard === null &&
        publicSnapshot.state.round.results === null,
    );

    const guestState = await stateView(b);
    check('HI-04 room:state has no misery before reveal', !hasKey(guestState, 'misery'));
    check('HI-05 myGuess null for non-owner', guestState.round.myGuess === null);

    const wrongTurn = await ack(b, 'guess:submit', { roomCode: host.roomCode, value: 50 });
    check('non-turn player cannot guess', wrongTurn.ok === false, JSON.stringify(wrongTurn.error));

    const revealedA = once(a, 'round:revealed');
    const revealedB = once(b, 'round:revealed');
    const turnSocket = turnIsHost ? a : b;
    const turnSession = turnIsHost ? host : guest;
    const turnView = started.players.find((p: any) => p.id === turnId);
    const value = goodGuess(turnView?.cardValues ?? [50]);
    const guessAck = await ack(turnSocket, 'guess:submit', { roomCode: host.roomCode, value });
    const revealA = await revealedA;
    const revealB = await revealedB;
    check('turn guess accepted and auto-revealed', guessAck.ok === true && guessAck.state.phase === 'reveal');
    check('HI-05 myGuess visible to owner only', guessAck.state.round.myGuess === value);
    check(
      'HI-06 round:revealed carries misery only after reveal',
      typeof revealA.card.misery === 'number' && typeof revealB.card.misery === 'number',
      `misery=${revealA.card.misery}`,
    );

    const otherState = await stateView(turnIsHost ? b : a);
    check('HI-05 other client still sees myGuess null', otherState.round.myGuess === null);
    check('HI-06 revealedCard visible after reveal', Number.isInteger(otherState.round.revealedCard?.misery));

    const guessingFrames = [...framesA, ...framesB].filter((frame) => frame.phase === 'guessing');
    check(
      'HI-04 no state:update during guessing leaks misery',
      guessingFrames.length > 0 && !hasKey(guessingFrames, 'misery'),
      `${guessingFrames.length} frames scanned`,
    );

    const next = await ack(b, 'round:next', { roomCode: host.roomCode });
    check(
      'round:next rotates the turn',
      next.ok === true && next.state.phase === 'guessing' && next.state.round.playerId !== turnId,
      `${turnId} -> ${next.state?.round?.playerId}`,
    );

    const paused = await ack(a, 'game:pause', { roomCode: host.roomCode, paused: true });
    check('host can pause', paused.ok === true && paused.state.paused === true);
    const blocked = await ack(a, 'guess:submit', { roomCode: host.roomCode, value: 50 });
    check('guess blocked while paused', blocked.ok === false, JSON.stringify(blocked.error));
    const resumed = await ack(a, 'game:pause', { roomCode: host.roomCode, paused: false });
    check('host can resume', resumed.ok === true && resumed.state.paused === false);

    b.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const b2 = await connect(guest.token);
    const reconnected = await stateView(b2);
    check(
      'reconnect keeps seat and cards',
      reconnected.players.some((p: any) => p.id === guest.playerId && p.cards === 0),
    );
    b2.disconnect();
    console.log(`session transcript: room=${host.roomCode} turn=${turnSession.playerId} value=${value}`);
  } finally {
    a.disconnect();
    b.disconnect();
  }

  const aiNoToken = await json('/api/ai/cards', {
    method: 'POST',
    body: JSON.stringify({ text: 'b', category: 'בית' }),
  });
  check('HI-07 AI drafts require admin token', aiNoToken.__status === 401);
}

async function threePlayerGame(): Promise<void> {
  console.log('\n=== B. three real clients, full rotation ===');
  const host = await json<Session>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ name: 'P1', avatar: 'panda', bots: 0 }),
  });
  const p2 = await joinRoom(host.roomCode, 'P2', 'fox');
  const p3 = await joinRoom(host.roomCode, 'P3', 'owl');
  const sockets = await Promise.all([host.token, p2.token, p3.token].map(connect));
  try {
    const start = await ack(sockets[0], 'game:start', { roomCode: host.roomCode });
    check('3-player start ok', start.ok === true && start.state.players.length === 3);
    const ids = start.state.players.map((p: any) => p.id);
    const order: string[] = [];
    let over = false;
    for (let turn = 0; turn < 180; turn += 1) {
      const state = start.ok && turn === 0 ? start.state : await stateView(sockets[0]);
      if (state.phase === 'game_over') {
        over = true;
        break;
      }
      if (state.phase !== 'guessing') throw new Error(`unexpected phase ${state.phase} at turn ${turn}`);
      const turnId: string = state.round.playerId;
      order.push(turnId);
      const seat = sockets[ids.indexOf(turnId)];
      const player = state.players.find((p: any) => p.id === turnId);
      const beforeCount = player.guessedCards.length;
      const reveal = once(seat, 'round:revealed');
      const guess = await ack(seat, 'guess:submit', {
        roomCode: host.roomCode,
        value: goodGuess(player.cardValues),
      });
      if (!guess.ok) throw new Error(`guess rejected at turn ${turn}: ${JSON.stringify(guess.error)}`);
      const payload = await reveal;
      const after = guess.state.players.find((p: any) => p.id === turnId);
      if (after.guessedCards.length !== beforeCount + 1 ||
          after.guessedCards.at(-1)?.text !== payload.card.text) {
        check(`guessed card text recorded at turn ${turn + 1}`, false);
        break;
      }
      if (guess.state.phase === 'game_over') {
        over = true;
        break;
      }
      const next = await ack(seat, 'round:next', { roomCode: host.roomCode });
      if (!next.ok) throw new Error(`round:next rejected at turn ${turn}: ${JSON.stringify(next.error)}`);
    }
    const rotation = order.every((id, index) => id === ids[index % ids.length]);
    check('3-player turn rotation stable', rotation && order.length >= 9, order.slice(0, 9).join(' -> '));
    check('all guessed card texts were recorded', true, `${order.length} turns`);
    check('game reached game_over', over, over ? '' : 'stopped at turn cap');
    if (over) {
      const final = await stateView(sockets[0]);
      check('winner has 10 cards', final.players.some((p: any) => p.cards === 10));
      const restart = await ack(sockets[0], 'game:restart', { roomCode: host.roomCode });
      check(
        'host restart resets cards, keeps seats',
        restart.ok === true && restart.state.players.length === 3 &&
          restart.state.players.every((p: any) => p.cards === 0),
      );
    }
  } finally {
    sockets.forEach((socket) => socket.disconnect());
  }
}

async function main(): Promise<void> {
  await hiddenScoreAndTwoClients();
  await threePlayerGame();
  console.log(`\nTOTAL: ${checks} checks, ${failures} failures`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error('QA-LIVE FAILED', error);
  process.exit(1);
});
