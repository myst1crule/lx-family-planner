import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  KeyRound,
  LoaderCircle,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  Webhook
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import ClaudeConnector from './ClaudeConnector';
import { EventPicker } from './ForkPickers';
import {
  actingMembers,
  copyText,
  forkRequest,
  formatDateTime,
  serverOrigin
} from './forkApi';

function SecretBox({ label, secret, example, onDone }) {
  const { t } = useTranslation('fork');
  const { showToast } = useFamily();
  const copy = async value => {
    if (await copyText(value)) showToast(t('common.copied'), '', 'success');
  };
  return (
    <div className="fork-secret-box" role="status">
      <strong>{label}</strong>
      <p>{t('common.secretOnce')}</p>
      <div className="fork-secret-value">
        <code>{secret}</code>
        <button type="button" onClick={() => copy(secret)}>
          <Copy size={15} /> {t('common.copy')}
        </button>
      </div>
      {example && <pre className="fork-code">{example}</pre>}
      <button type="button" className="admin-text-button" onClick={onDone}>
        {t('common.done')}
      </button>
    </div>
  );
}

function ApiTokens() {
  const { t, i18n } = useTranslation('fork');
  const { members, activeMember, showToast } = useFamily();
  const candidates = useMemo(() => actingMembers(members), [members]);
  const [tokens, setTokens] = useState(null);
  const [form, setForm] = useState({
    name: '',
    scope: 'read',
    memberId: activeMember?.id || '',
    expiresInDays: 0
  });
  const [created, setCreated] = useState(null);
  const [confirmId, setConfirmId] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    forkRequest('/api/fork/tokens')
      .then(data => setTokens(data.tokens || []))
      .catch(error => {
        setTokens([]);
        showToast(t('common.errorTitle'), error.message, 'error');
      });
  }, []);

  const memberName = id => members.find(member => member.id === id)?.name || '—';

  const create = async event => {
    event.preventDefault();
    if (!form.name.trim()) return;
    setBusy('create');
    try {
      const data = await forkRequest('/api/fork/tokens', {
        method: 'POST',
        body: {
          ...form,
          name: form.name.trim(),
          memberId: form.memberId || activeMember?.id,
          expiresInDays: Number(form.expiresInDays) || 0
        }
      });
      setTokens(previous => [data.token, ...(previous || [])]);
      setCreated(data);
      setForm(previous => ({ ...previous, name: '' }));
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
    }
    setBusy('');
  };

  const remove = async id => {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    setConfirmId('');
    try {
      await forkRequest(`/api/fork/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setTokens(previous => previous.filter(token => token.id !== id));
      if (created?.token?.id === id) setCreated(null);
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
    }
  };

  return (
    <section className="fork-section">
      <h3><KeyRound size={18} /> {t('tokens.title')}</h3>
      <p className="fork-hint">{t('tokens.intro')}</p>

      {created && (
        <SecretBox
          label={t('tokens.createdTitle', { name: created.token.name })}
          secret={created.secret}
          example={`curl -H "Authorization: Bearer ${created.secret}" \\\n  ${serverOrigin()}/api/fork/v1/summary`}
          onDone={() => setCreated(null)}
        />
      )}

      <form className="fork-form-grid" onSubmit={create}>
        <label>
          <span>{t('tokens.name')}</span>
          <input
            value={form.name}
            maxLength={80}
            onChange={event => setForm({ ...form, name: event.target.value })}
            placeholder={t('tokens.namePlaceholder')}
            required
          />
        </label>
        <label>
          <span>{t('tokens.actsAs')}</span>
          <select
            value={form.memberId}
            onChange={event => setForm({ ...form, memberId: event.target.value })}
          >
            {candidates.map(member => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('tokens.scope')}</span>
          <select
            value={form.scope}
            onChange={event => setForm({ ...form, scope: event.target.value })}
          >
            <option value="read">{t('tokens.scopes.read')}</option>
            <option value="write">{t('tokens.scopes.write')}</option>
          </select>
        </label>
        <label>
          <span>{t('tokens.expires')}</span>
          <select
            value={form.expiresInDays}
            onChange={event => setForm({ ...form, expiresInDays: event.target.value })}
          >
            <option value={0}>{t('tokens.expiry.never')}</option>
            <option value={30}>{t('tokens.expiry.days', { count: 30 })}</option>
            <option value={90}>{t('tokens.expiry.days', { count: 90 })}</option>
            <option value={365}>{t('tokens.expiry.days', { count: 365 })}</option>
          </select>
        </label>
        <button className="admin-primary-button" disabled={busy === 'create'}>
          {busy === 'create' ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}
          {t('tokens.create')}
        </button>
      </form>
      <small className="fork-hint">{t('tokens.scopeHint')}</small>

      {tokens === null ? (
        <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>
      ) : !tokens.length ? (
        <div className="admin-inline-empty">{t('tokens.empty')}</div>
      ) : (
        <ul className="fork-list">
          {tokens.map(token => {
            const expired = token.expiresAt && token.expiresAt <= Date.now();
            return (
              <li key={token.id} className={expired ? 'muted' : ''}>
                <div>
                  <strong>{token.name}</strong>
                  <small>
                    <code>{token.hint}</code>
                    {' · '}{t(`tokens.scopes.${token.scope}`)}
                    {' · '}{t('tokens.actsAsShort', { name: memberName(token.memberId) })}
                  </small>
                  <small>
                    {token.lastUsedAt
                      ? t('tokens.lastUsed', { date: formatDateTime(token.lastUsedAt, i18n.language) })
                      : t('tokens.neverUsed')}
                    {token.expiresAt && (
                      <>
                        {' · '}
                        {expired
                          ? t('tokens.expired')
                          : t('tokens.expiresAt', { date: formatDateTime(token.expiresAt, i18n.language) })}
                      </>
                    )}
                  </small>
                </div>
                <button
                  type="button"
                  className={`fork-icon-button ${confirmId === token.id ? 'is-danger' : ''}`}
                  onClick={() => remove(token.id)}
                  onBlur={() => setConfirmId('')}
                >
                  <Trash2 size={15} />
                  {confirmId === token.id ? t('common.confirmDelete') : t('tokens.revoke')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function deliveryLabel(t, delivery) {
  if (delivery.status === 'delivered') return t('webhooks.status.delivered', { code: delivery.httpStatus });
  if (delivery.status === 'retrying') return t('webhooks.status.retrying', { attempts: delivery.attempts });
  return delivery.error || t('webhooks.status.failed');
}

function Webhooks() {
  const { t, i18n } = useTranslation('fork');
  const { showToast } = useFamily();
  const [state, setState] = useState(null);
  const [form, setForm] = useState({ name: '', url: '', events: ['*'] });
  const [secret, setSecret] = useState(null);
  const [editing, setEditing] = useState({});
  const [confirmId, setConfirmId] = useState('');
  const [busy, setBusy] = useState('');

  const load = () =>
    forkRequest('/api/fork/webhooks')
      .then(setState)
      .catch(error => {
        setState({ endpoints: [], deliveries: [] });
        showToast(t('common.errorTitle'), error.message, 'error');
      });

  useEffect(() => {
    load();
  }, []);

  const run = async (key, action) => {
    setBusy(key);
    try {
      return await action();
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
      return null;
    } finally {
      setBusy('');
    }
  };

  const create = event => {
    event.preventDefault();
    run('create', async () => {
      const data = await forkRequest('/api/fork/webhooks', {
        method: 'POST',
        body: { name: form.name.trim(), url: form.url.trim(), events: form.events }
      });
      setSecret({ name: data.endpoint.name, secret: data.secret });
      setForm({ name: '', url: '', events: ['*'] });
      await load();
    });
  };

  const patch = (id, changes, key = `patch-${id}`) =>
    run(key, async () => {
      const data = await forkRequest(`/api/fork/webhooks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: changes
      });
      if (data.secret) setSecret({ name: data.endpoint.name, secret: data.secret });
      await load();
      return data;
    });

  const test = id =>
    run(`test-${id}`, async () => {
      const result = await forkRequest(`/api/fork/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' });
      showToast(
        result.ok ? t('webhooks.testOk') : t('webhooks.testFailed'),
        result.ok ? `HTTP ${result.httpStatus}` : result.error,
        result.ok ? 'success' : 'error'
      );
      await load();
    });

  const remove = id => {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    setConfirmId('');
    run(`delete-${id}`, async () => {
      await forkRequest(`/api/fork/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await load();
    });
  };

  const endpointName = id => state?.endpoints?.find(endpoint => endpoint.id === id)?.name || id;

  return (
    <section className="fork-section">
      <h3><Webhook size={18} /> {t('webhooks.title')}</h3>
      <p className="fork-hint">{t('webhooks.intro')}</p>

      {secret && (
        <SecretBox
          label={t('webhooks.secretTitle', { name: secret.name })}
          secret={secret.secret}
          onDone={() => setSecret(null)}
        />
      )}

      <form className="fork-form-grid" onSubmit={create}>
        <label>
          <span>{t('webhooks.name')}</span>
          <input
            value={form.name}
            maxLength={80}
            onChange={event => setForm({ ...form, name: event.target.value })}
            placeholder={t('webhooks.namePlaceholder')}
          />
        </label>
        <label className="fork-wide">
          <span>{t('webhooks.url')}</span>
          <input
            value={form.url}
            inputMode="url"
            onChange={event => setForm({ ...form, url: event.target.value })}
            placeholder="http://homeassistant.local:8123/api/webhook/lx-family"
            required
          />
        </label>
        <div className="fork-wide">
          <span className="fork-label">{t('webhooks.events')}</span>
          <EventPicker
            value={form.events}
            onChange={events => setForm({ ...form, events })}
          />
        </div>
        <button className="admin-primary-button" disabled={busy === 'create'}>
          {busy === 'create' ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}
          {t('webhooks.add')}
        </button>
      </form>

      {state === null ? (
        <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>
      ) : !state.endpoints.length ? (
        <div className="admin-inline-empty">{t('webhooks.empty')}</div>
      ) : (
        <ul className="fork-list">
          {state.endpoints.map(endpoint => (
            <li key={endpoint.id} className={endpoint.enabled ? '' : 'muted'}>
              <div>
                <strong>{endpoint.name}</strong>
                <small><code>{endpoint.url}</code></small>
                <small>
                  {endpoint.events.includes('*')
                    ? t('events.all')
                    : endpoint.events.join(', ')}
                  {endpoint.lastStatus && (
                    <>
                      {' · '}
                      {t('webhooks.last', {
                        status: endpoint.lastStatus,
                        date: formatDateTime(endpoint.lastDeliveryAt, i18n.language)
                      })}
                    </>
                  )}
                </small>
                {editing[endpoint.id] && (
                  <div className="fork-inline-editor">
                    <EventPicker
                      value={editing[endpoint.id]}
                      onChange={events => setEditing({ ...editing, [endpoint.id]: events })}
                    />
                    <button
                      type="button"
                      className="admin-primary-button"
                      disabled={busy === `patch-${endpoint.id}`}
                      onClick={async () => {
                        if (await patch(endpoint.id, { events: editing[endpoint.id] })) {
                          setEditing(({ [endpoint.id]: _done, ...rest }) => rest);
                        }
                      }}
                    >
                      {t('common.save')}
                    </button>
                  </div>
                )}
              </div>
              <div className="fork-row-actions">
                <label className="fork-switch">
                  <input
                    type="checkbox"
                    checked={endpoint.enabled}
                    onChange={event => patch(endpoint.id, { enabled: event.target.checked })}
                  />
                  <span>{t('common.active')}</span>
                </label>
                <button
                  type="button"
                  className="fork-icon-button"
                  onClick={() => setEditing(previous =>
                    previous[endpoint.id]
                      ? Object.fromEntries(Object.entries(previous).filter(([id]) => id !== endpoint.id))
                      : { ...previous, [endpoint.id]: endpoint.events }
                  )}
                >
                  {t('webhooks.editEvents')}
                </button>
                <button
                  type="button"
                  className="fork-icon-button"
                  disabled={busy === `test-${endpoint.id}`}
                  onClick={() => test(endpoint.id)}
                >
                  {busy === `test-${endpoint.id}` ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}
                  {t('webhooks.test')}
                </button>
                <button
                  type="button"
                  className="fork-icon-button"
                  onClick={() => patch(endpoint.id, { rotateSecret: true })}
                >
                  <RotateCcw size={15} /> {t('webhooks.rotate')}
                </button>
                <button
                  type="button"
                  className={`fork-icon-button ${confirmId === endpoint.id ? 'is-danger' : ''}`}
                  onClick={() => remove(endpoint.id)}
                  onBlur={() => setConfirmId('')}
                >
                  <Trash2 size={15} />
                  {confirmId === endpoint.id ? t('common.confirmDelete') : t('common.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {state?.deliveries?.length > 0 && (
        <details className="fork-details">
          <summary>{t('webhooks.deliveries', { count: state.deliveries.length })}</summary>
          <ul className="fork-log">
            {state.deliveries.slice(0, 20).map(delivery => (
              <li key={delivery.id} className={delivery.status}>
                <span>{formatDateTime(delivery.updatedAt, i18n.language)}</span>
                <span>{endpointName(delivery.endpointId)}</span>
                <code>{delivery.eventType}</code>
                <span>{deliveryLabel(t, delivery)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <details className="fork-details">
        <summary>{t('webhooks.verifyTitle')}</summary>
        <p className="fork-hint">{t('webhooks.verifyIntro')}</p>
        <pre className="fork-code">{`// Node.js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')));
  const expected = createHmac('sha256', secret)
    .update(\`\${parts.t}.\${rawBody}\`).digest('hex');
  const given = Buffer.from(parts.v1 || '');
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  return fresh && given.length === expected.length &&
    timingSafeEqual(Buffer.from(expected), given);
}`}</pre>
      </details>
    </section>
  );
}

function NotifyHelp() {
  const { t } = useTranslation('fork');
  return (
    <details className="fork-details">
      <summary>{t('automation.apiTitle')}</summary>
      <p className="fork-hint">{t('automation.apiIntro')}</p>
      <pre className="fork-code">{`# ${t('automation.exampleSummary')}
curl -H "Authorization: Bearer lxf_…" ${serverOrigin()}/api/fork/v1/summary

# ${t('automation.exampleNotify')}
curl -X POST -H "Authorization: Bearer lxf_…" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Washing machine","message":"The laundry is done.","priority":"high"}' \\
  ${serverOrigin()}/api/fork/v1/notify

# ${t('automation.exampleShopping')}
curl -X POST -H "Authorization: Bearer lxf_…" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Milk","quantity":"2"}' \\
  ${serverOrigin()}/api/resources/shoppingItems`}</pre>
    </details>
  );
}

export default function AutomationPanel() {
  return (
    <div className="fork-tab-body">
      <ApiTokens />
      <NotifyHelp />
      <ClaudeConnector />
      <Webhooks />
    </div>
  );
}
