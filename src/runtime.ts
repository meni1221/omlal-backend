import { createServer, type Server as HttpServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { AiService } from './ai/service';
import { createLocalProvider, createRemoteProvider } from './ai/generator';
import { createApp } from './app';
import { CardRepository, loadDeck } from './cards/repository';
import { loadConfig, type Config } from './config';
import type { Card } from './game/types';
import { attachRealtime } from './realtime/server';
import { GameService } from './services/gameService';

export interface RuntimeOptions {
  config?: Config;
  deck?: Card[];
  now?: () => number;
  cards?: CardRepository;
}

export interface Runtime {
  config: Config;
  app: ReturnType<typeof createApp>;
  httpServer: HttpServer;
  io: SocketServer;
  service: GameService;
  cards: CardRepository;
  close: () => Promise<void>;
}

export function createRuntime(options: RuntimeOptions = {}): Runtime {
  const config = options.config ?? loadConfig();
  const now = options.now ?? (() => Date.now());
  const cards = options.cards ?? new CardRepository(options.deck ?? loadDeck());

  const service = new GameService({
    now,
    cards: cards.source(),
    authSecret: config.authSecret,
    tokenTtlHours: config.tokenTtlHours,
    reconnectGraceMs: config.reconnectGraceMs,
    roomTtlMs: config.roomTtlMinutes * 60_000,
    roundSeconds: config.roundSeconds,
  });

  const provider =
    config.aiEnabled && config.aiBaseUrl
      ? createRemoteProvider({
          baseUrl: config.aiBaseUrl,
          apiKey: config.aiApiKey,
          model: config.aiModel,
          cards,
        })
      : createLocalProvider(cards);

  const ai = new AiService({
    enabled: config.aiEnabled,
    provider,
    cards,
    allowPersist: config.aiAllowPersist,
  });

  const app = createApp({ config, service, cards, ai, now });

  const httpServer = createServer(app);
  const io = new SocketServer(httpServer, {
    cors: { origin: config.corsOrigins, credentials: false },
    serveClient: false,
    maxHttpBufferSize: 32 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000,
  });

  const broadcaster = attachRealtime(io, { service, now });
  service.setEvents(broadcaster);
  service.startSweeper();

  return {
    config,
    app,
    httpServer,
    io,
    service,
    cards,
    close: async () => {
      service.dispose();
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      if (httpServer.listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    },
  };
}
