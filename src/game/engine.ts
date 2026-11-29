import { BOT_NAMES, RULES, scorePlacement, randomStartingCards } from './rules';
import type {
  Card,
  EngineContext,
  GameError,
  GuessResult,
  Player,
  Result,
  RoomState,
  Round,
  TurnRecord,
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
    cardValues: [],
    guessedCards: [],
    isBot,
  };
}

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
    history: [],
    paused: false,
    pausedRemainingMs: null,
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
  return ok(touch({ ...state, players: [...state.players, makePlayer(input, now)] }, now));
}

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
    return fail('ROOM_FULL', 'אין מספיק מקומות נוספים לבוטים');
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
    const avatars = [...AVATARS_LIST];
    bots.push(
      makePlayer(
        { id: `bot_${nextId}`, name, avatar: avatars[Math.floor(rng() * avatars.length)]! },
        now,
        true,
      ),
    );
    nextId += 1;
  }
  return ok(touch({ ...state, players: [...state.players, ...bots] }, now));
}

const AVATARS_LIST = [
  'panda',
  'fox',
  'cat',
  'frog',
  'penguin',
  'lion',
  'koala',
  'owl',
  'shark',
  'dino',
] as const;

export function removeBot(
  state: RoomState,
  botId: string,
  now: number,
): Result<RoomState> {
  if (state.phase !== 'lobby') {
    return fail('CONFLICT', 'אפשר להסיר בוטים רק לפני תחילת המשחק');
  }
  const bot = state.players.find((p) => p.id === botId);
  if (!bot || !bot.isBot) return fail('FORBIDDEN', 'רק בוטים אפשר להסיר');
  return ok(
    touch({ ...state, players: state.players.filter((p) => p.id !== botId) }, now),
  );
}

function pickTurnPlayer(players: Player[], index: number): Player | null {
  if (players.length === 0) return null;
  const connected = players.filter((p) => p.connected);
  const pool = connected.length > 0 ? connected : players;
  return pool[(index - 1) % pool.length] ?? null;
}

function beginTurn(
  state: RoomState,
  index: number,
  ctx: EngineContext,
): Result<RoomState> {
  const player = pickTurnPlayer(state.players, index);
  if (!player) return fail('INTERNAL', 'אין שחקנים בתור');

  let used = state.usedCardIds;
  let card = ctx.cards.draw(used);
  if (!card) {
    used = [];
    card = ctx.cards.draw([]);
  }
  if (!card) return fail('INTERNAL', 'אין קלפים זמינים במחסנית');

  const round: Round = {
    index,
    playerId: player.id,
    card,
    guess: null,
    startedAt: ctx.now,
    deadlineAt: ctx.now + (ctx.roundSeconds ?? RULES.roundSeconds) * 1000,
    revealedAt: null,
    result: null,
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
  if (state.phase !== 'lobby') return fail('ROOM_STARTED', 'המשחק כבר התחיל');
  if (state.players.length < RULES.minPlayers) {
    return fail('NOT_ENOUGH_PLAYERS', 'צריך לפחות שני שחקנים כדי להתחיל');
  }

  // Two starting cards per player = their personal misery range.
  const rng = ctx.rng ?? Math.random;
  const players = state.players.map((player) => ({
    ...player,
    cardValues: randomStartingCards(rng),
    cards: 0,
  }));

  return beginTurn({ ...state, players }, 1, ctx);
}

export function nextRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  if (state.paused) return fail('CONFLICT', 'המשחק מושהה — ממתינים למארח');
  if (state.phase !== 'reveal' || !state.round) {
    return fail('CONFLICT', 'אפשר לפתוח תור חדש רק אחרי חשיפה');
  }
  if (state.players.length < RULES.minPlayers) {
    return fail('NOT_ENOUGH_PLAYERS', 'צריך לפחות שני שחקנים כדי להמשיך');
  }
  return beginTurn(state, state.round.index + 1, ctx);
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
  if (state.paused) return fail('CONFLICT', 'המשחק מושהה — ממתינים למארח');
  if (state.round.playerId !== playerId) {
    return fail('FORBIDDEN', 'עכשיו התור של שחקן אחר');
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return fail('FORBIDDEN', 'אתה לא משתתף בחדר הזה');
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return fail('VALIDATION_ERROR', 'הניחוש חייב להיות מספר שלם בין 1 ל-100');
  }
  // The two cards are position markers on the scale, not hard bounds:
  // a player may guess before, inside or after their range.

  if (state.round.guess) {
    if (state.round.guess.value === value) return ok(state);
    return fail('CONFLICT', 'כבר שלחת ניחוש בתור הזה');
  }

  return ok(
    touch(
      {
        ...state,
        round: { ...state.round, guess: { playerId, value, submittedAt: now } },
      },
      now,
    ),
  );
}

