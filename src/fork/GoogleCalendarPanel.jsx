import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  Check,
  ExternalLink,
  KeyRound,
  Link2,
  LoaderCircle,
  Power,
  RefreshCw
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import { MemberPicker, SyncSummary } from './ForkPickers';
import { copyText, forkRequest } from './forkApi';

const WRITABLE_ROLES = new Set(['owner', 'writer']);

function Connect({ status, onConnected }) {
  const { t } = useTranslation('fork');
  const { showToast } = useFamily();
  const [mode, setMode] = useState('oauth');
  const [client, setClient] = useState({
    clientId: '',
    clientSecret: '',
    redirectUri: status.defaultRedirectUri || status.suggestedRedirectUri || ''
  });
  const [started, setStarted] = useState(null);
  const [pasted, setPasted] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');

  const run = async (name, action) => {
    setBusy(name);
    try {
      await action();
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
    }
    setBusy('');
  };

  const start = event => {
    event.preventDefault();
    // Open the window during the click, so pop-up blockers allow it.
    const popup = window.open('', '_blank');
    if (popup) popup.opener = null;
    run('start', async () => {
      try {
        const data = await forkRequest('/api/fork/google/oauth/start', {
          method: 'POST',
          body: {
            clientId: client.clientId.trim(),
            clientSecret: client.clientSecret.trim(),
            redirectUri: client.redirectUri.trim()
          }
        });
        setStarted(data);
        if (popup) popup.location.href = data.authUrl;
      } catch (error) {
        popup?.close();
        throw error;
      }
    });
  };

  const check = () =>
    run('check', async () => {
      const data = await forkRequest('/api/fork/google');
      if (data.google?.connected) onConnected(data.google);
      else showToast(t('google.notYetTitle'), t('google.notYetBody'), 'info');
    });

  const complete = event => {
    event.preventDefault();
    run('complete', async () => {
      const data = await forkRequest('/api/fork/google/oauth/complete', {
        method: 'POST',
        body: { url: pasted.trim() }
      });
      onConnected(data.google);
    });
  };

  const connectServiceAccount = event => {
    event.preventDefault();
    run('serviceAccount', async () => {
      const data = await forkRequest('/api/fork/google/service-account', {
        method: 'POST',
        body: { key }
      });
      setKey('');
      onConnected(data.google);
    });
  };

  return (
    <div className="fork-tab-body">
      <p className="fork-hint">{t('google.intro')}</p>
      <div className="fork-segmented" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'oauth'}
          className={mode === 'oauth' ? 'active' : ''}
          onClick={() => setMode('oauth')}
        >
          {t('google.modes.oauth')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'serviceAccount'}
          className={mode === 'serviceAccount' ? 'active' : ''}
          onClick={() => setMode('serviceAccount')}
        >
          {t('google.modes.serviceAccount')}
        </button>
      </div>

      {mode === 'oauth' ? (
        <>
          <ol className="fork-steps">
            <li>{t('google.oauthSteps.console')}</li>
            <li>
              {t('google.oauthSteps.redirect')}{' '}
              <code>{client.redirectUri || '—'}</code>{' '}
              {client.redirectUri && (
                <button
                  type="button"
                  className="admin-text-button"
                  onClick={async () => {
                    if (await copyText(client.redirectUri)) showToast(t('common.copied'), '', 'success');
                  }}
                >
                  {t('common.copy')}
                </button>
              )}
            </li>
            <li>{t('google.oauthSteps.paste')}</li>
          </ol>
          <form className="fork-form-grid fork-two" onSubmit={start}>
            <label>
              <span>{t('google.clientId')}</span>
              <input
                value={client.clientId}
                onChange={event => setClient({ ...client, clientId: event.target.value })}
                placeholder="1234-abc.apps.googleusercontent.com"
                required
              />
            </label>
            <label>
              <span><KeyRound size={14} /> {t('google.clientSecret')}</span>
              <input
                type="password"
                autoComplete="new-password"
                value={client.clientSecret}
                onChange={event => setClient({ ...client, clientSecret: event.target.value })}
                required
              />
            </label>
            <label className="fork-wide">
              <span><Link2 size={14} /> {t('google.redirectUri')}</span>
              <input
                value={client.redirectUri}
                inputMode="url"
                onChange={event => setClient({ ...client, redirectUri: event.target.value })}
              />
              <small>{t('google.redirectHint')}</small>
            </label>
            <button className="admin-primary-button" disabled={busy === 'start'}>
              {busy === 'start' ? <LoaderCircle className="spin" size={16} /> : <ExternalLink size={16} />}
              {t('google.signIn')}
            </button>
          </form>

          {started && (
            <div className="fork-secret-box">
              <strong>{t('google.afterSignInTitle')}</strong>
              <p>{t('google.afterSignInBody')}</p>
              <div className="fork-actions">
                <a className="fork-icon-button" href={started.authUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={15} /> {t('google.openAgain')}
                </a>
                <button type="button" className="fork-icon-button" onClick={check} disabled={busy === 'check'}>
                  {busy === 'check' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
                  {t('google.checkConnection')}
                </button>
              </div>
              <form className="fork-form-grid" onSubmit={complete}>
                <label className="fork-wide">
                  <span>{t('google.pasteLabel')}</span>
                  <input
                    value={pasted}
                    inputMode="url"
                    onChange={event => setPasted(event.target.value)}
                    placeholder="http://localhost/?state=…&code=…"
                    required
                  />
                  <small>{t('google.pasteHint')}</small>
                </label>
                <button className="admin-primary-button" disabled={busy === 'complete'}>
                  {busy === 'complete' ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
                  {t('google.finish')}
                </button>
              </form>
            </div>
          )}
        </>
      ) : (
        <form className="fork-form-grid" onSubmit={connectServiceAccount}>
          <label className="fork-wide">
            <span><KeyRound size={14} /> {t('google.serviceAccountKey')}</span>
            <textarea
              rows={6}
              value={key}
              spellCheck={false}
              onChange={event => setKey(event.target.value)}
              placeholder='{ "type": "service_account", "client_email": "…", "private_key": "…" }'
              required
            />
            <small>{t('google.serviceAccountHint')}</small>
          </label>
          <button className="admin-primary-button" disabled={busy === 'serviceAccount'}>
            {busy === 'serviceAccount' ? <LoaderCircle className="spin" size={16} /> : <Power size={16} />}
            {t('google.connect')}
          </button>
        </form>
      )}
    </div>
  );
}

function hexColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value || '') ? value : '';
}

