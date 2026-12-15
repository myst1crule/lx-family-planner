// Fork: Parent center -> "Tablet". What the wall-display profile may change
// (enforced by the server) and a short guide to tablet mode on a device.
import React, { useEffect, useState } from 'react';
import { Monitor, Tablet } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../../context/FamilyContext';
import { forkRequest } from '../forkApi';
import { useForkTabletHeader } from './tabletHooks';
import { setTabletServerState, useTabletSettings } from './tabletStore';
import './tablet.css';

const WALL_PERMISSIONS = ['checkTasks', 'checkShopping', 'addShopping', 'showRoutines'];

export default function TabletWallPanel() {
  const { t } = useTranslation('fork');
  const { members, showToast } = useFamily();
  const settings = useTabletSettings();
  const tabletMode = useForkTabletHeader();
  const [wall, setWall] = useState(null);
  const [busy, setBusy] = useState('');
  const hasWallProfile = members.some(member => member.role === 'wall');

  useEffect(() => {
    forkRequest('/api/fork/tablet')
      .then(data => {
        setWall(data.wall);
        setTabletServerState(data);
      })
      .catch(error => showToast(t('common.errorTitle'), error.message, 'error'));
  }, []);

  const change = async (key, value) => {
    const previous = wall;
    setWall({ ...wall, [key]: value });
    setBusy(key);
    try {
      const data = await forkRequest('/api/fork/tablet', {
        method: 'PUT',
        body: { wall: { [key]: value } }
      });
      setWall(data.wall);
      setTabletServerState(data);
    } catch (error) {
      setWall(previous);
      showToast(t('common.errorTitle'), error.message, 'error');
    }
    setBusy('');
  };

  return (
    <div className="fork-tab-body">
      <p className="fork-hint">{t('tablet.admin.intro')}</p>

      <fieldset className="fork-fieldset">
        <legend><Monitor size={16} /> {t('tablet.admin.wallTitle')}</legend>
        <p className="fork-hint">{t('tablet.admin.wallIntro')}</p>
        <div className="fork-tablet-admin">
          {WALL_PERMISSIONS.map(key => (
            <label className="fork-tablet-toggle" key={key}>
              <input
                type="checkbox"
                checked={Boolean(wall?.[key])}
                disabled={!wall || busy === key}
                onChange={event => change(key, event.target.checked)}
              />
              <span>
                <strong>{t(`tablet.permissions.${key}`)}</strong>
                <small>{t(`tablet.admin.hints.${key}`)}</small>
              </span>
            </label>
          ))}
        </div>
        {!hasWallProfile && <p className="fork-hint">{t('tablet.admin.noWallProfile')}</p>}
      </fieldset>

      <fieldset className="fork-fieldset">
        <legend><Tablet size={16} /> {t('tablet.admin.deviceTitle')}</legend>
        <p className="fork-hint">{t('tablet.admin.deviceIntro')}</p>
        <div className="fork-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={settings.active}
            onClick={tabletMode.toggle}
          >
            <Tablet size={17} />
            {settings.active ? t('tablet.admin.deviceOn') : t('tablet.admin.deviceStart')}
          </button>
        </div>
      </fieldset>
    </div>
  );
}
