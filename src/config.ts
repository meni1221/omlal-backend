import { z } from 'zod';
import { RULES } from './game/rules';

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173'),
  AUTH_SECRET: z.string().default('dev-only-change-me-0123456789abcdef'),
  TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24),
  ROUND_SECONDS: z.coerce.number().int().min(10).max(180).default(RULES.roundSeconds),
  RECONNECT_GRACE_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
  ROOM_TTL_MINUTES: z.coerce.number().int().min(5).max(2880).default(180),
  ADMIN_TOKEN: z.string().default('dev-admin-token-change-me'),
  AI_ENABLED: booleanish.default(false),
  AI_BASE_URL: z.string().default(''),
  AI_API_KEY: z.string().default(''),
  AI_MODEL: z.string().default(''),
  AI_ALLOW_PERSIST: booleanish.default(false),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  corsOrigins: string[];
  authSecret: string;
  tokenTtlHours: number;
  roundSeconds: number;
  reconnectGraceMs: number;
  roomTtlMinutes: number;
  adminToken: string;
  aiEnabled: boolean;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  aiAllowPersist: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  version: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const value = parsed.data;

  if (value.NODE_ENV === 'production') {
    const knownSecrets = new Set([
      'dev-only-change-me-0123456789abcdef',
      'dev-admin-token-change-me',
    ]);
    if (!env.AUTH_SECRET || knownSecrets.has(value.AUTH_SECRET)) {
      throw new Error('AUTH_SECRET must be explicitly set to a unique value in production');
    }
    if (!env.ADMIN_TOKEN || knownSecrets.has(value.ADMIN_TOKEN)) {
      throw new Error('ADMIN_TOKEN must be explicitly set to a unique value in production');
    }
    if (value.AUTH_SECRET.length < 32) {
      throw new Error('AUTH_SECRET must be at least 32 characters in production');
    }
    if (value.ADMIN_TOKEN.length < 16) {
      throw new Error('ADMIN_TOKEN must be at least 16 characters in production');
    }
    if (value.CORS_ORIGINS.split(',').some((origin) => /localhost|127\.0\.0\.1/.test(origin))) {
      throw new Error('CORS_ORIGINS must not contain localhost in production');
    }
  }

  return {
    nodeEnv: value.NODE_ENV,
    port: value.PORT,
    corsOrigins: value.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    authSecret: value.AUTH_SECRET,
    tokenTtlHours: value.TOKEN_TTL_HOURS,
    roundSeconds: value.ROUND_SECONDS,
    reconnectGraceMs: value.RECONNECT_GRACE_MS,
    roomTtlMinutes: value.ROOM_TTL_MINUTES,
    adminToken: value.ADMIN_TOKEN,
    aiEnabled: value.AI_ENABLED,
    aiBaseUrl: value.AI_BASE_URL,
    aiApiKey: value.AI_API_KEY,
    aiModel: value.AI_MODEL,
    aiAllowPersist: value.AI_ALLOW_PERSIST,
    logLevel: value.LOG_LEVEL,
    version: '1.0.0',
  };
}
