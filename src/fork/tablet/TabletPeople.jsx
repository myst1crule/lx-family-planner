// Fork: whose events, tasks and routines this tablet shows: the choice in the
// tablet settings, and a line in the sections while something is left out.
import React from 'react';
import { Filter } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../../context/FamilyContext';
import {
  PEOPLE_KINDS,
  chosenPeople,
  normalizePeople,
  peopleFor,
  togglePerson
} from '../../../shared/tabletPeople.js';
import { tabletModeActive, updateTabletSettings, useTabletSettings } from './tabletStore';
import './tablet.css';

const KINDS_BY_TAB = {
  kitchen: PEOPLE_KINDS,
  calendar: ['events'],
  tasks: ['tasks'],
  'family-life': ['routines']
};

export function TabletPeopleSettings() {
  const { t } = useTranslation('fork');
  const { members } = useFamily();
  const { people } = useTabletSettings();
  return (
    <fieldset>
      <legend>{t('tablet.people.title')}</legend>
      <p className="fork-tablet-note">{t('tablet.people.hint')}</p>
      {PEOPLE_KINDS.map(kind => {
        const chosen = chosenPeople(people, kind, members);
        const chip = (key, label, active, onClick) => (
          <button
            type="button"
            key={key}
            className={`fork-tablet-chip ${active ? 'is-active' : ''}`}
            aria-pressed={active}
            onClick={onClick}
          >{label}</button>
        );
        return (
          <div className="fork-tablet-people" key={kind}>
            <strong>{t(`tablet.people.${kind}`)}</strong>
            <div className="fork-tablet-chips" role="group" aria-label={t(`tablet.people.${kind}`)}>
              {chip('everyone', t('tablet.people.everyone'), !chosen, () =>
                updateTabletSettings({ people: normalizePeople({ ...people, [kind]: null }) }))}
              {peopleFor(kind, members).map(member =>
                chip(member.id, member.name, Boolean(chosen?.includes(member.id)), () =>
                  updateTabletSettings({ people: togglePerson(people, kind, member.id, members) }))
              )}
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

/** Says which people a section is limited to, so an empty list is not misread. */
export default function TabletPeopleNote() {
  const { t } = useTranslation('fork');
  const { activeMember, activeTab, members } = useFamily();
  const settings = useTabletSettings();
  if (!tabletModeActive(settings, activeMember)) return null;
  const parts = (KINDS_BY_TAB[activeTab] || [])
    .map(kind => [kind, chosenPeople(settings.people, kind, members)])
    .filter(([, ids]) => ids)
    .map(([kind, ids]) => {
      const names = members.filter(member => ids.includes(member.id)).map(member => member.name);
      return `${t(`tablet.people.${kind}`)}: ${names.join(', ')}`;
    });
  if (!parts.length) return null;
  return (
    <p className="fork-tablet-people-note">
      <Filter size={15} aria-hidden="true" /> {t('tablet.people.only')} {parts.join(' · ')}
    </p>
  );
}
