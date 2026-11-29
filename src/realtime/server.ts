import type { Server, Socket } from 'socket.io';
import { projectState } from '../game/sanitize';
import type { RoomState } from '../game/types';
import type { CloseReason, GameService } from '../services/gameService';

const ROOM_PREFIX = 'room:';

export interface Broadcaster {
  state(state: RoomState): void;
  revealed(state: RoomState): void;
  gameOver(state: RoomState): void;
  closed(roomCode: string, reason: CloseReason): void;
}

interface SocketData {
  playerId?: string;
  roomCode?: string;
}

function socketsInRoom(io: Server, code: string): Socket[] {
  const room = io.sockets.adapter.rooms.get(`${ROOM_PREFIX}${code}`);
  if (!room) return [];
  const sockets: Socket[] = [];
  for (const id of room) {
    const socket = io.sockets.sockets.get(id);
    if (socket) sockets.push(socket);
  }
  return sockets;
}

export function createBroadcaster(io: Server, now: () => number): Broadcaster {
  const emitState = (state: RoomState): void => {
    for (const socket of socketsInRoom(io, state.roomCode)) {
      const data = socket.data as SocketData;
      socket.emit(
        'state:update',
        projectState(state, data.playerId ?? null, now()),
      );
    }
  };

  return {
    state: emitState,
    revealed(state) {
      const round = state.round;
      if (!round || !round.result) return;
      const results = [round.result];
      const awards: Record<string, number> = {};
      for (const result of results) awards[result.playerId] = result.awarded;
      const payload = {
        roundIndex: round.index,
        card: round.card,
        results,
        awards,
      };
      for (const socket of socketsInRoom(io, state.roomCode)) {
        socket.emit('round:revealed', payload);
      }
    },
    gameOver(state) {
      for (const socket of socketsInRoom(io, state.roomCode)) {
        const data = socket.data as SocketData;
        socket.emit('game:over', {
          winnerIds: state.winnerIds,
          state: projectState(state, data.playerId ?? null, now()),
        });
      }
    },
    closed(code, reason) {
      io.to(`${ROOM_PREFIX}${code}`).emit('room:closed', { reason });
      io.in(`${ROOM_PREFIX}${code}`).socketsLeave(`${ROOM_PREFIX}${code}`);
    },
  };
}

type Ack = (response: unknown) => void;

interface HandlerDeps {
  service: GameService;
  now: () => number;
}

