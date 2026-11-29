import { signToken, verifyToken, type TokenPayload } from '../auth/tokens';
import { allGuessesIn, closeRound, nextRound, restartGame, revealRound, startGame, submitGuess } from '../game/engine';
import { projectState } from '../game/sanitize';
import type { CardSource, GameError, GameStateView, Result, RoomState } from '../game/types';
import { fail, ok } from '../game/types';
import { normalizeAvatar, normalizeName, RoomStore } from '../rooms/store';

export type CloseReason = 'expired' | 'empty' | 'host_left';

export interface RoomEvents {
  state(state: RoomState): void;
  revealed(state: RoomState): void;
  gameOver(state: RoomState): void;
  closed(roomCode: string, reason: CloseReason): void;
}

const noopEvents: RoomEvents = {
  state: () => undefined,
  revealed: () => undefined,
  gameOver: () => undefined,
  closed: () => undefined,
};

export interface ServiceOptions {
  now: () => number;
  cards: CardSource;
  authSecret: string;
  tokenTtlHours: number;
  reconnectGraceMs: number;
  roomTtlMs: number;
  roundSeconds: number;
  store?: RoomStore;
}

export interface Session {
  roomCode: string;
  playerId: string;
  token: string;
  state: GameStateView;
}

export interface JoinInput {
  name: string;
  avatar?: string;
  playerId?: string;
  token?: string;
}

