import 'dotenv/config';
import { loadConfig } from './config';
import { createRuntime } from './runtime';

function main(): void {
  const config = loadConfig();
  const runtime = createRuntime({ config });

  runtime.httpServer.listen(config.port, () => {
    console.log(
      `[omlal] API + realtime listening on http://localhost:${config.port} (${config.nodeEnv})`,
    );
    console.log(`[omlal] CORS origins: ${config.corsOrigins.join(', ')}`);
    console.log(`[omlal] deck size: ${runtime.cards.size} cards`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[omlal] ${signal} received, shutting down`);
    try {
      await runtime.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    console.error('[omlal] unhandled rejection', reason);
  });
}

main();
