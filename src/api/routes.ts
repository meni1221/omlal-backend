import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { AiService } from '../ai/service';
import { safeEqual } from '../auth/tokens';
import type { CardRepository } from '../cards/repository';
import type { Config } from '../config';
import { RULES } from '../game/rules';
import { projectState } from '../game/sanitize';
import type { ErrorCode, GameError } from '../game/types';
import type { GameService } from '../services/gameService';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  ROOM_FULL: 409,
  ROOM_STARTED: 409,
  NOT_ENOUGH_PLAYERS: 409,
  NAME_TAKEN: 409,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  AI_DISABLED: 503,
  UPSTREAM_ERROR: 502,
  INTERNAL: 500,
};

export function sendError(res: Response, error: GameError): void {
  res.status(STATUS_BY_CODE[error.code] ?? 500).json({ error });
}

const createRoomBody = z
  .object({
    name: z.string().min(1).max(40),
    avatar: z.string().max(24).optional(),
    bots: z.number().int().min(0).max(7).optional(),
  })
  .strict();

const botsBody = z
  .object({
    count: z.number().int().min(1).max(7),
  })
  .strict();

const joinRoomBody = z
  .object({
    name: z.string().min(1).max(40),
    avatar: z.string().max(24).optional(),
    playerId: z.string().max(40).optional(),
    token: z.string().max(512).optional(),
  })
  .strict();

const cardsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  category: z.string().min(1).max(40).optional(),
});

const aiBody = z
  .object({
    count: z.number().int().min(1).max(20).default(5),
    category: z.string().max(40).optional(),
    theme: z.string().max(60).optional(),
    persist: z.boolean().default(false),
  })
  .strict();

export interface ApiDeps {
  config: Config;
  service: GameService;
  cards: CardRepository;
  ai: AiService;
  now: () => number;
}

function limiter(deps: ApiDeps, max: number, message: string) {
  return rateLimit({
    windowMs: 60_000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => deps.config.nodeEnv === 'test',
    handler: (_req, res) => {
      sendError(res, { code: 'RATE_LIMITED', message });
    },
  });
}

function bearer(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

export function createApiRouter(deps: ApiDeps): Router {
  const router = Router();
  const { config, service, cards, ai, now } = deps;

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: config.version,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  router.get('/config', (_req, res) => {
    res.json({
      minPlayers: RULES.minPlayers,
      maxPlayers: RULES.maxPlayers,
      targetCards: RULES.targetCards,
      perfectRange: RULES.perfectRange,
      closeRange: RULES.closeRange,
      perfectAward: RULES.perfectAward,
      closeAward: RULES.closeAward,
      roundSeconds: config.roundSeconds,
      reconnectGraceSeconds: Math.round(config.reconnectGraceMs / 1000),
      aiEnabled: config.aiEnabled,
      version: config.version,
    });
  });

  router.get('/cards', (req, res) => {
    const parsed = cardsQuery.safeParse(req.query);
    if (!parsed.success) {
      return sendError(res, {
        code: 'VALIDATION_ERROR',
        message: 'פרמטרים לא תקינים',
        details: parsed.error.flatten(),
      });
    }
    res.json(cards.page(parsed.data));
  });

  router.get('/cards/categories', (_req, res) => {
    res.json({ items: cards.categories() });
  });

  router.post('/rooms', limiter(deps, 20, 'יותר מדי חדרים בזמן קצר'), (req, res) => {
    const parsed = createRoomBody.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, {
        code: 'VALIDATION_ERROR',
        message: 'פרטים לא תקינים',
        details: parsed.error.flatten(),
      });
    }
    const created = service.createRoom(parsed.data);
    if (!created.ok) return sendError(res, created.error);
    res.status(201).json(created.value);
  });

  router.post(
    '/rooms/:code/join',
    limiter(deps, 60, 'יותר מדי ניסיונות הצטרפות'),
    (req, res) => {
      const parsed = joinRoomBody.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, {
          code: 'VALIDATION_ERROR',
          message: 'פרטים לא תקינים',
          details: parsed.error.flatten(),
        });
      }
      const joined = service.joinRoom(req.params.code ?? '', parsed.data);
      if (!joined.ok) return sendError(res, joined.error);
      res.json(joined.value);
    },
  );

  router.get(
    '/rooms/:code',
    limiter(deps, 120, 'יותר מדי בקשות לחדר'),
    (req, res) => {
    const state = service.getRoom(req.params.code ?? '');
    if (!state.ok) return sendError(res, state.error);
    res.json({ state: projectState(state.value, null, now()) });
    },
  );

  router.post('/rooms/:code/start', (req, res) => {
    const token = bearer(req);
    const payload = service.authenticate(token);
    if (!payload) {
      return sendError(res, { code: 'UNAUTHORIZED', message: 'נדרשת התחברות' });
    }
    const code = (req.params.code ?? '').toUpperCase();
    if (payload.room !== code) {
      return sendError(res, { code: 'FORBIDDEN', message: 'אין לך גישה לחדר הזה' });
    }
    const started = service.start(code, payload.sub);
    if (!started.ok) return sendError(res, started.error);
    res.json({ state: projectState(started.value, payload.sub, now()) });
  });

  router.post('/rooms/:code/bots', (req, res) => {
    const payload = service.authenticate(bearer(req));
    if (!payload) {
      return sendError(res, { code: 'UNAUTHORIZED', message: 'נדרשת התחברות' });
    }
    const code = (req.params.code ?? '').toUpperCase();
    if (payload.room !== code) {
      return sendError(res, { code: 'FORBIDDEN', message: 'אין לך גישה לחדר הזה' });
    }
    const parsed = botsBody.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, {
        code: 'VALIDATION_ERROR',
        message: 'מספר בוטים חייב להיות בין 1 ל-7',
      });
    }
    const result = service.addBots(code, payload.sub, parsed.data.count);
    if (!result.ok) return sendError(res, result.error);
    res.json({ state: projectState(result.value, payload.sub, now()) });
  });

  router.delete('/rooms/:code/bots/:botId', (req, res) => {
    const payload = service.authenticate(bearer(req));
    if (!payload) {
      return sendError(res, { code: 'UNAUTHORIZED', message: 'נדרשת התחברות' });
    }
    const code = (req.params.code ?? '').toUpperCase();
    if (payload.room !== code) {
      return sendError(res, { code: 'FORBIDDEN', message: 'אין לך גישה לחדר הזה' });
    }
    const result = service.removeBot(code, payload.sub, req.params.botId ?? '');
    if (!result.ok) return sendError(res, result.error);
    res.json({ state: projectState(result.value, payload.sub, now()) });
  });

  router.post(
    '/ai/cards',
    limiter(deps, 10, 'יותר מדי בקשות ליצירת קלפים'),
    async (req, res) => {
      const adminToken = req.header('x-admin-token') ?? '';
      if (!adminToken || !safeEqual(adminToken, config.adminToken)) {
        return sendError(res, { code: 'UNAUTHORIZED', message: 'נדרש אסימון ניהול' });
      }
      const parsed = aiBody.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, {
          code: 'VALIDATION_ERROR',
          message: 'בקשה לא תקינה',
          details: parsed.error.flatten(),
        });
      }
      const generated = await ai.generate(parsed.data);
      if (!generated.ok) return sendError(res, generated.error);
      res.json(generated.value);
    },
  );

  return router;
}
