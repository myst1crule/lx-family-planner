import React, { useEffect, useState } from 'react';
import { Check, Home, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import { EventPicker } from './ForkPickers';
import { forkRequest, formatDateTime } from './forkApi';

const DEFAULTS = {
  enabled: true,
  entityPrefix: 'lx_family',
  publishSensors: true,
  fireEvents: true,
  eventTypes: ['*']
};

export default function HomeAssistantBridgePanel() {
  const { t, i18n } = useTranslation('fork');
  const { showToast } = useFamily();
  const [bridge, setBridge] = useState(null);
  const [form, setForm] = useState(DEFAULTS);
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  const apply = next => {
    setBridge(next);
    setForm({
      enabled: next.enabled || !next.lastPushAt,
      entityPrefix: next.entityPrefix || DEFAULTS.entityPrefix,
      publishSensors: next.publishSensors !== false,
      fireEvents: next.fireEvents !== false,
      eventTypes: next.eventTypes?.length ? next.eventTypes : ['*']
    });
  };

  useEffect(() => {
    forkRequest('/api/fork/home-assistant')
      .then(data => apply(data.bridge))
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));
  }, []);

  const run = async (key, action) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
    }
    setBusy('');
  };

  const save = event => {
    event.preventDefault();
    run('save', async () => {
      const data = await forkRequest('/api/fork/home-assistant', { method: 'PUT', body: form });
      apply(data.bridge);
      showToast(t('common.savedTitle'), t('ha.savedBody'), 'success');
    });
  };

  const push = () =>
    run('push', async () => {
      const data = await forkRequest('/api/fork/home-assistant/push', { method: 'POST' });
      apply(data.bridge);
      showToast(t('ha.pushedTitle'), t('ha.pushedBody', { count: data.pushed || 0 }), 'success');
    });

  const remove = () => {
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setConfirmRemove(false);
    run('remove', async () => {
      const data = await forkRequest('/api/fork/home-assistant', { method: 'DELETE' });
      apply(data.bridge);
    });
  };

  if (!bridge) {
    return <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>;
  }

  if (!bridge.homeAssistantConnected) {
    return (
      <div className="fork-tab-body">
        <div className="fork-callout">
          <Home size={22} />
          <span>
            <strong>{t('ha.missingTitle')}</strong>
            <small>{t('ha.missingBody')}</small>
          </span>
        </div>
      </div>
    );
  }

  const prefix = form.entityPrefix || 'lx_family';
  const active = bridge.enabled;

  return (
    <div className="fork-tab-body">
      <p className="fork-hint">{t('ha.intro', { host: bridge.homeAssistantHost })}</p>

      <form className="fork-form-grid" onSubmit={save}>
        <label className="fork-switch fork-wide">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={event => setForm({ ...form, enabled: event.target.checked })}
          />
          <span>{t('ha.enabled')}</span>
        </label>
        <label>
          <span>{t('ha.prefix')}</span>
          <input
            value={form.entityPrefix}
            maxLength={40}
            pattern="[a-z0-9_]+"
            onChange={event => setForm({ ...form, entityPrefix: event.target.value.toLowerCase() })}
          />
          <small>{t('ha.prefixHint', { example: `sensor.${prefix}_open_tasks` })}</small>
        </label>
        <div className="fork-stack">
          <label className="fork-switch">
            <input
              type="checkbox"
              checked={form.publishSensors}
              onChange={event => setForm({ ...form, publishSensors: event.target.checked })}
            />
            <span>{t('ha.publishSensors')}</span>
          </label>
          <label className="fork-switch">
            <input
              type="checkbox"
              checked={form.fireEvents}
              onChange={event => setForm({ ...form, fireEvents: event.target.checked })}
            />
            <span>{t('ha.fireEvents')}</span>
          </label>
        </div>
        {form.fireEvents && (
          <div className="fork-wide">
            <span className="fork-label">{t('ha.eventTypes')}</span>
            <EventPicker
              value={form.eventTypes}
              onChange={eventTypes => setForm({ ...form, eventTypes })}
            />
          </div>
        )}
        <div className="fork-actions fork-wide">
          <button className="admin-primary-button" disabled={busy === 'save'}>
            {busy === 'save' ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
            {active ? t('common.save') : t('ha.enable')}
          </button>
          {active && (
            <button type="button" className="fork-icon-button" onClick={push} disabled={busy === 'push'}>
              {busy === 'push' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
              {t('ha.pushNow')}
            </button>
          )}
          {(active || bridge.lastPushAt) && (
            <button
              type="button"
              className={`fork-icon-button ${confirmRemove ? 'is-danger' : ''}`}
              onClick={remove}
              onBlur={() => setConfirmRemove(false)}
              disabled={busy === 'remove'}
            >
              <Trash2 size={15} />
              {confirmRemove ? t('ha.confirmRemove') : t('ha.remove')}
            </button>
          )}
        </div>
      </form>

      {active && (
        <div className="fork-sync-summary">
          <span>
            <strong>{t('ha.lastPush')}</strong>{' '}
            {formatDateTime(bridge.lastPushAt, i18n.language) || t('common.never')}
          </span>
          {bridge.lastError && (
            <span className="fork-error-text">
              <strong>{t('common.lastError')}</strong> {bridge.lastError}
            </span>
          )}
        </div>
      )}

      {bridge.entities?.length > 0 && (
        <details className="fork-details">
          <summary>{t('ha.entities', { count: bridge.entities.length })}</summary>
          <ul className="fork-code-list">
            {bridge.entities.map(entityId => <li key={entityId}><code>{entityId}</code></li>)}
          </ul>
        </details>
      )}

      <details className="fork-details">
        <summary>{t('ha.exampleTitle')}</summary>
        <p className="fork-hint">{t('ha.exampleIntro')}</p>
        <pre className="fork-code">{`automation:
  - alias: "LX: task done"
    trigger:
      - platform: event
        event_type: lx_family_event
        event_data:
          type: task.completed
    action:
      - service: notify.mobile_app_phone
        data:
          message: "{{ trigger.event.data.data.title }} ✓"

  - alias: "LX: bins out tonight"
    trigger:
      - platform: time
        at: "19:00:00"
    condition:
      - condition: template
        value_template: >
          {{ state_attr('sensor.${prefix}_next_waste_pickup', 'days_until') == 1 }}
    action:
      - service: notify.mobile_app_phone
        data:
          message: >
            Tomorrow: {{ state_attr('sensor.${prefix}_next_waste_pickup', 'titles') | join(', ') }}`}</pre>
      </details>
    </div>
  );
}
