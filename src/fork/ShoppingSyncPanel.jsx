// Fork: Parent Hub -> "Shopping lists". Two-way sync of the LX shopping list
// with a Home Assistant to-do list (Google Keep, HA's own list, ...) and with
// Grocy. Both can run at the same time; LX keeps them in step.
import React, { useEffect, useState } from 'react';
import {
  Check,
  Home,
  KeyRound,
  Link2,
  LoaderCircle,
  Mic,
  Power,
  RefreshCw,
  Refrigerator
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import { SyncSummary } from './ForkPickers';
import { forkRequest } from './forkApi';

function useRunner() {
  const { t } = useTranslation('fork');
  const { showToast } = useFamily();
  const [busy, setBusy] = useState('');
  const run = async (key, action) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      showToast(t('common.errorTitle'), error.message, 'error');
    }
    setBusy('');
  };
  return { busy, run, showToast, t };
}

function Spinner({ active, icon: Icon, size = 16 }) {
  return active ? <LoaderCircle className="spin" size={size} /> : <Icon size={size} />;
}

function HomeAssistantTodoSection() {
  const { busy, run, showToast, t } = useRunner();
  const { i18n } = useTranslation('fork');
  const [status, setStatus] = useState(null);
  const [lists, setLists] = useState([]);
  const [form, setForm] = useState({ entityId: '', removeTicked: false });
  const [confirmOff, setConfirmOff] = useState(false);

  const apply = next => {
    setStatus(next);
    setForm({ entityId: next.entityId || '', removeTicked: Boolean(next.removeTicked) });
  };
  const loadLists = () =>
    forkRequest('/api/fork/ha-todo/lists')
      .then(data => setLists(data.lists || []))
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));

  useEffect(() => {
    forkRequest('/api/fork/ha-todo')
      .then(data => {
        apply(data.haTodo);
        if (data.haTodo.homeAssistantConnected) loadLists();
      })
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));
  }, []);

  if (!status) return <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>;

  const save = event => {
    event.preventDefault();
    if (!form.entityId) return;
    run('save', async () => {
      const data = await forkRequest('/api/fork/ha-todo', { method: 'PUT', body: { ...form, enabled: true } });
      apply(data.haTodo);
      showToast(t('common.savedTitle'), t('shoppingSync.ha.saved', { name: data.haTodo.entityName }), 'success');
    });
  };
  const sync = () =>
    run('sync', async () => {
      const data = await forkRequest('/api/fork/ha-todo/sync', { method: 'POST' });
      apply(data.haTodo);
    });
  const turnOff = () => {
    if (!confirmOff) {
      setConfirmOff(true);
      return;
    }
    setConfirmOff(false);
    run('off', async () => apply((await forkRequest('/api/fork/ha-todo', { method: 'DELETE' })).haTodo));
  };

  return (
    <fieldset className="fork-fieldset">
      <legend><Home size={16} /> {t('shoppingSync.ha.title')}</legend>
      <p className="fork-hint">{t('shoppingSync.ha.intro')}</p>
      {!status.homeAssistantConnected ? (
        <p className="fork-hint"><strong>{t('ha.missingTitle')}</strong> {t('ha.missingBody')}</p>
      ) : (
        <>
          <form className="fork-form-grid" onSubmit={save}>
            <label className="fork-wide">
              <span>{t('shoppingSync.ha.list')}</span>
              <select
                value={form.entityId}
                onChange={event => setForm({ ...form, entityId: event.target.value })}
                required
              >
                <option value="">{t('shoppingSync.ha.choose')}</option>
                {lists.map(list => (
                  <option key={list.entityId} value={list.entityId}>
                    {list.name} ({list.entityId})
                  </option>
                ))}
              </select>
              <small>
                {lists.length ? t('shoppingSync.ha.listHint') : t('shoppingSync.ha.noLists')}
              </small>
            </label>
            <label className="fork-switch fork-wide">
              <input
                type="checkbox"
                checked={form.removeTicked}
                onChange={event => setForm({ ...form, removeTicked: event.target.checked })}
              />
              <span>{t('shoppingSync.removeTicked')}</span>
            </label>
            <div className="fork-actions fork-wide">
              <button className="admin-primary-button" disabled={busy === 'save' || status.bringConnected}>
                <Spinner active={busy === 'save'} icon={Check} />
                {status.enabled ? t('shoppingSync.saveAndSync') : t('shoppingSync.start')}
              </button>
              {status.enabled && (
                <button type="button" className="fork-icon-button" onClick={sync} disabled={busy === 'sync'}>
                  <Spinner active={busy === 'sync'} icon={RefreshCw} size={15} /> {t('common.syncNow')}
                </button>
              )}
              {status.configured && (
                <button
                  type="button"
                  className={`fork-icon-button ${confirmOff ? 'is-danger' : ''}`}
                  onClick={turnOff}
                  onBlur={() => setConfirmOff(false)}
                >
                  <Power size={15} /> {confirmOff ? t('common.confirmDisconnect') : t('shoppingSync.stop')}
                </button>
              )}
            </div>
          </form>
          {status.bringConnected && <p className="fork-error-text">{t('shoppingSync.bringConflict')}</p>}
          {status.enabled && <SyncSummary status={status} language={i18n.language} />}
        </>
      )}
      <details className="fork-details">
        <summary><Mic size={15} /> {t('shoppingSync.ha.keepTitle')}</summary>
        <ol className="fork-steps">
          <li>{t('shoppingSync.ha.keepStep1')}</li>
          <li>{t('shoppingSync.ha.keepStep2')}</li>
          <li>{t('shoppingSync.ha.keepStep3')}</li>
          <li>{t('shoppingSync.ha.keepStep4')}</li>
        </ol>
        <p className="fork-hint">{t('shoppingSync.ha.keepNote')}</p>
      </details>
    </fieldset>
  );
}

