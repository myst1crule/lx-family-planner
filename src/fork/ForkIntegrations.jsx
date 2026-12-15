// Fork: settings for the integrations this fork adds (API tokens, webhooks,
// Home Assistant sensors, shopping-list sync, Todoist, Google Calendar,
// tablets). Rendered once in the
// Parent center; everything else of the fork's UI lives in this folder.
import React, { useState } from 'react';
import { CalendarDays, CheckSquare, Home, Plug, ShoppingCart, Tablet, Webhook } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AutomationPanel from './AutomationPanel';
import GoogleCalendarPanel from './GoogleCalendarPanel';
import HomeAssistantBridgePanel from './HomeAssistantBridgePanel';
import TodoistPanel from './TodoistPanel';
import ShoppingSyncPanel from './ShoppingSyncPanel';
import TabletWallPanel from './tablet/TabletWallPanel';
import './fork.css';

const TABS = [
  { id: 'automation', icon: Webhook, Panel: AutomationPanel },
  { id: 'homeAssistant', icon: Home, Panel: HomeAssistantBridgePanel },
  { id: 'shopping', icon: ShoppingCart, Panel: ShoppingSyncPanel },
  { id: 'todoist', icon: CheckSquare, Panel: TodoistPanel },
  { id: 'google', icon: CalendarDays, Panel: GoogleCalendarPanel },
  { id: 'tablet', icon: Tablet, Panel: TabletWallPanel }
];

export default function ForkIntegrations() {
  const { t } = useTranslation('fork');
  const [active, setActive] = useState('automation');
  const { Panel } = TABS.find(tab => tab.id === active);

  return (
    <section className="admin-panel fork-integrations-panel" id="fork-integrations">
      <header className="admin-panel-header">
        <div>
          <span className="admin-section-kicker">{t('panel.kicker')}</span>
          <h2><Plug size={22} /> {t('panel.title')}</h2>
        </div>
      </header>
      <p className="admin-panel-intro">{t('panel.intro')}</p>

      <div className="fork-tabs" role="tablist">
        {TABS.map(({ id, icon: Icon }) => (
          <button
            type="button"
            role="tab"
            key={id}
            id={`fork-tab-${id}`}
            aria-selected={active === id}
            aria-controls="fork-tab-panel"
            className={active === id ? 'active' : ''}
            onClick={() => setActive(id)}
          >
            <Icon size={16} /> {t(`panel.tabs.${id}`)}
          </button>
        ))}
      </div>

      <div id="fork-tab-panel" role="tabpanel" aria-labelledby={`fork-tab-${active}`}>
        <Panel key={active} />
      </div>
    </section>
  );
}
