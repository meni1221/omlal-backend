import type { Config } from '../src/config';
import type { Card } from '../src/game/types';

export const testDeck: Card[] = Array.from({ length: 40 }, (_, index) => ({
  id: `t${index + 1}`,
  text: `תרחיש בדיקה מספר ${index + 1} שקרה בדיוק היום`,
  category: 'עבודה',
  misery: (index % 10) * 10 + 5,
}));

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: 'test',
    port: 0,
    corsOrigins: ['http://localhost:5173'],
    authSecret: 'test-secret-0123456789abcdef0123456789',
    tokenTtlHours: 1,
    roundSeconds: 45,
    reconnectGraceMs: 400,
    roomTtlMinutes: 180,
    adminToken: 'test-admin-token',
    aiEnabled: false,
    aiBaseUrl: '',
    aiApiKey: '',
    aiModel: '',
    aiAllowPersist: false,
    logLevel: 'silent',
    version: '1.0.0-test',
    ...overrides,
  };
}

export function sequentialSource(cards: Card[]) {
  let index = 0;
  return {
    draw(): Card | null {
      const card = cards[index] ?? null;
      index += 1;
      return card;
    },
  };
}
