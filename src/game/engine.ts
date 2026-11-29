import { BOT_NAMES, RULES, scoreGuess } from './rules';
import type {
  EngineContext,
  GameError,
  GuessResult,
  Player,
  Result,
  RoomState,
  Round,
} from './types';
import { fail, ok } from './types';

export interface NewPlayer {
  id: string;
  name: string;
  avatar: string;
}

function makePlayer(input: NewPlayer, now: number, isBot = false): Player {
  return {
    id: input.id,
    name: input.name,
    avatar: input.avatar,
    cards: 0,
    connected: true,
    joinedAt: now,
    lastSeenAt: now,
    isBot,
  };
}

/** Bumps version + updatedAt on every state transition. */
function touch(state: RoomState, now: number): RoomState {
  return { ...state, version: state.version + 1, updatedAt: now };
}

export function createRoom(
  roomCode: string,
  host: NewPlayer,
  now: number,
  targetCards: number = RULES.targetCards,
): RoomState {
  return {
    roomCode,
    phase: 'lobby',
    hostId: host.id,
    players: [makePlayer(host, now)],
    round: null,
    targetCards,
    winnerIds: [],
    version: 1,
    createdAt: now,
    updatedAt: now,
    usedCardIds: [],
  };
}

export function addPlayer(
  state: RoomState,
  input: NewPlayer,
  now: number,
): Result<RoomState> {
  if (state.phase !== 'lobby') {
    return fail('ROOM_STARTED', 'המשחק כבר התחיל, אי אפשר להצטרף עכשיו');
  }
  if (state.players.length >= RULES.maxPlayers) {
    return fail('ROOM_FULL', 'החדר מלא', { maxPlayers: RULES.maxPlayers });
  }
  const normalized = input.name.trim().toLowerCase();
  if (state.players.some((p) => p.name.trim().toLowerCase() === normalized)) {
    return fail('NAME_TAKEN', 'השם הזה כבר תפוס בחדר');
  }
  return ok(
    touch({ ...state, players: [...state.players, makePlayer(input, now)] }, now),
  );
}

/** Adds server-controlled bots in the lobby. Only the host may call this (service layer). */
export function addBots(
  state: RoomState,
  count: number,
  now: number,
  rng: () => number = Math.random,
): Result<RoomState> {
  if (state.phase !== 'lobby') {
    return fail('CONFLICT', 'אפשר להוסיף בוטים רק לפני תחילת המשחק');
  }
  if (!Number.isInteger(count) || count < 1 || count > RULES.maxPlayers - 1) {
    return fail('VALIDATION_ERROR', 'מספר הבוטים חייב להיות בין 1 ל-7');
  }
  if (state.players.length + count > RULES.maxPlayers) {
    return fail('ROOM_FULL', 'אין מספיק מקומות נוספים לבוטים', {
      maxPlayers: RULES.maxPlayers,
    });
  }

  const usedNames = new Set(state.players.map((p) => p.name.toLowerCase()));
  let nextId =
    state.players.reduce((max, p) => {
      const parsed = Number.parseInt(p.id.replace('bot_', ''), 10);
      return p.isBot && Number.isFinite(parsed) ? Math.max(max, parsed) : max;
    }, 0) + 1;

  const bots: Player[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = BOT_NAMES[Math.floor(rng() * BOT_NAMES.length) % BOT_NAMES.length]!;
    let name: string = base;
    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      name = `${base} ${suffix}`;
      suffix += 1;
    }
    usedNames.add(name.toLowerCase());
    bots.push(
      makePlayer(
        {
          id: `bot_${nextId}`,
          name,
          avatar: botAvatarFor(base, rng),
        },
        now,
        true,
      ),
    );
    nextId += 1;
  }

  return ok(touch({ ...state, players: [...state.players, ...bots] }, now));
}

function botAvatarFor(name: string, rng: () => number): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const avatars = ['panda', 'fox', 'cat', 'frog', 'penguin', 'lion', 'koala', 'owl', 'shark', 'dino'];
  return avatars[(hash + Math.floor(rng() * avatars.length)) % avatars.length]!;
}

