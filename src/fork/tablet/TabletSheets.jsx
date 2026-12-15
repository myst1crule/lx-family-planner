// Fork: the three sheets of tablet mode: the lock in front of "leave / change
// settings", this device's settings, and "add to the shopping list".
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Hand,
  KeyRound,
  LockOpen,
  LogOut,
  Plus,
  ShoppingBag,
  Users,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../../context/FamilyContext';
import { displayShoppingItemIcon } from '../../../shared/shoppingItemIcons.js';
import { forkRequest } from '../forkApi';
import { TabletPeopleSettings } from './TabletPeople';
import {
  EXIT_GUARDS,
  IDLE_MINUTES,
  SCALE_STEPS,
  tabletSections,
  updateTabletSettings,
  useTabletServerState,
  useTabletSettings
} from './tabletStore';

const HOLD_MS = 3000;
const PERMISSIONS = ['checkTasks', 'checkShopping', 'addShopping', 'addEvents'];

function Sheet({ title, kicker, onClose, children, wide = false, labelledBy }) {
  const { t } = useTranslation('fork');
  useEffect(() => {
    const closeOnEscape = event => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return (
    <div className="modal-backdrop fork-tablet-backdrop" onClick={onClose}>
      <section
        className={`fork-tablet-sheet ${wide ? 'is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={event => event.stopPropagation()}
      >
        <header className="fork-tablet-sheet-head">
          <div>
            {kicker && <span className="fork-tablet-kicker">{kicker}</span>}
            <h2 id={labelledBy}>{title}</h2>
          </div>
          <button
            type="button"
            className="fork-tablet-close"
            onClick={onClose}
            aria-label={t('tablet.close')}
          >
            <X size={22} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function HoldButton({ label, onDone }) {
  const [progress, setProgress] = useState(0);
  const frame = useRef(0);
  const startedAt = useRef(0);

  const stop = useCallback(() => {
    window.cancelAnimationFrame(frame.current);
    startedAt.current = 0;
    setProgress(0);
  }, []);

  const tick = useCallback(() => {
    const elapsed = performance.now() - startedAt.current;
    if (elapsed >= HOLD_MS) {
      stop();
      onDone();
      return;
    }
    setProgress(elapsed / HOLD_MS);
    frame.current = window.requestAnimationFrame(tick);
  }, [onDone, stop]);

  const start = useCallback(() => {
    if (startedAt.current) return;
    startedAt.current = performance.now();
    frame.current = window.requestAnimationFrame(tick);
  }, [tick]);

  useEffect(() => stop, [stop]);

  return (
    <button
      type="button"
      className={`fork-tablet-hold ${progress > 0 ? 'is-holding' : ''}`}
      style={{ '--fork-hold': progress }}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={event => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) start();
      }}
      onKeyUp={stop}
      onBlur={stop}
      onContextMenu={event => event.preventDefault()}
    >
      <span className="fork-tablet-hold-fill" aria-hidden="true" />
      <span className="fork-tablet-hold-label"><Hand size={22} /> {label}</span>
    </button>
  );
}

/** The deliberate step in front of leaving tablet mode or changing it. */
export function TabletGuardSheet({ guard, purpose, onPass, onClose }) {
  const { t } = useTranslation('fork');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const unlock = async event => {
    event.preventDefault();
    if (!secret || busy) return;
    setBusy(true);
    setError('');
    try {
      await forkRequest('/api/fork/tablet/unlock', { method: 'POST', body: { secret } });
      onPass();
    } catch (failure) {
      setSecret('');
      setError(
        failure?.status === 401
          ? t('tablet.guard.wrong')
          : failure?.status === 429
            ? t('tablet.guard.locked')
            : t('tablet.guard.unreachable')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={t(`tablet.guard.title.${purpose}`)}
      kicker={t('tablet.kicker')}
      onClose={onClose}
      labelledBy="fork-tablet-guard-title"
    >
      {guard === 'pin' ? (
        <form className="fork-tablet-pin" onSubmit={unlock}>
          <p>{t('tablet.guard.pinIntro')}</p>
          <label>
            <span><KeyRound size={16} /> {t('tablet.guard.pinLabel')}</span>
            <input
              type="password"
              value={secret}
              onChange={event => setSecret(event.target.value)}
              autoComplete="off"
              autoFocus
              maxLength={100}
            />
          </label>
          {error && <p className="fork-tablet-error" role="alert">{error}</p>}
          <div className="fork-tablet-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              {t('tablet.cancel')}
            </button>
            <button type="submit" className="btn-primary" disabled={!secret || busy}>
              <LockOpen size={18} /> {t('tablet.guard.unlock')}
            </button>
          </div>
        </form>
      ) : (
        <div className="fork-tablet-pin">
          <p>{t('tablet.guard.holdIntro')}</p>
          <HoldButton label={t('tablet.guard.hold')} onDone={onPass} />
          <div className="fork-tablet-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              {t('tablet.cancel')}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function Toggle({ checked, onChange, label, hint, disabled = false }) {
  return (
    <label className={`fork-tablet-toggle ${disabled ? 'is-disabled' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={event => onChange(event.target.checked)}
      />
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

/** Settings of this device. `tabs` are the sections this profile may open. */
export function TabletSettingsSheet({ tabs, isWall, onClose, onLeave, onSwitchProfile }) {
  const { t } = useTranslation('fork');
  const settings = useTabletSettings();
  const server = useTabletServerState();
  const chosen = useMemo(
    () => new Set(tabletSections(settings, tabs).map(tab => tab.id)),
    [settings, tabs]
  );
  const wakeLockAvailable = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  const toggleSection = id => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateTabletSettings({
      sections: tabs.filter(tab => next.has(tab.id)).map(tab => tab.id)
    });
  };

  return (
    <Sheet
      wide
      title={t('tablet.settings.title')}
      kicker={t('tablet.kicker')}
      onClose={onClose}
      labelledBy="fork-tablet-settings-title"
    >
      <p className="fork-tablet-note">{t('tablet.settings.deviceNote')}</p>

      <div className="fork-tablet-settings">
        <fieldset>
          <legend>{t(isWall ? 'tablet.settings.leavingWall' : 'tablet.settings.leaving')}</legend>
          <div className="fork-tablet-choices">
            {EXIT_GUARDS.map(guard => (
              <label
                key={guard}
                className={`fork-tablet-choice ${settings.exitGuard === guard ? 'is-active' : ''}`}
              >
                <input
                  type="radio"
                  name="fork-tablet-guard"
                  checked={settings.exitGuard === guard}
                  onChange={() => updateTabletSettings({ exitGuard: guard })}
                />
                <span>
                  <strong>{t(`tablet.settings.guard.${guard}.label`)}</strong>
                  <small>{t(`tablet.settings.guard.${guard}.hint`)}</small>
                </span>
              </label>
            ))}
          </div>
          {settings.exitGuard === 'pin' && server.loaded && !server.parentPinSet && (
            <p className="fork-tablet-note">{t('tablet.settings.noParentPin')}</p>
          )}
        </fieldset>

        <fieldset>
          <legend>{t('tablet.settings.allowed')}</legend>
          {isWall ? (
            <>
              <p className="fork-tablet-note">{t('tablet.settings.wallNote')}</p>
              <ul className="fork-tablet-facts">
                {['checkTasks', 'checkShopping', 'addShopping'].map(key => (
                  <li key={key} className={server.wall[key] ? 'is-on' : 'is-off'}>
                    {server.wall[key] ? <Check size={16} /> : <X size={16} />}
                    {t(`tablet.permissions.${key}`)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="fork-tablet-toggles">
              {PERMISSIONS.map(key => (
                <Toggle
                  key={key}
                  checked={settings[key]}
                  onChange={value => updateTabletSettings({ [key]: value })}
                  label={t(`tablet.permissions.${key}`)}
                />
              ))}
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend>{t('tablet.settings.sections')}</legend>
          <p className="fork-tablet-note">{t('tablet.settings.sectionsHint')}</p>
          <div className="fork-tablet-chips">
            {tabs.map(tab => {
              const Icon = tab.icon;
              return (
                <label
                  key={tab.id}
                  className={`fork-tablet-chip ${chosen.has(tab.id) ? 'is-active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={chosen.has(tab.id)}
                    onChange={() => toggleSection(tab.id)}
                  />
                  <Icon size={17} /> {tab.label}
                </label>
              );
            })}
          </div>
        </fieldset>

        <TabletPeopleSettings />

        <fieldset>
          <legend>{t('tablet.settings.display')}</legend>
          <div className="fork-tablet-row">
            <span>{t('tablet.settings.scale')}</span>
            <div className="fork-tablet-segments" role="group" aria-label={t('tablet.settings.scale')}>
              {SCALE_STEPS.map(step => (
                <button
                  type="button"
                  key={step}
                  className={settings.scale === step ? 'is-active' : ''}
                  aria-pressed={settings.scale === step}
                  onClick={() => updateTabletSettings({ scale: step })}
                >
                  {step}%
                </button>
              ))}
            </div>
          </div>
          <label className="fork-tablet-row">
            <span>{t('tablet.settings.idle')}</span>
            <select
              value={settings.idleMinutes}
              onChange={event => updateTabletSettings({ idleMinutes: Number(event.target.value) })}
            >
              {IDLE_MINUTES.map(minutes => (
                <option key={minutes} value={minutes}>
                  {minutes
                    ? t('tablet.settings.idleMinutes', { count: minutes })
                    : t('tablet.settings.idleNever')}
                </option>
              ))}
            </select>
          </label>
          <Toggle
            checked={settings.keepAwake && wakeLockAvailable}
            disabled={!wakeLockAvailable}
            onChange={value => updateTabletSettings({ keepAwake: value })}
            label={t('tablet.settings.keepAwake')}
            hint={wakeLockAvailable
              ? t('tablet.settings.keepAwakeHint')
              : t('tablet.settings.keepAwakeUnavailable')}
          />
        </fieldset>
      </div>

      <div className="fork-tablet-actions">
        {isWall ? (
          <button type="button" className="btn-secondary" onClick={onSwitchProfile}>
            <Users size={18} /> {t('tablet.settings.switchProfile')}
          </button>
        ) : (
          <button type="button" className="btn-secondary" onClick={onLeave}>
            <LogOut size={18} /> {t('tablet.settings.leave')}
          </button>
        )}
        <button type="button" className="btn-primary" onClick={onClose}>
          <Check size={18} /> {t('tablet.settings.done')}
        </button>
      </div>
    </Sheet>
  );
}

function sameName(left, right) {
  return String(left || '').trim().toLocaleLowerCase() ===
    String(right || '').trim().toLocaleLowerCase();
}

/** Large, touch-friendly "add to the shopping list" for every tablet profile. */
export function TabletAddShoppingSheet({ onClose }) {
  const { t } = useTranslation('fork');
  const family = useFamily();
  // This sheet is itself what the "add to the list" permission allows, so it
  // may put a ticked item back even where ticking is switched off.
  const actions = family.forkUnguarded || family;
  const { activeHousehold, shoppingItems, showToast } = family;
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState([]);
  const inputRef = useRef(null);

  const householdItems = useMemo(
    () => shoppingItems.filter(item => (item.household || 'familie') === activeHousehold),
    [activeHousehold, shoppingItems]
  );
  const suggestions = useMemo(() => {
    const query = name.trim().toLocaleLowerCase();
    const seen = new Set();
    return householdItems
      .filter(item => !item.isSelected || item.inCart)
      .filter(item => !query || String(item.name || '').toLocaleLowerCase().includes(query))
      .filter(item => {
        const key = String(item.name || '').toLocaleLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) =>
        Number(right.updatedAt || right.createdAt || 0) -
        Number(left.updatedAt || left.createdAt || 0)
      )
      .slice(0, 12);
  }, [householdItems, name]);

  const add = async (itemName, itemQuantity = '') => {
    const cleanName = String(itemName || '').trim();
    if (!cleanName || busy) return;
    setBusy(true);
    try {
      const existing = householdItems.find(item => sameName(item.name, cleanName));
      let result;
      if (existing && existing.isSelected && !existing.inCart) {
        showToast(
          t('tablet.addShopping.alreadyTitle'),
          t('tablet.addShopping.alreadyMessage', { name: existing.name }),
          'info'
        );
        result = existing;
      } else if (existing && existing.source !== 'bring' && !itemQuantity) {
        result = existing.isSelected
          ? await actions.toggleShoppingInCart(existing.id)
          : await actions.toggleShoppingSelected(existing.id);
      } else {
        result = await actions.addShoppingItem({
          name: cleanName,
          ...(itemQuantity ? { quantity: itemQuantity } : {})
        });
      }
      if (result) {
        setAdded(previous => [cleanName, ...previous.filter(entry => !sameName(entry, cleanName))].slice(0, 6));
        setName('');
        setQuantity('');
      }
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <Sheet
      wide
      title={t('tablet.addShopping.title')}
      kicker={t('tablet.kicker')}
      onClose={onClose}
      labelledBy="fork-tablet-add-title"
    >
      <form
        className="fork-tablet-add"
        onSubmit={event => {
          event.preventDefault();
          void add(name, quantity.trim());
        }}
      >
        <label className="fork-tablet-add-name">
          <span>{t('tablet.addShopping.name')}</span>
          <input
            ref={inputRef}
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder={t('tablet.addShopping.namePlaceholder')}
            maxLength={120}
            autoFocus
            autoComplete="off"
            enterKeyHint="done"
          />
        </label>
        <label className="fork-tablet-add-quantity">
          <span>{t('tablet.addShopping.quantity')}</span>
          <input
            value={quantity}
            onChange={event => setQuantity(event.target.value)}
            placeholder={t('tablet.addShopping.quantityPlaceholder')}
            maxLength={40}
            autoComplete="off"
          />
        </label>
        <button type="submit" className="btn-primary" disabled={!name.trim() || busy}>
          <Plus size={20} /> {t('tablet.addShopping.add')}
        </button>
      </form>

      {suggestions.length > 0 && (
        <div className="fork-tablet-suggestions">
          <span className="fork-tablet-kicker">{t('tablet.addShopping.again')}</span>
          <div className="fork-tablet-chips">
            {suggestions.map(item => (
              <button
                type="button"
                key={item.id}
                className="fork-tablet-chip"
                disabled={busy}
                onClick={() => void add(item.name)}
              >
                <span aria-hidden="true">{displayShoppingItemIcon(item.name, item.icon)}</span>
                {item.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {added.length > 0 && (
        <p className="fork-tablet-added" role="status">
          <ShoppingBag size={17} /> {t('tablet.addShopping.added', { items: added.join(', ') })}
        </p>
      )}

      <div className="fork-tablet-actions">
        <button type="button" className="btn-primary" onClick={onClose}>
          <Check size={18} /> {t('tablet.settings.done')}
        </button>
      </div>
    </Sheet>
  );
}
