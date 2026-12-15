// Fork: food from Grocy that should be eaten soon, with matching recipes from
// the family's own recipe book.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../utils/formatting';
import { forkRequest } from '../forkApi';
import './daily.css';

const REFRESH_MS = 15 * 60_000;
const MAX_ITEMS = 6;
const NOT_CONNECTED = { connected: false, items: [], error: '' };

export function useGrocyUseSoon(enabled = true) {
  const [state, setState] = useState(NOT_CONNECTED);
  useEffect(() => {
    if (!enabled) {
      setState(NOT_CONNECTED);
      return undefined;
    }
    let stopped = false;
    const load = () =>
      forkRequest('/api/fork/grocy/use-soon')
        .then(data => {
          if (!stopped) setState({ connected: data.connected, items: data.items || [], error: '' });
        })
        .catch(error => {
          // Keep showing the last answer; only a connected Grocy can fail.
          if (!stopped) setState(previous => ({ ...previous, error: error.message }));
        });
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [enabled]);
  return state;
}

export default function UseSoonTile({ state, today, onOpenRecipes }) {
  const { t } = useTranslation('fork');
  if (state.error && !state.items.length) return <p className="daily-empty">{state.error}</p>;
  if (!state.items.length) return <p className="daily-empty">{t('useSoon.empty')}</p>;
  return (
    <ul className="use-soon-tile">
      {state.items.slice(0, MAX_ITEMS).map(item => {
        const date = formatDate(`${item.date}T12:00:00`, { weekday: 'short', day: 'numeric', month: 'short' });
        const overdue = item.date < today;
        return (
          <li key={item.id} className={overdue ? 'is-overdue' : ''}>
            <span>
              <strong>{item.name}</strong>
              {item.amount && item.amount !== '1' && <small> × {item.amount}</small>}
            </span>
            <time dateTime={item.date}>
              {item.date === today
                ? t('useSoon.today')
                : t(overdue ? 'useSoon.overdue' : 'useSoon.until', { date })}
            </time>
            {item.recipes.map(recipe => (
              <button type="button" key={recipe.id} onClick={onOpenRecipes}>🍳 {recipe.title}</button>
            ))}
          </li>
        );
      })}
      {state.items.length > MAX_ITEMS && (
        <li className="use-soon-more">{t('useSoon.more', { number: state.items.length - MAX_ITEMS })}</li>
      )}
    </ul>
  );
}
