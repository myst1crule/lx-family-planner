// Fork: today's routines as dashboard tile content. Tapping a step ticks it
// off, tapping it again takes that back.
import React from 'react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { routineAppliesOn, routineProgress } from '../../../shared/routineSchedule.js';
import './daily.css';

const TIMES_OF_DAY = ['morning', 'afternoon', 'evening'];

/** Today's routines: open ones first, then by time of day. */
export function routinesForToday(routines, today) {
  const rank = routine =>
    (routineProgress(routine, today).complete ? 10 : 0) +
    Math.max(0, TIMES_OF_DAY.indexOf(routine.timeOfDay));
  return (routines || [])
    .filter(routine => routine.active !== false && routineAppliesOn(routine, today))
    .sort((left, right) => rank(left) - rank(right));
}

export default function RoutineTile({ routines, members, today, onToggle }) {
  const { t } = useTranslation('fork');
  if (!routines.length) return <p className="daily-empty">{t('routines.noneToday')}</p>;
  return (
    <div className="routine-tile">
      {routines.map(routine => {
        const completed = new Set(routine.completions?.[today] || []);
        const progress = routineProgress(routine, today);
        const owner = members?.find(member => member.id === routine.memberId);
        return (
          <section key={routine.id} className={progress.complete ? 'is-complete' : ''}>
            <header>
              <strong>{routine.icon} {routine.title}</strong>
              <small>{owner && `${owner.name} · `}{progress.done}/{progress.total}</small>
            </header>
            <div>
              {routine.steps?.map(step => (
                <button
                  type="button"
                  key={step.id}
                  className={completed.has(step.id) ? 'done' : ''}
                  aria-pressed={completed.has(step.id)}
                  onClick={() => onToggle(routine.id, step.id, today)}
                >
                  <i aria-hidden="true">{completed.has(step.id) && <Check size={14} />}</i>
                  {step.title}
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
