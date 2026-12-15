// Fork: how to add LX to Claude as a custom connector (server/fork/mcp.js).
import React from 'react';
import { Bot, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../context/FamilyContext';
import { copyText, serverOrigin } from './forkApi';

export default function ClaudeConnector() {
  const { t } = useTranslation('fork');
  const { showToast } = useFamily();
  const address = `${serverOrigin()}/api/fork/mcp`;
  const copy = async () => {
    if (await copyText(address)) showToast(t('common.copied'), '', 'success');
  };
  return (
    <section className="fork-section" id="fork-claude">
      <h3><Bot size={18} /> {t('claude.title')}</h3>
      <p className="fork-hint">{t('claude.intro')}</p>
      <div className="fork-secret-value">
        <code>{address}</code>
        <button type="button" onClick={copy}><Copy size={15} /> {t('common.copy')}</button>
      </div>
      {!address.startsWith('https://') && <p className="fork-hint">{t('claude.needsHttps')}</p>}
      <ol className="fork-hint">
        <li>{t('claude.stepToken')}</li>
        <li>{t('claude.stepConnector')}</li>
        <li>{t('claude.stepHeader')}</li>
      </ol>
    </section>
  );
}
