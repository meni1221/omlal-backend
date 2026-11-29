import type { CardRepository } from '../cards/repository';
import type { Result, RevealedCard } from '../game/types';
import { fail, ok } from '../game/types';
import type { AiProvider } from './generator';

export interface AiServiceOptions {
  enabled: boolean;
  provider: AiProvider;
  cards: CardRepository;
  allowPersist: boolean;
}

export interface AiGenerationResult {
  provider: string;
  persisted: boolean;
  items: RevealedCard[];
}

export class AiService {
  constructor(private readonly options: AiServiceOptions) {}

  get enabled(): boolean {
    return this.options.enabled;
  }

  async generate(input: {
    count: number;
    category?: string;
    theme?: string;
    persist?: boolean;
  }): Promise<Result<AiGenerationResult>> {
    if (!this.options.enabled) {
      return fail('AI_DISABLED', 'יצירת קלפים חכמה כבויה בשרת');
    }

    let items: RevealedCard[];
    try {
      items = await this.options.provider.generate({
        count: input.count,
        category: input.category,
        theme: input.theme,
      });
    } catch (error) {
      return fail('UPSTREAM_ERROR', 'ספק ה-AI לא החזיר תוצאה תקינה', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    }

    if (items.length === 0) {
      return fail('UPSTREAM_ERROR', 'לא נוצרו קלפים חדשים, נסו שוב');
    }

    let persisted = false;
    if (input.persist === true && this.options.allowPersist) {
      this.options.cards.deck.push(...items);
      persisted = true;
    }

    return ok({
      provider: this.options.provider.name,
      persisted,
      items: items.slice(0, input.count),
    });
  }
}
