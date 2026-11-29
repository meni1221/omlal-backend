import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CATEGORIES } from '../game/rules';
import type { Card, CardSource, PublicCard } from '../game/types';
import { toPublicCard } from '../game/sanitize';

export const cardSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(3).max(280),
  category: z.string().min(1).max(40),
  misery: z.number().int().min(1).max(100),
});

export const deckSchema = z.array(cardSchema);

export type CardRecord = z.infer<typeof cardSchema>;

export const DEFAULT_DECK_PATH = join(__dirname, '..', 'data', 'cards.json');

export function loadDeck(filePath: string = DEFAULT_DECK_PATH): Card[] {
  const raw = readFileSync(filePath, 'utf8');
  const parsed = deckSchema.parse(JSON.parse(raw));
  return parsed;
}

/** Deterministic-ish random card source; `rng` is injectable for tests. */
export function createCardSource(
  deck: Card[],
  rng: () => number = Math.random,
): CardSource {
  return {
    draw(excludeIds: string[]): Card | null {
      const excluded = new Set(excludeIds);
      const pool = deck.filter((card) => !excluded.has(card.id));
      if (pool.length === 0) return null;
      const index = Math.floor(rng() * pool.length) % pool.length;
      return pool[index] ?? null;
    },
  };
}

export class CardRepository {
  private readonly byId: Map<string, Card>;

  constructor(readonly deck: Card[]) {
    this.byId = new Map(deck.map((card) => [card.id, card]));
  }

  get size(): number {
    return this.deck.length;
  }

  find(id: string): Card | undefined {
    return this.byId.get(id);
  }

  /** Adds generated cards to both the deck and the lookup index. */
  addCards(cards: Card[]): void {
    this.deck.push(...cards);
    for (const card of cards) this.byId.set(card.id, card);
  }

  categories(): string[] {
    const present = new Set(this.deck.map((card) => card.category));
    const ordered = CATEGORIES.filter((c) => present.has(c));
    const extra = [...present].filter((c) => !(CATEGORIES as readonly string[]).includes(c));
    return [...ordered, ...extra.sort((a, b) => a.localeCompare(b, 'he'))];
  }

  /** Public listing: structurally strips `misery`. */
  page(options: {
    limit: number;
    offset: number;
    category?: string;
  }): { items: PublicCard[]; total: number } {
    const filtered = options.category
      ? this.deck.filter((card) => card.category === options.category)
      : this.deck;
    const items = filtered
      .slice(options.offset, options.offset + options.limit)
      .map(toPublicCard);
    return { items, total: filtered.length };
  }

  source(rng?: () => number): CardSource {
    return createCardSource(this.deck, rng);
  }

  hasText(text: string): boolean {
    const normalized = normalizeCardText(text);
    return this.deck.some((card) => normalizeCardText(card.text) === normalized);
  }
}

export function normalizeCardText(text: string): string {
  return text
    .replace(/[\u0591-\u05C7]/g, '') // niqqud / cantillation
    .replace(/[״"'`׳]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}
