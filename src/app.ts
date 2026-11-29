import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { AiService } from './ai/service';
import { createApiRouter, sendError, type ApiDeps } from './api/routes';
import type { CardRepository } from './cards/repository';
import type { Config } from './config';
import type { GameService } from './services/gameService';

export interface AppDeps {
  config: Config;
  service: GameService;
  cards: CardRepository;
  ai: AiService;
  now: () => number;
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        callback(null, deps.config.corsOrigins.includes(origin));
      },
      credentials: false,
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: '32kb' }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  const apiDeps: ApiDeps = {
    config: deps.config,
    service: deps.service,
    cards: deps.cards,
    ai: deps.ai,
    now: deps.now,
  };
  app.use('/api', createApiRouter(apiDeps));

  app.use((_req: Request, res: Response) => {
    sendError(res, { code: 'NOT_FOUND', message: 'הנתיב לא נמצא' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const isBodyError =
      typeof error === 'object' && error !== null && 'type' in error;
    if (isBodyError) {
      return sendError(res, {
        code: 'VALIDATION_ERROR',
        message: 'גוף הבקשה לא תקין או גדול מדי',
      });
    }
    if (deps.config.nodeEnv !== 'production') {
      console.error('[api] unhandled error', error);
    }
    sendError(res, { code: 'INTERNAL', message: 'שגיאת שרת פנימית' });
  });

  return app;
}