/** Host-only pause: freezes the round clock; guesses are blocked while paused. */
export function pauseGame(
  state: RoomState,
  actorId: string,
  paused: boolean,
  now: number,
): Result<RoomState> {
  if (actorId !== state.hostId) {
    return fail('FORBIDDEN', 'רק המארח יכול לעצור או להמשיך את המשחק');
  }
  if (state.phase === 'lobby' || state.phase === 'game_over') {
    return fail('CONFLICT', 'אין משחק פעיל לעצור');
  }

  if (paused && !state.paused) {
    const remaining =
      state.round && state.phase === 'guessing'
        ? Math.max(0, state.round.deadlineAt - now)
        : null;
    return ok(
      touch({ ...state, paused: true, pausedRemainingMs: remaining }, now),
    );
  }
  if (!paused && state.paused) {
    const round = state.round
      ? {
          ...state.round,
          deadlineAt:
            state.phase === 'guessing' && state.pausedRemainingMs !== null
              ? now + state.pausedRemainingMs
              : state.round.deadlineAt,
        }
      : state.round;
    return ok(
      touch({ ...state, round, paused: false, pausedRemainingMs: null }, now),
    );
  }
  return ok(state);
}

export function revealRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  if (state.paused) return fail('CONFLICT', 'המשחק מושהה — לא חושפים');
  if (state.phase !== 'guessing' || !state.round) {
    return fail('CONFLICT', 'אין תור פתוח לחשיפה');
  }
  return closeRound(state, ctx);
}

export function closeRound(
  state: RoomState,
  ctx: EngineContext,
): Result<RoomState> {
  const round = state.round;
  if (!round) return fail('CONFLICT', 'אין תור פתוח');

  const player = state.players.find((p) => p.id === round.playerId);
  if (!player) return fail('CONFLICT', 'השחקן עזב את החדר');

  const guess = round.guess?.value ?? null;
  const scored = scorePlacement(guess, round.card.misery, player.cardValues);
  const result: GuessResult = {
    playerId: player.id,
    value: guess,
    distance: scored.distance,
    awarded: scored.awarded,
    outcome: scored.outcome,
    correctPlacement: scored.correctPlacement,
  };

  const players = state.players.map((p) => {
    if (p.id !== player.id) return p;
    const room = Math.max(0, state.targetCards - p.cards);
    const actual = Math.min(scored.awarded, room);
    result.awarded = actual;
    // A correct placement adds the new scenario to this player's collection,
    // making the next placement harder as the row of cards grows.
    const cardValues = scored.correctPlacement
      ? [...p.cardValues, round.card.misery].sort((a, b) => a - b)
      : p.cardValues;
    const guessedCards = guess
      ? [...p.guessedCards, { id: round.card.id, text: round.card.text, category: round.card.category }]
      : p.guessedCards;
    return { ...p, cards: p.cards + actual, cardValues, guessedCards };
  });

  const winnerIds = players
    .filter((p) => p.cards >= state.targetCards)
    .map((p) => p.id);

  const record: TurnRecord = { index: round.index, result };
  const history = [...state.history.filter((item) => item.index !== round.index), record];

  return ok(
    touch(
      {
        ...state,
        players,
        phase: winnerIds.length > 0 ? 'game_over' : 'reveal',
        winnerIds,
        history,
        round: { ...round, result, revealedAt: ctx.now },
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
        players: state.players.map((p) => ({
          ...p,
          cards: 0,
          cardValues: [],
          guessedCards: [],
        })),
        paused: false,
        pausedRemainingMs: null,
        round: null,
        winnerIds: [],
        usedCardIds: [],
        history: [],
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
    const humans = players.filter((p) => !p.isBot);
    hostId = (humans.find((p) => p.connected) ?? humans[0])?.id ?? '';
  }

  let round = state.round;
  if (round && round.playerId === playerId) {
    const replacement = pickTurnPlayer(players, round.index);
    if (replacement) round = { ...round, playerId: replacement.id, guess: null };
  }

  // A paused room must never be left frozen when the host who paused it leaves.
  let paused = state.paused;
  let pausedRemainingMs = state.pausedRemainingMs;
  const hostChanged = state.hostId === playerId && hostId !== '';
  if (hostChanged && paused) {
    if (round && state.phase === 'guessing' && pausedRemainingMs !== null) {
      round = { ...round, deadlineAt: now + pausedRemainingMs };
    }
    paused = false;
    pausedRemainingMs = null;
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
      history: reset ? [] : state.history,
      paused: reset ? false : paused,
      pausedRemainingMs: reset ? null : pausedRemainingMs,
    },
    now,
  );
}

export function toError(error: GameError): GameError {
  return error;
}