export function attachRealtime(io: Server, deps: HandlerDeps): Broadcaster {
  const broadcaster = createBroadcaster(io, deps.now);

  const bind = (
    socket: Socket,
    roomCode: string,
    playerId: string,
  ): boolean => {
    const member = deps.service.requireMember(roomCode, playerId);
    if (!member.ok) return false;
    const previous = (socket.data as SocketData).roomCode;
    if (previous && previous !== roomCode) {
      socket.leave(`${ROOM_PREFIX}${previous}`);
    }
    socket.data = { playerId, roomCode } satisfies SocketData;
    socket.join(`${ROOM_PREFIX}${roomCode}`);
    return true;
  };

  const replyState = (
    ack: Ack | undefined,
    state: RoomState,
    playerId: string | null,
  ): void => {
    ack?.({ ok: true, state: projectState(state, playerId, deps.now()) });
  };

  const replyError = (ack: Ack | undefined, error: unknown): void => {
    ack?.({
      ok: false,
      error:
        typeof error === 'object' && error !== null && 'code' in error
          ? error
          : { code: 'INTERNAL', message: 'שגיאה לא צפויה' },
    });
  };

  const register = (
    socket: Socket,
    event: string,
    handler: (
      payload: Record<string, unknown>,
      ack?: Ack,
    ) => void | Promise<void>,
  ): void => {
    socket.on(event, async (payload: unknown, ack?: Ack) => {
      try {
        await handler(
          (payload ?? {}) as Record<string, unknown>,
          typeof ack === 'function' ? ack : undefined,
        );
      } catch {
        replyError(ack, { code: 'INTERNAL', message: 'שגיאה לא צפויה' });
      }
    });
  };

  const requireBound = (
    socket: Socket,
    payload: Record<string, unknown>,
    ack?: Ack,
  ): { roomCode: string; playerId: string } | null => {
    const data = socket.data as SocketData;
    if (!data.playerId || !data.roomCode) {
      replyError(ack, { code: 'UNAUTHORIZED', message: 'נדרשת התחברות לחדר' });
      return null;
    }
    const requested = typeof payload.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    if (requested && requested !== data.roomCode) {
      replyError(ack, { code: 'FORBIDDEN', message: 'אין לך גישה לחדר הזה' });
      return null;
    }
    return { roomCode: data.roomCode, playerId: data.playerId };
  };

  io.on('connection', (socket) => {
    const auth = socket.handshake.auth as { token?: string } | undefined;
    const payload = deps.service.authenticate(auth?.token);
    if (payload && bind(socket, payload.room, payload.sub)) {
      deps.service.connect(payload.room, payload.sub);
    }

    register(socket, 'room:subscribe', (body, ack) => {
      const token = typeof body.token === 'string' ? body.token : undefined;
      const tokenPayload = deps.service.authenticate(token);
      const requested = typeof body.roomCode === 'string' ? body.roomCode.toUpperCase() : '';
      if (!tokenPayload || tokenPayload.room !== requested) {
        return replyError(ack, { code: 'UNAUTHORIZED', message: 'אסימון התחברות לא תקף' });
      }
      if (!bind(socket, requested, tokenPayload.sub)) {
        return replyError(ack, { code: 'FORBIDDEN', message: 'אין לך גישה לחדר הזה' });
      }
      const connected = deps.service.connect(requested, tokenPayload.sub);
      if (!connected.ok) return replyError(ack, connected.error);
      replyState(ack, connected.value, tokenPayload.sub);
    });

    register(socket, 'room:state', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const state = deps.service.requireMember(bound.roomCode, bound.playerId);
      if (!state.ok) return replyError(ack, state.error);
      replyState(ack, state.value, bound.playerId);
    });

    register(socket, 'game:start', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const result = deps.service.start(bound.roomCode, bound.playerId);
      if (!result.ok) return replyError(ack, result.error);
      replyState(ack, result.value, bound.playerId);
    });

    register(socket, 'round:next', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const result = deps.service.nextRound(bound.roomCode, bound.playerId);
      if (!result.ok) return replyError(ack, result.error);
      replyState(ack, result.value, bound.playerId);
    });

    register(socket, 'guess:submit', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const value = body.value;
      if (typeof value !== 'number') {
        return replyError(ack, {
          code: 'VALIDATION_ERROR',
          message: 'הניחוש חייב להיות מספר בין 1 ל-100',
        });
      }
      const result = deps.service.guess(bound.roomCode, bound.playerId, value);
      if (!result.ok) return replyError(ack, result.error);
      ack?.({
        ok: true,
        submittedCount: result.value.round?.guess ? 1 : 0,
        state: projectState(result.value, bound.playerId, deps.now()),
      });
    });

    register(socket, 'round:reveal', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const result = deps.service.reveal(bound.roomCode, bound.playerId);
      if (!result.ok) return replyError(ack, result.error);
      replyState(ack, result.value, bound.playerId);
    });

    register(socket, 'game:restart', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const result = deps.service.restart(bound.roomCode, bound.playerId);
      if (!result.ok) return replyError(ack, result.error);
      replyState(ack, result.value, bound.playerId);
    });

    register(socket, 'game:pause', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      const result = deps.service.setPause(bound.roomCode, bound.playerId, body.paused === true);
      if (!result.ok) return replyError(ack, result.error);
      replyState(ack, result.value, bound.playerId);
    });

    register(socket, 'room:leave', (body, ack) => {
      const bound = requireBound(socket, body, ack);
      if (!bound) return;
      deps.service.leave(bound.roomCode, bound.playerId);
      socket.leave(`${ROOM_PREFIX}${bound.roomCode}`);
      socket.data = {} satisfies SocketData;
      ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
      const data = socket.data as SocketData;
      if (data.playerId && data.roomCode) {
        deps.service.disconnect(data.roomCode, data.playerId);
      }
    });
  });

  return broadcaster;
}
