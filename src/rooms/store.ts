import { randomBytes } from 'node:crypto';
import { addPlayer, createRoom, removePlayer, setConnected } from '../game/engine';
import { AVATARS, RULES } from '../game/rules';
import type { CardSource, Player, Result, RoomState } from '../game/types';
import { fail, ok } from '../game/types';

/** Excludes I, O, 0, 1 to keep codes readable. Matches ^[A-HJ-NP-Z2-9]{5}$. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;

export interface StoreOptions {
  now: () => number;
  cards: CardSource;
  roomTtlMs: number;
  codeFactory?: () => string;
}

export interface CreateResult {
  state: RoomState;
  player: Player;
}

export interface JoinResult extends CreateResult {
  reconnected: boolean;
}

export function generateRoomCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const bytes = randomBytes(CODE_LENGTH);
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
    }
    if (!existing.has(code)) return code;
  }
  throw new Error('Unable to allocate a unique room code');
}

export function generatePlayerId(): string {
  return `p_${randomBytes(4).toString('hex')}`;
}

export function normalizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 20) return null;
  return name;
}

export function normalizeAvatar(raw: unknown): string {
  if (typeof raw === 'string' && (AVATARS as readonly string[]).includes(raw)) {
    return raw;
  }
  return AVATARS[Math.floor(Math.random() * AVATARS.length)] ?? 'panda';
}

export class RoomStore {
  private readonly rooms = new Map<string, RoomState>();
  private readonly now: () => number;
  private readonly cards: CardSource;
  private readonly roomTtlMs: number;
  private readonly codeFactory: (existing: Set<string>) => string;

  constructor(options: StoreOptions) {
    this.now = options.now;
    this.cards = options.cards;
    this.roomTtlMs = options.roomTtlMs;
    this.codeFactory =
      options.codeFactory ?? ((existing) => generateRoomCode(existing));
  }

  get size(): number {
    return this.rooms.size;
  }

  codes(): string[] {
    return [...this.rooms.keys()];
  }

  get(code: string): RoomState | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  save(state: RoomState): RoomState {
    this.rooms.set(state.roomCode, state);
    return state;
  }

  delete(code: string): boolean {
    return this.rooms.delete(code.toUpperCase());
  }

  create(input: { name: string; avatar: string }): Result<CreateResult> {
    const name = normalizeName(input.name);
    if (!name) {
      return fail('VALIDATION_ERROR', 'השם חייב להיות בין 2 ל-20 תווים');
    }
    const code = this.codeFactory(new Set(this.rooms.keys()));
    const playerId = generatePlayerId();
    const state = createRoom(
      code,
      { id: playerId, name, avatar: normalizeAvatar(input.avatar) },
      this.now(),
      RULES.targetCards,
    );
    this.save(state);
    const player = state.players[0]!;
    return ok({ state, player });
  }

  join(
    code: string,
    input: { name: string; avatar: string; playerId?: string },
  ): Result<JoinResult> {
    const state = this.get(code);
    if (!state) return fail('NOT_FOUND', 'החדר לא נמצא או שפג תוקפו');

    if (input.playerId) {
      const existing = state.players.find((p) => p.id === input.playerId);
      if (existing) {
        const next = this.save(
          setConnected(state, existing.id, true, this.now()),
        );
        const player = next.players.find((p) => p.id === existing.id)!;
        return ok({ state: next, player, reconnected: true });
      }
    }

    const name = normalizeName(input.name);
    if (!name) {
      return fail('VALIDATION_ERROR', 'השם חייב להיות בין 2 ל-20 תווים');
    }
    const playerId = generatePlayerId();
    const added = addPlayer(
      state,
      { id: playerId, name, avatar: normalizeAvatar(input.avatar) },
      this.now(),
    );
    if (!added.ok) return added;
    this.save(added.value);
    const player = added.value.players.find((p) => p.id === playerId)!;
    return ok({ state: added.value, player, reconnected: false });
  }

  setConnected(code: string, playerId: string, connected: boolean): Result<RoomState> {
    const state = this.get(code);
    if (!state) return fail('NOT_FOUND', 'החדר לא נמצא');
    if (!state.players.some((p) => p.id === playerId)) {
      return fail('FORBIDDEN', 'השחקן לא נמצא בחדר');
    }
    return ok(this.save(setConnected(state, playerId, connected, this.now())));
  }

  removePlayer(code: string, playerId: string): Result<RoomState | null> {
    const state = this.get(code);
    if (!state) return fail('NOT_FOUND', 'החדר לא נמצא');
    const next = removePlayer(state, playerId, this.now());
    if (next.players.length === 0) {
      this.delete(code);
      return ok(null);
    }
    return ok(this.save(next));
  }

  /** Deletes rooms idle for longer than the TTL. Returns removed codes. */
  sweep(): string[] {
    const now = this.now();
    const removed: string[] = [];
    for (const [code, state] of this.rooms) {
      if (now - state.updatedAt > this.roomTtlMs) {
        this.rooms.delete(code);
        removed.push(code);
      }
    }
    return removed;
  }
}