/** Removes a bot in the lobby. Human players can never be removed this way. */
export function removeBot(
  state: RoomState,
  botId: string,
  now: number,
): Result<RoomState> {
  if (state.phase !== 'lobby') {
    return fail('CONFLICT', 'אפשר להסיר בוטים רק לפני תחילת המשחק');
  }
  const bot = state.players.find((p) => p.id === botId);
  if (!bot || !bot.isBot) {
    return fail('FORBIDDEN', 'רק בוטים אפשר להסיר');
  }
  return ok(
    touch(
      { ...state, players: state.players.filter((p) => p.id !== botId) },
      now,
    ),
  );
}

function pickReader(players: Player[], index: number): Player | null {
  if (players.length === 0) return null;
  const connected = players.filter((p) => p.connected);
  const pool = connected.length > 0 ? connected : players;
  return pool[(index - 1) % pool.length] ?? null;
}

function beginRound(
  state: RoomState,
  index: number,
  ctx: EngineContext,
): Result<RoomState> {
  const reader = pickReader(state.players, index);
  if (!reader) return fail('INTERNAL', 'אין שחקנים בסיבוב');

  let used = state.usedCardIds;
  let card = ctx.cards.draw(used);
  if (!card) {
    // Deck exhausted: recycle, never repeat the same card twice in a row.
    used = [];
    card = ctx.cards.draw([]);
  }
  if (!card) return fail('INTERNAL', 'אין קלפים זמינים במחסנית');

  const round: Round = {
    index,
    readerId: reader.id,
    card,
    guesses: {},
    startedAt: ctx.now,
    deadlineAt: ctx.now + (ctx.roundSeconds ?? RULES.roundSeconds) * 1000,
    revealedAt: null,
    results: null,
    totalGuessers: state.players.filter((p) => p.connected).length,
  };

  return ok(
    touch(
      {
        ...state,
        phase: 'guessing',
        round,
        usedCardIds: [...new Set([...used, card.id])],
        winnerIds: [],
      },
      ctx.now,
    ),
  );
}

export function startGame(
  state: RoomState,
  actorId: string,
  ctx: EngineContext,
): Result<RoomState> {
  if (actorId !== state.hostId) {
    return fail('FORBIDDEN', 'רק המארח יכול להתחיל את המשחק');
  }
  if (state.phase !== 'lobby') {
    return fail('ROOM_STARTED', 'המשחק כבר התחיל');
  }
  if (state.players.length < RULES.minPlayers) {
    return fail('NOT_ENOUGH_PLAYERS', 'צריך לפחות שני שחקנים כדי להתחיל', {
      minPlayers: RULES.minPlayers,
    });
  }
  return beginRound(state, 1, ctx);
}

export function nextRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  if (state.phase !== 'reveal' || !state.round) {
    return fail('CONFLICT', 'אפשר להתחיל סיבוב חדש רק אחרי חשיפה');
  }
  if (state.players.length < RULES.minPlayers) {
    return fail('NOT_ENOUGH_PLAYERS', 'צריך לפחות שני שחקנים כדי להמשיך');
  }
  return beginRound(state, state.round.index + 1, ctx);
}

export function submitGuess(
  state: RoomState,
  playerId: string,
  value: number,
  now: number,
): Result<RoomState> {
  if (state.phase !== 'guessing' || !state.round) {
    return fail('CONFLICT', 'לא נמצאים בשלב ניחושים');
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return fail('FORBIDDEN', 'אתה לא משתתף בחדר הזה');
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return fail('VALIDATION_ERROR', 'הניחוש חייב להיות מספר שלם בין 1 ל-100');
  }

  const existing = state.round.guesses[playerId];
  if (existing) {
    // Idempotent replay, conflicting change is rejected.
    if (existing.value === value) return ok(state);
    return fail('CONFLICT', 'כבר שלחת ניחוש אחר בסיבוב הזה');
  }

  const guesses = {
    ...state.round.guesses,
    [playerId]: { playerId, value, submittedAt: now },
  };
  return ok(touch({ ...state, round: { ...state.round, guesses } }, now));
}

export function allGuessesIn(state: RoomState): boolean {
  if (!state.round) return false;
  const connected = state.players.filter((p) => p.connected);
  if (connected.length === 0) return false;
  return connected.every((p) => Boolean(state.round?.guesses[p.id]));
}

