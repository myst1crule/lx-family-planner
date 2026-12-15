// Fork: plan work shifts by tapping days. Pick a shift first, then the days.
import React, { useState } from 'react';
import { BriefcaseBusiness, ChevronLeft, ChevronRight, Eraser, Pencil, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../../context/FamilyContext';
import { formatDate, getWeekdayNames } from '../../utils/formatting';
import { shiftWeekStart, weekStartFor } from '../../utils/mealPlanWeek.js';
import { routineDateKey, routineDateKeys } from '../../../shared/routineSchedule.js';
import { planShiftDays, saveShiftTypes, useShifts } from './shiftStore';
import './shifts.css';

const WEEKS = 4;
const NEW_TYPE = { id: '', name: '', start: '06:00', end: '14:00' };

export default function ShiftPlanner({ member }) {
  const { t } = useTranslation('fork');
  const { showToast } = useFamily();
  const { types, shifts, loaded } = useShifts(member.id);
  const [open, setOpen] = useState(null); // null: open once something is planned
  const [from, setFrom] = useState(() => weekStartFor());
  const [picked, setPicked] = useState('');
  const [times, setTimes] = useState({ start: '09:00', end: '17:00' });
  const [form, setForm] = useState(null);
  const today = routineDateKey();
  const brush = picked || types[0]?.id || 'times';
  const isOpen = open ?? (types.length > 0 || shifts.length > 0);
  const weekdays = getWeekdayNames('short', false);
  const days = routineDateKeys(WEEKS * 7, new Date(`${from}T12:00:00`));

  const attempt = async work => {
    try {
      await work();
      return true;
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
      return false;
    }
  };

  const tap = (date, shift) => {
    let day = { date, type: brush };
    if (brush === 'off') day = { date, off: true };
    if (brush === 'times') day = { date, ...times };
    const type = types.find(entry => entry.id === brush);
    const unchanged = shift && (
      brush === 'off'
        ? shift.off
        : !shift.off && shift.type === (type?.id || '') &&
          shift.start === (type || times).start && shift.end === (type || times).end
    );
    // A second tap with the same shift takes it away again.
    if (brush === 'clear' || unchanged) day = { date, clear: true };
    if (day.clear && !shift) return;
    void attempt(() => planShiftDays(member.id, [day]));
  };

  const saveType = async event => {
    event.preventDefault();
    const next = form.id
      ? types.map(type => (type.id === form.id ? form : type))
      : [...types, form];
    if (await attempt(() => saveShiftTypes(member.id, next))) setForm(null);
  };
  const removeType = async () => {
    const next = types.filter(type => type.id !== form.id);
    if (await attempt(() => saveShiftTypes(member.id, next))) {
      setForm(null);
      setPicked('');
    }
  };

  const chip = (id, label, icon = null) => (
    <button
      type="button"
      key={id}
      className={brush === id ? 'active' : ''}
      aria-pressed={brush === id}
      onClick={() => { setPicked(id); setForm(null); }}
    >{icon}{label}</button>
  );
  const timeFields = (value, change) => (
    <>
      <input type="time" required value={value.start} aria-label={t('shifts.start')}
        onChange={event => change({ ...value, start: event.target.value })} />
      <span aria-hidden="true">–</span>
      <input type="time" required value={value.end} aria-label={t('shifts.end')}
        onChange={event => change({ ...value, end: event.target.value })} />
    </>
  );
  const pickedType = types.find(type => type.id === brush);

  if (!loaded) return null;
  return (
    <details className="shift-planner" open={isOpen}>
      <summary onClick={event => { event.preventDefault(); setOpen(!isOpen); }}>
        <BriefcaseBusiness size={17} /> {t('shifts.title')}
      </summary>
      <p>{t('shifts.hint')}</p>
      <div className="shift-chips" role="group" aria-label={t('shifts.pick')}>
        {types.map(type => chip(type.id, (
          <span>{type.name} <small>{type.start}–{type.end}</small></span>
        )))}
        {chip('times', t('shifts.otherTimes'))}
        {chip('off', t('shifts.off'))}
        {chip('clear', t('shifts.clear'), <Eraser size={14} />)}
        {pickedType && !form && (
          <button type="button" className="shift-plain" onClick={() => setForm(pickedType)}>
            <Pencil size={14} /> {t('shifts.editType', { name: pickedType.name })}
          </button>
        )}
        {!form && (
          <button type="button" className="shift-plain" onClick={() => setForm(NEW_TYPE)}>
            <Plus size={14} /> {t('shifts.newType')}
          </button>
        )}
      </div>
      {brush === 'times' && !form && <div className="shift-times">{timeFields(times, setTimes)}</div>}
      {form && (
        <form className="shift-times" onSubmit={saveType}>
          <input
            value={form.name}
            maxLength={40}
            required
            placeholder={t('shifts.namePlaceholder')}
            aria-label={t('shifts.name')}
            onChange={event => setForm({ ...form, name: event.target.value })}
          />
          {timeFields(form, setForm)}
          <button className="shift-save">{t('shifts.save')}</button>
          {form.id && <button type="button" onClick={removeType}>{t('shifts.removeType')}</button>}
          <button type="button" onClick={() => setForm(null)}>{t('shifts.cancel')}</button>
        </form>
      )}

      <div className="shift-range">
        <button type="button" aria-label={t('shifts.earlier')} onClick={() => setFrom(shiftWeekStart(from, -WEEKS))}>
          <ChevronLeft size={17} />
        </button>
        <strong>
          {formatDate(new Date(`${days[0]}T12:00:00`), { day: 'numeric', month: 'short' })}
          {' – '}
          {formatDate(new Date(`${days.at(-1)}T12:00:00`), { day: 'numeric', month: 'short', year: 'numeric' })}
        </strong>
        <button type="button" aria-label={t('shifts.later')} onClick={() => setFrom(shiftWeekStart(from, WEEKS))}>
          <ChevronRight size={17} />
        </button>
      </div>
      <div className="shift-days">
        {[1, 2, 3, 4, 5, 6, 0].map(day => <small key={day} aria-hidden="true">{weekdays[day]}</small>)}
        {days.map(key => {
          const shift = shifts.find(entry => entry.date === key);
          const label = shift ? (shift.off ? t('shifts.off') : shift.type ? shift.title : '') : '';
          const hours = shift && !shift.off ? `${shift.start}–${shift.end}` : '';
          return (
            <button
              type="button"
              key={key}
              data-date={key}
              className={[
                shift ? (shift.off ? 'is-off' : 'is-work') : '',
                key === today ? 'is-today' : '',
                key < today ? 'is-past' : ''
              ].join(' ')}
              aria-label={[
                formatDate(new Date(`${key}T12:00:00`), { weekday: 'long', day: 'numeric', month: 'long' }),
                label, hours
              ].filter(Boolean).join(', ')}
              onClick={() => tap(key, shift)}
            >
              <strong>{Number(key.slice(8))}</strong>
              {label && <span>{label}</span>}
              {hours && <small>{shift.start}<wbr />–{shift.end}</small>}
            </button>
          );
        })}
      </div>
    </details>
  );
}