export default function GoogleCalendarPanel() {
  const { t, i18n } = useTranslation('fork');
  const { members, showToast } = useFamily();
  const people = useMemo(
    () => (members || []).filter(member => member.role !== 'pet'),
    [members]
  );
  const [status, setStatus] = useState(null);
  const [calendars, setCalendars] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [manualId, setManualId] = useState('');
  const [manual, setManual] = useState([]);

  const apply = next => {
    setStatus(previous => ({ ...(previous || {}), ...next }));
    if (next?.connected) {
      setForm({
        readCalendars: next.readCalendars || [],
        writeCalendarId: next.writeCalendarId || '',
        pushMemberIds: next.pushMemberIds || []
      });
    }
  };

  const loadCalendars = () =>
    forkRequest('/api/fork/google/calendars')
      .then(data => setCalendars(data.calendars || []))
      .catch(error => {
        setCalendars([]);
        showToast(t('common.errorTitle'), error.message, 'error');
      });

  useEffect(() => {
    forkRequest('/api/fork/google')
      .then(data => {
        apply(data.google);
        if (data.google?.connected) loadCalendars();
      })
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

  const readEntry = id => form.readCalendars.find(calendar => calendar.id === id);

  const toggleRead = calendar => {
    setForm(previous => ({
      ...previous,
      readCalendars: readEntry(calendar.id)
        ? previous.readCalendars.filter(item => item.id !== calendar.id)
        : [
            ...previous.readCalendars,
            { id: calendar.id, name: calendar.name, color: hexColor(calendar.color), memberIds: [] }
          ]
    }));
  };

  const setReadMembers = (id, memberIds) =>
    setForm(previous => ({
      ...previous,
      readCalendars: previous.readCalendars.map(item => (item.id === id ? { ...item, memberIds } : item))
    }));

  const save = event => {
    event.preventDefault();
    run('save', async () => {
      const data = await forkRequest('/api/fork/google', { method: 'PUT', body: form });
      apply(data.google);
      showToast(t('common.savedTitle'), t('google.savedBody'), 'success');
    });
  };

  const sync = () =>
    run('sync', async () => {
      const data = await forkRequest('/api/fork/google/sync', { method: 'POST' });
      apply(data.google);
    });

  const disconnect = () => {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setConfirmDisconnect(false);
    run('disconnect', async () => {
      const data = await forkRequest('/api/fork/google', { method: 'DELETE' });
      setCalendars(null);
      setForm(null);
      setStatus(previous => ({ ...previous, ...data.google, connected: false }));
    });
  };

  if (!status) {
    return <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>;
  }

  if (!status.connected) {
    return (
      <Connect
        status={status}
        onConnected={next => {
          apply(next);
          loadCalendars();
        }}
      />
    );
  }

  // Calendars shared with a service account do not show up in its calendar
  // list, so calendars added by ID and saved choices are listed as well.
  const known = new Map((calendars || []).map(calendar => [calendar.id, calendar]));
  const addUnknown = (id, name, color = '') => {
    if (id && !known.has(id)) {
      known.set(id, { id, name: name || id, color, accessRole: 'unknown', primary: false });
    }
  };
  for (const entry of [...manual, ...form.readCalendars]) addUnknown(entry.id, entry.name, entry.color);
  addUnknown(form.writeCalendarId, status.writeCalendarName);
  const all = [...known.values()];
  const writable = all.filter(calendar =>
    WRITABLE_ROLES.has(calendar.accessRole) || calendar.accessRole === 'unknown');
  // The two-way calendar can be ticked here too: that shows the appointments
  // created in Google (LX's own copies are skipped by the import).
  const readChoices = all;

  const addManual = () => {
    const id = manualId.trim();
    if (!id) return;
    setManual(previous => (previous.some(item => item.id === id) ? previous : [...previous, { id, name: id }]));
    setManualId('');
  };

  return (
    <div className="fork-tab-body">
      <p className="fork-hint">
        {t('google.connectedAs', {
          account: status.accountEmail || '—',
          mode: t(`google.modes.${status.authMode === 'serviceAccount' ? 'serviceAccount' : 'oauth'}`)
        })}
      </p>
      {calendars === null ? (
        <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>
      ) : (
        <form className="fork-form-grid" onSubmit={save}>
          <fieldset className="fork-fieldset fork-wide">
            <legend><CalendarDays size={15} /> {t('google.writeTitle')}</legend>
            <small className="fork-hint">{t('google.writeHint')}</small>
            <label>
              <span>{t('google.writeCalendar')}</span>
              <select
                value={form.writeCalendarId}
                onChange={event => setForm({ ...form, writeCalendarId: event.target.value })}
              >
                <option value="">{t('google.noWriteCalendar')}</option>
                {writable.map(calendar => (
                  <option key={calendar.id} value={calendar.id}>
                    {calendar.name}{calendar.primary ? ` (${t('google.primary')})` : ''}
                  </option>
                ))}
              </select>
            </label>
            {form.writeCalendarId && (
              <div>
                <span className="fork-label">{t('google.pushMembers')}</span>
                <MemberPicker
                  members={people}
                  value={form.pushMemberIds}
                  onChange={pushMemberIds => setForm({ ...form, pushMemberIds })}
                />
              </div>
            )}
          </fieldset>

          <fieldset className="fork-fieldset fork-wide">
            <legend><CalendarDays size={15} /> {t('google.readTitle')}</legend>
            <small className="fork-hint">{t('google.readHint')}</small>
            {!readChoices.length ? (
              <div className="admin-inline-empty">{t('google.noCalendars')}</div>
            ) : (
              <ul className="fork-list fork-calendar-list">
                {readChoices.map(calendar => {
                  const entry = readEntry(calendar.id);
                  return (
                    <li key={calendar.id}>
                      <div>
                        <label className="fork-switch">
                          <input
                            type="checkbox"
                            checked={Boolean(entry)}
                            onChange={() => toggleRead(calendar)}
                          />
                          <span>
                            <i className="fork-swatch" style={{ background: hexColor(calendar.color) || 'var(--primary)' }} />
                            {calendar.name}
                            {calendar.primary ? ` (${t('google.primary')})` : ''}
                          </span>
                        </label>
                        {entry && (
                          <div className="fork-inline-editor">
                            <span className="fork-label">{t('google.readMembers')}</span>
                            <MemberPicker
                              members={people}
                              value={entry.memberIds}
                              onChange={memberIds => setReadMembers(calendar.id, memberIds)}
                            />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          <div className="fork-manual-calendar fork-wide">
            <label>
              <span>{t('google.addById')}</span>
              <input
                value={manualId}
                onChange={event => setManualId(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addManual();
                  }
                }}
                placeholder="family123@group.calendar.google.com"
              />
              <small>{t('google.addByIdHint')}</small>
            </label>
            <button type="button" className="fork-icon-button" onClick={addManual}>
              {t('google.add')}
            </button>
          </div>

          <div className="fork-actions fork-wide">
            <button
              className="admin-primary-button"
              disabled={busy === 'save' || (!form.writeCalendarId && !form.readCalendars.length)}
            >
              {busy === 'save' ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
              {t('google.saveAndSync')}
            </button>
            <button type="button" className="fork-icon-button" onClick={sync} disabled={busy === 'sync'}>
              {busy === 'sync' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
              {t('common.syncNow')}
            </button>
            <button type="button" className="fork-icon-button" onClick={loadCalendars}>
              <RefreshCw size={15} /> {t('google.reloadCalendars')}
            </button>
            <button
              type="button"
              className={`fork-icon-button ${confirmDisconnect ? 'is-danger' : ''}`}
              onClick={disconnect}
              onBlur={() => setConfirmDisconnect(false)}
            >
              <Power size={15} />
              {confirmDisconnect ? t('common.confirmDisconnect') : t('common.disconnect')}
            </button>
          </div>
        </form>
      )}
      <SyncSummary status={status} language={i18n.language} />
      <p className="fork-hint">{t('google.rules')}</p>
    </div>
  );
}