function GrocySection() {
  const { busy, run, showToast, t } = useRunner();
  const { i18n } = useTranslation('fork');
  const [status, setStatus] = useState(null);
  const [lists, setLists] = useState([]);
  const [login, setLogin] = useState({ url: '', apiKey: '' });
  const [form, setForm] = useState(null);
  const [confirmOff, setConfirmOff] = useState(false);

  const apply = next => {
    setStatus(next);
    if (next.connected) {
      setForm({
        shoppingListId: next.shoppingListId,
        linkProducts: next.linkProducts,
        removeTicked: next.removeTicked
      });
    }
  };

  useEffect(() => {
    forkRequest('/api/fork/grocy')
      .then(data => {
        apply(data.grocy);
        if (data.grocy.connected) {
          forkRequest('/api/fork/grocy/lists')
            .then(result => setLists(result.lists || []))
            .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));
        }
      })
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));
  }, []);

  if (!status) return <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>;

  const connect = event => {
    event.preventDefault();
    run('connect', async () => {
      const data = await forkRequest('/api/fork/grocy/connect', { method: 'POST', body: login });
      setLogin({ url: '', apiKey: '' });
      setLists(data.lists || []);
      apply(data.grocy);
    });
  };
  const save = event => {
    event.preventDefault();
    run('save', async () => {
      const data = await forkRequest('/api/fork/grocy', { method: 'PUT', body: { ...form, enabled: true } });
      apply(data.grocy);
      showToast(t('common.savedTitle'), t('shoppingSync.grocy.saved', { name: data.grocy.shoppingListName }), 'success');
    });
  };
  const sync = () =>
    run('sync', async () => apply((await forkRequest('/api/fork/grocy/sync', { method: 'POST' })).grocy));
  const disconnect = () => {
    if (!confirmOff) {
      setConfirmOff(true);
      return;
    }
    setConfirmOff(false);
    run('off', async () => {
      apply((await forkRequest('/api/fork/grocy', { method: 'DELETE' })).grocy);
      setForm(null);
      setLists([]);
    });
  };

  return (
    <fieldset className="fork-fieldset">
      <legend><Refrigerator size={16} /> {t('shoppingSync.grocy.title')}</legend>
      <p className="fork-hint">{t('shoppingSync.grocy.intro')}</p>
      {!status.connected ? (
        <form className="fork-form-grid" onSubmit={connect}>
          <label>
            <span><Link2 size={14} /> {t('shoppingSync.grocy.url')}</span>
            <input
              value={login.url}
              onChange={event => setLogin({ ...login, url: event.target.value })}
              placeholder="http://192.168.1.20:9283"
              inputMode="url"
              autoComplete="off"
              required
            />
            <small>{t('shoppingSync.grocy.urlHint')}</small>
          </label>
          <label>
            <span><KeyRound size={14} /> {t('shoppingSync.grocy.apiKey')}</span>
            <input
              type="password"
              value={login.apiKey}
              onChange={event => setLogin({ ...login, apiKey: event.target.value })}
              autoComplete="new-password"
              required
            />
            <small>{t('shoppingSync.grocy.apiKeyHint')}</small>
          </label>
          <div className="fork-actions fork-wide">
            <button className="admin-primary-button" disabled={busy === 'connect'}>
              <Spinner active={busy === 'connect'} icon={Power} /> {t('shoppingSync.grocy.connect')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="fork-hint">
            {t('shoppingSync.grocy.connectedTo', { url: status.baseUrl, version: status.grocyVersion || '?' })}
          </p>
          <form className="fork-form-grid" onSubmit={save}>
            <label className="fork-wide">
              <span>{t('shoppingSync.grocy.list')}</span>
              <select
                value={form?.shoppingListId || ''}
                onChange={event => setForm({ ...form, shoppingListId: Number(event.target.value) })}
              >
                {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
              </select>
            </label>
            <div className="fork-stack fork-wide">
              <label className="fork-switch">
                <input
                  type="checkbox"
                  checked={Boolean(form?.linkProducts)}
                  onChange={event => setForm({ ...form, linkProducts: event.target.checked })}
                />
                <span>{t('shoppingSync.grocy.linkProducts')}</span>
              </label>
              <label className="fork-switch">
                <input
                  type="checkbox"
                  checked={Boolean(form?.removeTicked)}
                  onChange={event => setForm({ ...form, removeTicked: event.target.checked })}
                />
                <span>{t('shoppingSync.removeTicked')}</span>
              </label>
            </div>
            <div className="fork-actions fork-wide">
              <button className="admin-primary-button" disabled={busy === 'save' || status.bringConnected}>
                <Spinner active={busy === 'save'} icon={Check} />
                {status.enabled ? t('shoppingSync.saveAndSync') : t('shoppingSync.start')}
              </button>
              {status.enabled && (
                <button type="button" className="fork-icon-button" onClick={sync} disabled={busy === 'sync'}>
                  <Spinner active={busy === 'sync'} icon={RefreshCw} size={15} /> {t('common.syncNow')}
                </button>
              )}
              <button
                type="button"
                className={`fork-icon-button ${confirmOff ? 'is-danger' : ''}`}
                onClick={disconnect}
                onBlur={() => setConfirmOff(false)}
              >
                <Power size={15} /> {confirmOff ? t('common.confirmDisconnect') : t('common.disconnect')}
              </button>
            </div>
          </form>
          {status.bringConnected && <p className="fork-error-text">{t('shoppingSync.bringConflict')}</p>}
          {status.enabled && <SyncSummary status={status} language={i18n.language} />}
        </>
      )}
    </fieldset>
  );
}

export default function ShoppingSyncPanel() {
  const { t } = useTranslation('fork');
  return (
    <div className="fork-tab-body">
      <p className="fork-hint">{t('shoppingSync.intro')}</p>
      <HomeAssistantTodoSection />
      <GrocySection />
      <p className="fork-hint">{t('shoppingSync.rules')}</p>
    </div>
  );
}
