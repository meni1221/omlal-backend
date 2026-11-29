import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CATEGORIES } from '../game/rules';
import type { RevealedCard } from '../game/types';
import { normalizeCardText, type CardRepository } from '../cards/repository';

export interface AiRequest {
  count: number;
  category?: string;
  theme?: string;
}

export interface AiProvider {
  readonly name: string;
  generate(request: AiRequest): Promise<RevealedCard[]>;
}

const SETUPS = [
  'קבעת פגישה עם הבוס בשמונה בבוקר',
  'הזמנת מקום במסעדה לארבעה אנשים',
  'הגעת לראיון עבודה אחרי שנה של חיפושים',
  'סגרת חופשה משפחתית אחרי חודשים של תכנון',
  'החלפת את הטלפון אחרי שהמסך נשבר',
  'שילמת מראש על קורס מקוון',
  'תיאמת עם השכן את מועד השיפוץ',
  'קנית כרטיסים למשחק של הקבוצה',
  'סידרת את הארון לפי צבעים',
  'התחלת דיאטה חדשה ביום ראשון',
  'שלחת קורות חיים לעשרה מקומות',
  'הזמנת מתנה לחתונה של החבר',
  'תכננת יום כיף עם הילדים',
  'החלפת ספק אינטרנט כדי לחסוך',
  'עברת דירה בפעם השלישית בשנה',
  'הזמנת מונית לשדה התעופה',
  'רשמת את הילד לחוג שחייה',
  'ארגנת מסיבת הפתעה לאמא',
  'התחלת פרויקט חדש בעבודה',
  'תיקנת את הכיור לבד',
  'קבעת תור לרופא שיניים',
  'החלטת לחסוך כסף החודש',
  'התנדבת לארגן את הפיקניק השנתי',
  'פתחת חשבון בנק דיגיטלי',
];

const TWISTS = [
  'אבל הרכבת נתקעה בין תחנות',
  'ומתברר שהכתובת בכלל לא נכונה',
  'והטלפון נכבה בדיוק ברגע המכריע',
  'אבל המערכת קרסה בבוקר',
  'ומישהו אחר כבר תפס את המקום',
  'אבל ירד גשם בלי הפסקה',
  'והמזגן החליט לשבוק חיים',
  'אבל כל הקופונים פגו אתמול',
  'ומסתבר שיש חוזה שלא קראת',
  'אבל השכנים עשו רעש כל הלילה',
  'והאינטרנט נפל לשש שעות',
  'אבל המשלוח הגיע לכתובת הישנה',
  'ומתברר שהתשלום לא עבר',
  'אבל הבטריה של הרכב התרוקנה',
  'ומה שראית במפה היה שביל חסום',
  'אבל המנהל החליט לשנות את התוכנית',
  'והכל התגלה בשידור חי',
  'אבל הטופס דרש חתימה של עורך דין',
  'ומכונת הקפה החליטה להתפוצץ',
  'אבל קבוצת הווטסאפ התפוצצה בהודעות',
  'ומתברר שזה בדיוק היום שבו הכל סגור',
  'אבל כרטיס האשראי נחסם',
  'והמעלית נתקעה בין הקומות',
  'אבל התור נדחה בחצי שנה',
];

const CONSEQUENCES = [
  'ואף אחד לא עונה לטלפון',
  'ואתה נשאר עם כל האחריות',
  'והכל קורה מול כל המשפחה',
  'וזה עולה בדיוק פי שלושה מהמתוכנן',
  'ואף אחד לא מאמין לך',
  'ואתה מגלה את זה רק בדיעבד',
  'ויש עוד שלוש שעות של המתנה',
  'וכל זה יום לפני החופשה',
  'ואתה צריך להסביר את זה בכתב',
  'והמנהל מבקש עדכון כל חצי שעה',
  'וזה קורה שוב למחרת',
  'ואף אחד לא מוכן לעזור',
  'ואתה כבר בלי סוללה',
  'והקבוצה כולה רואה',
  'וזה מתועד בתמונות',
  'ואתה צריך להתחיל מהתחלה',
  'וכל הטלפונים מתחילים לצלצל',
  'וזה נמשך עד סוף השבוע',
  'ואתה מגלה שאין דרך חזרה',
  'וזה קורה בדיוק כשהכל היה מושלם',
];

function pick<T>(items: T[], seed: number): T {
  return items[seed % items.length]!;
}

function hashToInt(text: string): number {
  return createHash('sha256').update(text).digest().readUInt32BE(0);
}

/**
 * Deterministic, offline Hebrew generator. It composes original scenarios from
 * three curated clause banks, so the endpoint works with no external provider
 * and never copies existing commercial content.
 */
export function createLocalProvider(cards: CardRepository): AiProvider {
  return {
    name: 'local',
    async generate(request: AiRequest): Promise<RevealedCard[]> {
      const results: RevealedCard[] = [];
      const seen = new Set<string>();
      let attempt = 0;

      while (results.length < request.count && attempt < request.count * 40) {
        const seed = hashToInt(`${request.theme ?? ''}|${request.category ?? ''}|${attempt}`);
        const text = `${pick(SETUPS, seed)} , ${pick(TWISTS, seed >> 3)} , ${pick(
          CONSEQUENCES,
          seed >> 7,
        )}`
          .replace(/\s+,/g, ',')
          .replace(/,\s+/g, ', ');
        attempt += 1;

        const normalized = normalizeCardText(text);
        if (seen.has(normalized) || cards.hasText(text)) continue;
        seen.add(normalized);

        const category =
          request.category && (CATEGORIES as readonly string[]).includes(request.category)
            ? request.category
            : pick([...CATEGORIES], seed >> 11);

        results.push({
          id: `ai_${hashToInt(text).toString(16)}`,
          text,
          category,
          misery: (hashToInt(`${text}#m`) % 100) + 1,
        });
      }
      return results;
    },
  };
}

const remoteResponseSchema = z.object({
  cards: z
    .array(
      z.object({
        text: z.string().min(10).max(200),
        category: z.string(),
        misery: z.number().int().min(1).max(100),
      }),
    )
    .min(1),
});

/** Optional OpenAI-compatible provider; only used when AI_BASE_URL is set. */
export function createRemoteProvider(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  cards: CardRepository;
}): AiProvider {
  return {
    name: 'remote',
    async generate(request: AiRequest): Promise<RevealedCard[]> {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetch(`${options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({
            model: options.model,
            temperature: 0.9,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content:
                  'אתה כותב קלפים למשחק מסיבות ישראלי. החזר JSON בלבד בפורמט {"cards":[{"text":"...","category":"...","misery":1-100}]}. תוכן מקורי, שנון ומשפחתי, בעברית.',
              },
              {
                role: 'user',
                content: `צור ${request.count} קלפים. קטגוריה: ${
                  request.category ?? 'כל קטגוריה מהרשימה'
                }. נושא: ${request.theme ?? 'חיי היום יום'}.`,
              },
            ],
          }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`upstream ${response.status}`);
        const payload = remoteResponseSchema.parse(await response.json());
        return payload.cards
          .filter((card) => !options.cards.hasText(card.text))
          .map((card) => ({
            id: `ai_${hashToInt(card.text).toString(16)}`,
            text: card.text,
            category: (CATEGORIES as readonly string[]).includes(card.category)
              ? card.category
              : 'חברה',
            misery: card.misery,
          }));
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
