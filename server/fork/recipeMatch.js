// Finds recipes in the family's recipe book that use a product.
import { normalizedName } from './shoppingMirror.js';

// Words without numbers and units: "Milk 1L" -> ["milk"].
function words(value) {
  return normalizedName(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 2 && !/\d/.test(word));
}

// The same word, allowing a short plural ending: egg/eggs, tomato/tomatoes.
function sameWord(left, right) {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short === long) return true;
  return short.length >= 3 && long.length - short.length <= 2 && long.startsWith(short);
}

function ingredientText(ingredient) {
  return typeof ingredient === 'string'
    ? ingredient
    : String(ingredient?.name || ingredient?.text || '');
}

export function recipesUsing(productName, recipes, limit = 2) {
  const wanted = words(productName);
  if (!wanted.length) return [];
  return (recipes || [])
    .filter(recipe =>
      (Array.isArray(recipe.ingredients) ? recipe.ingredients : []).some(ingredient => {
        const available = words(ingredientText(ingredient));
        return wanted.every(word => available.some(entry => sameWord(word, entry)));
      })
    )
    .slice(0, limit)
    .map(recipe => ({ id: recipe.id, title: recipe.title || recipe.name || '' }))
    .filter(recipe => recipe.title);
}
