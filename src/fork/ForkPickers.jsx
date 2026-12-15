import React from 'react';
import { useTranslation } from 'react-i18next';
import { EVENT_GROUPS, formatDateTime, groupPattern } from './forkApi';

/** Chips that choose which automation events to send. An empty choice means all. */
export function EventPicker({ value, onChange, disabled = false }) {
  const { t } = useTranslation('fork');
  const patterns = Array.isArray(value) && value.length ? value : ['*'];
  const all = patterns.includes('*');
  const known = new Set(EVENT_GROUPS.map(groupPattern));
  const extra = patterns.filter(pattern => pattern !== '*' && !known.has(pattern));

  const toggle = pattern => {
    if (all) return onChange([pattern]);
    const next = patterns.includes(pattern)
      ? patterns.filter(item => item !== pattern)
      : [...patterns, pattern];
    onChange(next.length ? next : ['*']);
  };

  return (
    <div className="fork-chips" role="group" aria-label={t('events.label')}>
      <button
        type="button"
        className={all ? 'active' : ''}
        aria-pressed={all}
        disabled={disabled}
        onClick={() => onChange(['*'])}
      >
        {t('events.all')}
      </button>
      {EVENT_GROUPS.map(group => {
        const pattern = groupPattern(group);
        const active = !all && patterns.includes(pattern);
        return (
          <button
            type="button"
            key={group}
            className={active ? 'active' : ''}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => toggle(pattern)}
          >
            {t(`events.groups.${group}`)}
          </button>
        );
      })}
      {extra.map(pattern => (
        <button
          type="button"
          key={pattern}
          className="active"
          aria-pressed
          disabled={disabled}
          onClick={() => toggle(pattern)}
        >
          <code>{pattern}</code>
        </button>
      ))}
    </div>
  );
}

/** Chips that choose family members. An empty choice means everyone. */
export function MemberPicker({ members, value, onChange, disabled = false }) {
  const { t } = useTranslation('fork');
  const selected = Array.isArray(value) ? value : [];
  const toggle = id =>
    onChange(selected.includes(id)
      ? selected.filter(item => item !== id)
      : [...selected, id]);
  return (
    <div className="fork-chips" role="group" aria-label={t('common.members')}>
      <button
        type="button"
        className={!selected.length ? 'active' : ''}
        aria-pressed={!selected.length}
        disabled={disabled}
        onClick={() => onChange([])}
      >
        {t('common.everyone')}
      </button>
      {members.map(member => {
        const active = selected.includes(member.id);
        return (
          <button
            type="button"
            key={member.id}
            className={active ? 'active' : ''}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => toggle(member.id)}
          >
            {member.name}
          </button>
        );
      })}
    </div>
  );
}

/** Last sync time, error and counts, shared by the Todoist and Google panels. */
export function SyncSummary({ status, language }) {
  const { t } = useTranslation('fork');
  const stats = status?.lastStats;
  const when = formatDateTime(status?.lastSyncAt, language) || t('common.never');
  return (
    <div className="fork-sync-summary">
      <span>
        <strong>{t('common.lastSync')}</strong> {when}
      </span>
      {stats && (
        <span>
          {t('common.stats', {
            imported: (stats.imported || 0) + (stats.linked || 0),
            exported: stats.exported || 0,
            updated: (stats.updatedLocal || 0) + (stats.updatedRemote || 0),
            deleted: (stats.deletedLocal || 0) + (stats.deletedRemote || 0)
          })}
        </span>
      )}
      {status?.lastError && (
        <span className="fork-error-text">
          <strong>{t('common.lastError')}</strong> {status.lastError}
        </span>
      )}
    </div>
  );
}
