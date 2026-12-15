// Fork: when a routine applies (weekdays, single dates) and when to remind.
// Used in the routine form and on every routine card.
import React, { useEffect, useState } from 'react';
import { BellRing, CalendarRange } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDate, getWeekdayNames } from '../../utils/formatting';
import {
  normalizeRoutineWeekdays,
  routineAppliesOn,
  routineDateKeys,
  toggleRoutineDate
} from '../../../shared/routineSchedule.js';
import { shiftDaysFor } from '../../../shared/shifts.js';
import RoutineShiftRule from '../shifts/RoutineShiftRule';
import { useShifts } from '../shifts/shiftStore';
import './daily.css';

const PLAN_DAYS = 14;

/**
 * `onChange(changes)` may return a promise; null means "not saved". A local
 * draft keeps quick taps in a row from overwriting each other.
 */
export default function RoutineSchedule({ routine, memberId = routine.memberId, onChange }) {
  const { t } = useTranslation('fork');
  const saved = {
    weekdays: normalizeRoutineWeekdays(routine.weekdays),
    dateOverrides: routine.dateOverrides || {},
    shiftRule: routine.shiftRule || null
  };
  const savedKey = JSON.stringify(saved);
  const savedTime = routine.reminderTime || '';
  const [savedDraft, setDraft] = useState(saved);
  const { types, shifts } = useShifts(memberId);
  const draft = { ...savedDraft, shiftDays: shiftDaysFor(savedDraft.shiftRule, shifts) };
  const [time, setTime] = useState(savedTime);
  useEffect(() => setDraft(saved), [savedKey]);
  useEffect(() => setTime(savedTime), [savedTime]);
  const shortNames = getWeekdayNames('short', false);
  const longNames = getWeekdayNames('long', false);

  const apply = async changes => {
    setDraft({ ...savedDraft, ...changes });
    if ((await onChange(changes)) === null) setDraft(saved);
  };
  const toggleWeekday = day => apply({
    weekdays: normalizeRoutineWeekdays(
      draft.weekdays.includes(day)
        ? draft.weekdays.filter(entry => entry !== day)
        : [...draft.weekdays, day]
    )
  });
  const saveTime = async () => {
    if (time === savedTime) return;
    if ((await onChange({ reminderTime: time })) === null) setTime(savedTime);
  };

  return (
    <div className="routine-schedule">
      {(draft.shiftRule || types.length > 0 || shifts.length > 0) && (
        <RoutineShiftRule rule={draft.shiftRule} types={types} onChange={shiftRule => apply({ shiftRule })} />
      )}
      {!draft.shiftRule && <div className="routine-weekdays" role="group" aria-label={t('routines.weekdays')}>
        {[1, 2, 3, 4, 5, 6, 0].map(day => {
          const active = draft.weekdays.includes(day);
          return (
            <button
              type="button"
              key={day}
              className={active ? 'active' : ''}
              aria-pressed={active}
              aria-label={longNames[day]}
              onClick={() => toggleWeekday(day)}
            >{shortNames[day]}</button>
          );
        })}
      </div>}
      <details className="routine-plan" open={!draft.shiftRule && draft.weekdays.length === 0}>
        <summary><CalendarRange size={15} /> {t('routines.plan')}</summary>
        <p>{t(draft.shiftRule || draft.weekdays.length ? 'routines.planHint' : 'routines.planOnlyHint')}</p>
        <div className="routine-dates" role="group" aria-label={t('routines.plan')}>
          {routineDateKeys(PLAN_DAYS).map(key => {
            const active = routineAppliesOn(draft, key);
            const date = new Date(`${key}T12:00:00`);
            return (
              <button
                type="button"
                key={key}
                data-date={key}
                className={active ? 'active' : ''}
                aria-pressed={active}
                aria-label={formatDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}
                onClick={() => apply({ dateOverrides: toggleRoutineDate(draft, key) })}
              >
                <small>{shortNames[date.getDay()]}</small>
                <strong>{date.getDate()}</strong>
              </button>
            );
          })}
        </div>
      </details>
      <label className="routine-reminder">
        <span><BellRing size={15} /> {t('routines.reminder')}</span>
        <input
          type="time"
          value={time}
          onChange={event => setTime(event.target.value)}
          onBlur={saveTime}
        />
      </label>
    </div>
  );
}
