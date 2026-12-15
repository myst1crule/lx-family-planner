// Fork: LX stores some category names in German (task areas such as
// "Haushalt", shopping sections such as "Obst & Gemüse", "Vorräte",
// "Verlauf"). These helpers show them in the user's language. The stored
// values stay unchanged, so nothing breaks for German users or upstream data.
import i18next from 'i18next';

const TASK_CATEGORY_KEYS = {
  haushalt: 'household',
  küche: 'kitchen',
  zimmer: 'room',
  schule: 'school',
  haustier: 'pet',
  garten: 'garden'
};

// Order matters: the first match wins.
const SHOPPING_CATEGORY_PATTERNS = [
  ['pantry', /^vorräte$/],
  ['history', /^verlauf$|^zuletzt/],
  ['produce', /obst|gemüse|früchte/],
  ['bakery', /brot|gebäck/],
  ['dairy', /milch|käse|molkerei/],
  ['meatFish', /fleisch|fisch/],
  ['ingredients', /zutaten|gewürz/],
  ['frozen', /fertig|tiefkühl/],
  ['grains', /getreide/],
  ['snacks', /snack|süss|süß/],
  ['drinks', /getränk/],
  ['household', /haushalt/],
  ['care', /pflege|gesundheit|hygiene/],
  ['pets', /tierbedarf|haustier/],
  ['diyGarden', /baumarkt|garten/]
];

function isGermanUi() {
  return String(i18next.language || '').toLowerCase().startsWith('de');
}

export function taskCategoryLabel(value) {
  const text = String(value || '').trim();
  if (!text || isGermanUi()) return text;
  const key = TASK_CATEGORY_KEYS[text.toLocaleLowerCase('de-DE')];
  return key ? i18next.t(`tasks:taskModal.categories.${key}`) : text;
}

export function shoppingCategoryLabel(value) {
  const text = String(value || '').trim();
  if (!text || isGermanUi()) return text;
  const lower = text.toLocaleLowerCase('de-DE');
  if (lower === 'eigene artikel') return i18next.t('shopping:catalog.customCategory');
  const match = SHOPPING_CATEGORY_PATTERNS.find(([, pattern]) => pattern.test(lower));
  return match ? i18next.t(`fork:categories.shopping.${match[0]}`) : text;
}
