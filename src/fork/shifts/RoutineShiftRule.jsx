// Fork: lets a routine follow its owner's shifts instead of weekdays.
import React from 'react';
import { BriefcaseBusiness } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import './shifts.css';

const LEADS = [0, 30, 45, 60, 90, 120, 180];

export default function RoutineShiftRule({ rule, types, onChange }) {
  const { t } = useTranslation('fork');
  const toggle = id => onChange({
    ...rule,
    on: rule.on.includes(id) ? rule.on.filter(entry => entry !== id) : [...rule.on, id]
  });
  const anyWork = rule?.on.includes('work');
  const chips = [
    ['work', t('shifts.anyWork')],
    ...(anyWork ? [] : types.map(type => [type.id, type.name])),
    ['off', t('shifts.off')]
  ];
  return (
    <div className="routine-shift-rule">
      <label className="shift-toggle">
        <input
          type="checkbox"
          checked={Boolean(rule)}
          onChange={event => onChange(event.target.checked ? { on: ['work'], from: '', until: '', lead: 0 } : null)}
        />
        <BriefcaseBusiness size={15} /> {t('shifts.follow')}
      </label>
      {rule && (
        <>
          <div className="shift-chips" role="group" aria-label={t('shifts.followOn')}>
            {chips.map(([id, label]) => (
              <button
                type="button"
                key={id}
                className={rule.on.includes(id) ? 'active' : ''}
                aria-pressed={rule.on.includes(id)}
                onClick={() => toggle(id)}
              >{label}</button>
            ))}
          </div>
          <div className="shift-times">
            <span>{t('shifts.startsBetween')}</span>
            <input type="time" value={rule.from} aria-label={t('shifts.startsFrom')}
              onChange={event => onChange({ ...rule, from: event.target.value })} />
            <span aria-hidden="true">–</span>
            <input type="time" value={rule.until} aria-label={t('shifts.startsUntil')}
              onChange={event => onChange({ ...rule, until: event.target.value })} />
          </div>
          <label className="shift-times">
            <span>{t('shifts.lead')}</span>
            <select value={rule.lead} onChange={event => onChange({ ...rule, lead: Number(event.target.value) })}>
              {[...new Set([...LEADS, rule.lead])].sort((a, b) => a - b).map(minutes => (
                <option key={minutes} value={minutes}>
                  {minutes ? t('shifts.leadMinutes', { minutes }) : t('shifts.leadNone')}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    </div>
  );
}
