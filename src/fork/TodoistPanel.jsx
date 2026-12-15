import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  KeyRound,
  LoaderCircle,
  Power,
  RefreshCw,
  ShoppingCart
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import { MemberPicker, SyncSummary } from './ForkPickers';
import { actingMembers, forkRequest } from './forkApi';

function formFromStatus(status) {
  return {
    syncTasks: Boolean(status.syncTasks),
    tasksProjectId: status.tasksProjectId || '',
    taskMemberIds: status.taskMemberIds || [],
    defaultMemberId: status.defaultMemberId || '',
    syncShopping: Boolean(status.syncShopping),
    shoppingProjectId: status.shoppingProjectId || ''
  };
}

function ProjectSelect({ projects, value, onChange, newLabel }) {
  return (
    <select value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{newLabel}</option>
      {projects.map(project => (
        <option key={project.id} value={project.id}>{project.name}</option>
      ))}
    </select>
  );
}

export default function TodoistPanel() {
  const { t, i18n } = useTranslation('fork');
  const { members, showToast } = useFamily();
  const people = useMemo(
    () => (members || []).filter(member => member.role !== 'pet'),
    [members]
  );
  const actors = useMemo(() => actingMembers(members), [members]);
  const [status, setStatus] = useState(null);
  const [projects, setProjects] = useState([]);
  const [token, setToken] = useState('');
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const apply = next => {
    setStatus(next);
    if (next?.connected) setForm(formFromStatus(next));
  };

  const loadProjects = () =>
    forkRequest('/api/fork/todoist/projects')
      .then(data => setProjects(data.projects || []))
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));

  useEffect(() => {
    forkRequest('/api/fork/todoist')
      .then(data => {
        apply(data.todoist);
        if (data.todoist?.connected) loadProjects();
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

  const connect = event => {
    event.preventDefault();
    if (!token.trim()) return;
    run('connect', async () => {
      const data = await forkRequest('/api/fork/todoist/connect', {
        method: 'POST',
        body: { token: token.trim() }
      });
      setToken('');
      setProjects(data.projects || []);
      apply(data.todoist);
    });
  };

  const save = event => {
    event.preventDefault();
    run('save', async () => {
      const data = await forkRequest('/api/fork/todoist', { method: 'PUT', body: form });
      apply(data.todoist);
      loadProjects();
      showToast(t('common.savedTitle'), t('todoist.savedBody'), 'success');
    });
  };

  const sync = () =>
    run('sync', async () => {
      const data = await forkRequest('/api/fork/todoist/sync', { method: 'POST' });
      apply(data.todoist);
    });

  const disconnect = () => {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setConfirmDisconnect(false);
    run('disconnect', async () => {
      const data = await forkRequest('/api/fork/todoist', { method: 'DELETE' });
      setProjects([]);
      setForm(null);
      apply(data.todoist);
    });
  };

  if (!status) {
    return <div className="fork-loading"><LoaderCircle className="spin" size={18} /></div>;
  }

  if (!status.connected) {
    return (
      <div className="fork-tab-body">
        <p className="fork-hint">{t('todoist.intro')}</p>
        <form className="fork-form-grid" onSubmit={connect}>
          <label className="fork-wide">
            <span><KeyRound size={14} /> {t('todoist.token')}</span>
            <input
              type="password"
              value={token}
              autoComplete="new-password"
              onChange={event => setToken(event.target.value)}
              placeholder={t('todoist.tokenPlaceholder')}
              required
            />
            <small>{t('todoist.tokenHint')}</small>
          </label>
          <button className="admin-primary-button" disabled={busy === 'connect'}>
            {busy === 'connect' ? <LoaderCircle className="spin" size={16} /> : <Power size={16} />}
            {t('todoist.connect')}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="fork-tab-body">
      <p className="fork-hint">{t('todoist.connectedIntro')}</p>
      <form className="fork-form-grid" onSubmit={save}>
        <fieldset className="fork-fieldset fork-wide">
          <legend>
            <label className="fork-switch">
              <input
                type="checkbox"
                checked={form.syncTasks}
                onChange={event => setForm({ ...form, syncTasks: event.target.checked })}
              />
              <span><CheckSquare size={15} /> {t('todoist.syncTasks')}</span>
            </label>
          </legend>
          {form.syncTasks && (
            <div className="fork-form-grid">
              <label>
                <span>{t('todoist.project')}</span>
                <ProjectSelect
                  projects={projects}
                  value={form.tasksProjectId}
                  onChange={tasksProjectId => setForm({ ...form, tasksProjectId })}
                  newLabel={t('todoist.newProject')}
                />
              </label>
              <label>
                <span>{t('todoist.defaultMember')}</span>
                <select
                  value={form.defaultMemberId}
                  onChange={event => setForm({ ...form, defaultMemberId: event.target.value })}
                >
                  {!form.defaultMemberId && <option value="">—</option>}
                  {actors.map(member => (
                    <option key={member.id} value={member.id}>{member.name}</option>
                  ))}
                </select>
                <small>{t('todoist.defaultMemberHint')}</small>
              </label>
              <div className="fork-wide">
                <span className="fork-label">{t('todoist.taskMembers')}</span>
                <MemberPicker
                  members={people}
                  value={form.taskMemberIds}
                  onChange={taskMemberIds => setForm({ ...form, taskMemberIds })}
                />
              </div>
            </div>
          )}
        </fieldset>

        <fieldset className="fork-fieldset fork-wide">
          <legend>
            <label className="fork-switch">
              <input
                type="checkbox"
                checked={form.syncShopping}
                disabled={status.bringConnected}
                onChange={event => setForm({ ...form, syncShopping: event.target.checked })}
              />
              <span><ShoppingCart size={15} /> {t('todoist.syncShopping')}</span>
            </label>
          </legend>
          {status.bringConnected && <small className="fork-hint">{t('todoist.bringConflict')}</small>}
          {form.syncShopping && !status.bringConnected && (
            <label>
              <span>{t('todoist.project')}</span>
              <ProjectSelect
                projects={projects}
                value={form.shoppingProjectId}
                onChange={shoppingProjectId => setForm({ ...form, shoppingProjectId })}
                newLabel={t('todoist.newProject')}
              />
            </label>
          )}
        </fieldset>

        <div className="fork-actions fork-wide">
          <button className="admin-primary-button" disabled={busy === 'save'}>
            {busy === 'save' ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
            {t('todoist.saveAndSync')}
          </button>
          <button type="button" className="fork-icon-button" onClick={sync} disabled={busy === 'sync'}>
            {busy === 'sync' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
            {t('common.syncNow')}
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
      <SyncSummary status={status} language={i18n.language} />
      <p className="fork-hint">{t('todoist.rules')}</p>
    </div>
  );
}