export function revealRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  if (state.phase !== 'guessing' || !state.round) {
    return fail('CONFLICT', 'אין סיבוב פתוח לחשיפה');
  }
  const deadlinePassed = ctx.now >= state.round.deadlineAt;
  if (!allGuessesIn(state) && !deadlinePassed) {
    return fail('CONFLICT', 'עוד לא כל השחקנים ניחשו');
  }
  return closeRound(state, ctx);
}

export function closeRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  const round = state.round;
  if (!round) return fail('CONFLICT', 'אין סיבוב פתוח');

  const misery = round.card.misery;
  const results: GuessResult[] = state.players.map((player) => {
    const guess = round.guesses[player.id];
    const scored = scoreGuess(guess ? guess.value : null, misery);
    return {
      playerId: player.id,
      value: guess ? guess.value : null,
      distance: scored.distance,
      awarded: scored.awarded,
      outcome: scored.outcome,
    };
  });

  // Reader bonus: the scenario was genuinely hard to judge.
  const othersScored = results.some(
    (r) => r.playerId !== round.readerId && r.awarded > 0,
  );
  if (!othersScored) {
    const readerResult = results.find((r) => r.playerId === round.readerId);
    if (readerResult) readerResult.awarded += 1;
  }

  // Award cards, capped at the target so totals never exceed 10.
  const players = state.players.map((player) => {
    const result = results.find((r) => r.playerId === player.id);
    if (!result) return player;
    const room = Math.max(0, state.targetCards - player.cards);
    const actual = Math.min(result.awarded, room);
    result.awarded = actual;
    return { ...player, cards: player.cards + actual };
  });

  const winnerIds = players
    .filter((p) => p.cards >= state.targetCards)
    .map((p) => p.id);

  return ok(
    touch(
      {
        ...state,
        players,
        phase: winnerIds.length > 0 ? 'game_over' : 'reveal',
        winnerIds,
        round: { ...round, results, revealedAt: ctx.now },
      },
      ctx.now,
    ),
  );
}

export function restartGame(
  state: RoomState,
  actorId: string,
  now: number,
): Result<RoomState> {
  if (actorId !== state.hostId) {
    return fail('FORBIDDEN', 'רק המארח יכול לאפס את המשחק');
  }
  if (state.phase !== 'game_over') {
    return fail('CONFLICT', 'אפשר לאפס רק אחרי שהמשחק הסתיים');
  }
  return ok(
    touch(
      {
        ...state,
        phase: 'lobby',
        players: state.players.map((p) => ({ ...p, cards: 0 })),
        round: null,
        winnerIds: [],
        usedCardIds: [],
      },
      now,
    ),
  );
}

export function setConnected(
  state: RoomState,
  playerId: string,
  connected: boolean,
  now: number,
): RoomState {
  return touch(
    {
      ...state,
      players: state.players.map((p) =>
        p.id === playerId ? { ...p, connected, lastSeenAt: now } : p,
      ),
    },
    now,
  );
}

export function removePlayer(
  state: RoomState,
  playerId: string,
  now: number,
): RoomState {
  const players = state.players.filter((p) => p.id !== playerId);
  let hostId = state.hostId;
  if (hostId === playerId) {
    // A bot must never become host: there is nobody to drive the lobby UI.
    const humans = players.filter((p) => !p.isBot);
    hostId = (humans.find((p) => p.connected) ?? humans[0])?.id ?? '';
  }

  let round = state.round;
  if (round) {
    const { [playerId]: _removed, ...guesses } = round.guesses;
    round = { ...round, guesses };
    if (round.readerId === playerId) {
      const replacement = pickReader(players, round.index);
      if (replacement) round = { ...round, readerId: replacement.id };
    }
  }

  const tooFew = players.length < RULES.minPlayers;
  const reset = tooFew && state.phase !== 'lobby';

  return touch(
    {
      ...state,
      hostId,
      players,
      round: reset ? null : round,
      phase: reset ? 'lobby' : state.phase,
      winnerIds: reset ? [] : state.winnerIds,
    },
    now,
  );
}

export function toError(error: GameError): GameError {
  return error;
}
