// The meal plan stores a weekday, a meal and the Monday of its week. Weekday
// and meal names are stored in German; only their labels are translated.
export const MEAL_DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];

export const MEAL_TYPES = [
  { id: 'breakfast', name: 'Frühstück', icon: '🥐' },
  { id: 'lunch', name: 'Mittagessen', icon: '☀️' },
  { id: 'dinner', name: 'Abendessen', icon: '🌙' }
];

/** The stored weekday name and week (its Monday) of a YYYY-MM-DD date. */
export function mealSlotOf(dateKey) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  const index = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - index);
  return { day: MEAL_DAYS[index], weekStart: date.toISOString().slice(0, 10) };
}

/** Meals planned for exactly this date, breakfast first. */
export function mealsOnDate(meals, dateKey) {
  const { day, weekStart } = mealSlotOf(dateKey);
  const order = meal => {
    const index = MEAL_TYPES.findIndex(type => type.name === meal.meal);
    return index < 0 ? MEAL_TYPES.length : index;
  };
  return (meals || [])
    .filter(meal => meal.day === day && meal.weekStart === weekStart && meal.recipe)
    .sort((left, right) => order(left) - order(right));
}

/** The translation key of a stored meal name, or '' for an unknown one. */
export function mealLabelKey(name) {
  const type = MEAL_TYPES.find(entry => entry.name === name);
  return type ? `meals:planner.mealTypes.${type.id}` : '';
}