export class GameService {
  readonly store: RoomStore;
  private events: RoomEvents = noopEvents;
  private readonly roundTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: ServiceOptions) {
    this.store =
      options.store ??
      new RoomStore({
        now: options.now,
        cards: options.cards,
        roomTtlMs: options.roomTtlMs,
      });
  }

  setEvents(events: RoomEvents): void {
    this.events = events;
  }

  /* ----------------------------- session ----------------------------- */

  private tokenFor(state: RoomState, playerId: string): string {
    const player = state.players.find((p) => p.id === playerId);
    return signToken(
      {
        sub: playerId,
        room: state.roomCode,
        name: player?.name ?? '',
      },
      this.options.authSecret,
      this.options.tokenTtlHours,
      this.options.now(),
    );
  }

  private session(state: RoomState, playerId: string): Session {
    return {
      roomCode: state.roomCode,
      playerId,
      token: this.tokenFor(state, playerId),
      state: projectState(state, playerId, this.options.now()),
    };
  }

  authenticate(token: string | undefined | null): TokenPayload | null {
    return verifyToken(token, this.options.authSecret, this.options.now());
  }

  /* ----------------------------- commands ---------------------------- */

  createRoom(input: { name: string; avatar?: string }): Result<Session> {
    const created = this.store.create({
      name: input.name,
      avatar: input.avatar ?? '',
    });
    if (!created.ok) return created;
    const { state, player } = created.value;
    this.events.state(state);
    return ok(this.session(state, player.id));
  }

  joinRoom(code: string, input: JoinInput): Result<Session & { reconnected: boolean }> {
    const roomCode = code.toUpperCase();
    if (input.playerId) {
      const payload = this.authenticate(input.token);
      if (
        !payload ||
        payload.sub !== input.playerId ||
        payload.room !== roomCode
      ) {
        return fail('UNAUTHORIZED', 'אסימון ההתחברות אינו תקף, נסו להצטרף מחדש');
      }
    }

    const name = normalizeName(input.name);
    const joined = this.store.join(roomCode, {
      name: name ?? input.name,
      avatar: normalizeAvatar(input.avatar),
      playerId: input.playerId,
    });
    if (!joined.ok) return joined;

    const { state, player, reconnected } = joined.value;
    if (reconnected) this.clearGrace(roomCode, player.id);
    this.events.state(state);
    return ok({ ...this.session(state, player.id), reconnected });
  }

  getRoom(code: string): Result<RoomState> {
    const state = this.store.get(code);
    if (!state) return fail('NOT_FOUND', 'החדר לא נמצא או שפג תוקפו');
    return ok(state);
  }

  requireMember(code: string, playerId: string): Result<RoomState> {
    const state = this.store.get(code);
    if (!state) return fail('NOT_FOUND', 'החדר לא נמצא או שפג תוקפו');
    if (!state.players.some((p) => p.id === playerId)) {
      return fail('FORBIDDEN', 'אין לך גישה לחדר הזה');
    }
    return ok(state);
  }

  start(code: string, playerId: string): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;
    return this.persist(
      startGame(state.value, playerId, this.context()),
      state.value.phase,
    );
  }

  nextRound(code: string, playerId: string): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;
    return this.persist(nextRound(state.value, this.context()), state.value.phase);
  }

  guess(code: string, playerId: string, value: number): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;

    const submitted = submitGuess(state.value, playerId, value, this.options.now());
    if (!submitted.ok) return submitted;
    if (submitted.value === state.value) return submitted; // idempotent replay

    let next = submitted.value;
    if (allGuessesIn(next)) {
      const closed = closeRound(next, this.context());
      if (closed.ok) next = closed.value;
    }
    return this.persist(ok(next), state.value.phase);
  }

  reveal(code: string, playerId: string): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;
    return this.persist(revealRound(state.value, this.context()), state.value.phase);
  }

  restart(code: string, playerId: string): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;
    return this.persist(
      restartGame(state.value, playerId, this.options.now()),
      state.value.phase,
    );
  }

  /* ---------------------------- presence ----------------------------- */

  connect(code: string, playerId: string): Result<RoomState> {
    const state = this.requireMember(code, playerId);
    if (!state.ok) return state;
    this.clearGrace(code, playerId);
    const next = this.store.save({
      ...state.value,
      players: state.value.players.map((p) =>
        p.id === playerId
          ? { ...p, connected: true, lastSeenAt: this.options.now() }
          : p,
      ),
    });
    this.events.state(next);
    return ok(next);
  }

  disconnect(code: string, playerId: string): void {
    const state = this.store.get(code);
    if (!state) return;
    const player = state.players.find((p) => p.id === playerId);
    if (!player || !player.connected) return;

    const next = this.store.save({
      ...state,
      players: state.players.map((p) =>
        p.id === playerId
          ? { ...p, connected: false, lastSeenAt: this.options.now() }
          : p,
      ),
    });
    this.events.state(next);
    this.scheduleGrace(code, playerId);
  }

  leave(code: string, playerId: string): Result<RoomState | null> {
    this.clearGrace(code, playerId);
    const removed = this.store.removePlayer(code, playerId);
    if (!removed.ok) return removed;
    if (removed.value === null) {
      this.clearRoundTimer(code);
      this.events.closed(code, 'empty');
      return ok(null);
    }
    this.syncTimers(removed.value);
    this.events.state(removed.value);
    return ok(removed.value);
  }

  /* ----------------------------- timers ------------------------------ */

  private context() {
    return {
      now: this.options.now(),
      cards: this.options.cards,
      roundSeconds: this.options.roundSeconds,
    };
  }

  private persist(
    result: Result<RoomState>,
    previousPhase: RoomState['phase'],
  ): Result<RoomState> {
    if (!result.ok) return result;
    const state = this.store.save(result.value);
    this.syncTimers(state);
    this.events.state(state);

    if (state.phase === 'reveal' && previousPhase !== 'reveal') {
      this.events.revealed(state);
    }
    if (state.phase === 'game_over' && previousPhase !== 'game_over') {
      if (previousPhase === 'guessing') this.events.revealed(state);
      this.events.gameOver(state);
    }
    return ok(state);
  }

  private syncTimers(state: RoomState): void {
    this.clearRoundTimer(state.roomCode);
    if (state.phase !== 'guessing' || !state.round) return;
    const delay = Math.max(0, state.round.deadlineAt - this.options.now());
    const timer = setTimeout(() => this.onDeadline(state.roomCode), delay + 20);
    timer.unref?.();
    this.roundTimers.set(state.roomCode, timer);
  }

  private clearRoundTimer(code: string): void {
    const existing = this.roundTimers.get(code);
    if (existing) clearTimeout(existing);
    this.roundTimers.delete(code);
  }

  private onDeadline(code: string): void {
    this.roundTimers.delete(code);
    const state = this.store.get(code);
    if (!state || state.phase !== 'guessing') return;
    const revealed = revealRound(state, this.context());
    if (revealed.ok) {
      this.persist(revealed, state.phase);
    } else {
      this.syncTimers(state);
    }
  }

  private scheduleGrace(code: string, playerId: string): void {
    const key = `${code}:${playerId}`;
    this.clearGrace(code, playerId);
    const timer = setTimeout(
      () => this.purgePlayer(code, playerId),
      this.options.reconnectGraceMs,
    );
    timer.unref?.();
    this.graceTimers.set(key, timer);
  }

  private clearGrace(code: string, playerId: string): void {
    const key = `${code}:${playerId}`;
    const existing = this.graceTimers.get(key);
    if (existing) clearTimeout(existing);
    this.graceTimers.delete(key);
  }

  private purgePlayer(code: string, playerId: string): void {
    this.graceTimers.delete(`${code}:${playerId}`);
    const state = this.store.get(code);
    if (!state) return;
    const player = state.players.find((p) => p.id === playerId);
    if (!player || player.connected) return;
    const removed = this.store.removePlayer(code, playerId);
    if (!removed.ok) return;
    if (removed.value === null) {
      this.clearRoundTimer(code);
      this.events.closed(code, 'empty');
      return;
    }
    this.syncTimers(removed.value);
    this.events.state(removed.value);
  }

  startSweeper(intervalMs = 60_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), intervalMs);
    this.sweepTimer.unref?.();
  }

  sweep(): string[] {
    const removed = this.store.sweep();
    for (const code of removed) {
      this.clearRoundTimer(code);
      this.events.closed(code, 'expired');
    }
    return removed;
  }

  dispose(): void {
    for (const timer of this.roundTimers.values()) clearTimeout(timer);
    for (const timer of this.graceTimers.values()) clearTimeout(timer);
    this.roundTimers.clear();
    this.graceTimers.clear();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }
}

export type { GameError };
