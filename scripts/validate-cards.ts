import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeCardText } from '../src/cards/repository';
import { CATEGORIES } from '../src/game/rules';

interface CardRecord {
  id: string;
  text: string;
  category: string;
  misery: number;
}

const deckPath = join(__dirname, '..', 'src', 'data', 'cards.json');
const deck = JSON.parse(readFileSync(deckPath, 'utf8')) as CardRecord[];

const problems: string[] = [];
const ids = new Set<string>();
const texts = new Set<string>();
const deciles = Array.from({ length: 10 }, () => 0);
const categoryCounts = new Map<string, number>();

for (const [index, card] of deck.entries()) {
  const where = `#${index + 1} (${card.id ?? 'no-id'})`;
  if (typeof card.id !== 'string' || card.id.length === 0) problems.push(`${where}: missing id`);
  if (ids.has(card.id)) problems.push(`${where}: duplicate id ${card.id}`);
  ids.add(card.id);

  if (typeof card.text !== 'string') {
    problems.push(`${where}: missing text`);
    continue;
  }
  const normalized = normalizeCardText(card.text);
  if (texts.has(normalized)) problems.push(`${where}: duplicate text`);
  texts.add(normalized);

  if (card.text.trim().length < 12) problems.push(`${where}: text shorter than 12 chars`);
  if (card.text.length > 160) problems.push(`${where}: text longer than 160 chars`);

  if (!(CATEGORIES as readonly string[]).includes(card.category)) {
    problems.push(`${where}: unknown category ${card.category}`);
  } else {
    categoryCounts.set(card.category, (categoryCounts.get(card.category) ?? 0) + 1);
  }

  if (!Number.isInteger(card.misery) || card.misery < 1 || card.misery > 100) {
    problems.push(`${where}: misery out of range (${card.misery})`);
  } else {
    deciles[Math.min(9, Math.floor((card.misery - 1) / 10))]! += 1;
  }
}

if (deck.length < 250) problems.push(`deck has ${deck.length} cards, need at least 250`);
for (const [index, count] of deciles.entries()) {
  if (count < 8) problems.push(`decile ${index * 10 + 1}-${index * 10 + 10} has only ${count} cards`);
}

const mean = deck.reduce((sum, card) => sum + card.misery, 0) / Math.max(1, deck.length);

console.log(`cards: ${deck.length}`);
console.log(`mean misery: ${mean.toFixed(1)}`);
console.log(
  `deciles: ${deciles.map((count, index) => `${index * 10 + 1}-${index * 10 + 10}:${count}`).join('  ')}`,
);
console.log(
  `categories: ${[...categoryCounts.entries()]
    .map(([name, count]) => `${name}:${count}`)
    .join('  ')}`,
);

if (problems.length > 0) {
  console.error(`\nFAILED with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}

console.log('\nDeck validation passed.');
