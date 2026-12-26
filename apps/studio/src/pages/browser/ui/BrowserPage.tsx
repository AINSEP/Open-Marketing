import { RemixIcon, useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui/admin-widgets';
import { IconButton, Select as KitSelect } from '@jini-ai/ui-kit/react';
import { useId } from 'react';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { browserCompanion, type BrowserCompanion } from '../../../shared/ui/browser-onboarding.rules.js';
import { selectChange } from '../../../shared/ui/select-change.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { useBrowserPage } from '../model/browser.hooks.js';
import type { BrowserFieldRow, BrowserPageModel, BrowserPageProps, BrowserPostingAccountRow, BrowserSiteRow, BrowserTabRow } from '../model/browser.hooks.js';
import './browser.css';

/** Owner controls for the assistant's browser: Stop all, take over, site rules and the backend choice. */
export function BrowserPage(props: BrowserPageProps) {
  return <FetchQueryProvider><BrowserContent {...props} /></FetchQueryProvider>;
}

function BrowserContent(props: BrowserPageProps) {
  const t = useT();
  const page = useBrowserPage(props);
  const companion = browserCompanion({ inventory: page.backends });
  return <div className="om-browser">
    {page.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={page.error} onRetry={page.retry} /> : page.error && <p role="alert" className="error-notice">{page.error}</p>}
    {(page.ready || !page.retry) && <StatusCard page={page} />}
    {companion && <CompanionCard {...companion} />}
    {page.ready && <TabsCard page={page} />}
    {page.postingAccounts.length > 0 && <PostingAccountsCard rows={page.postingAccounts} />}
    {page.ready && <SitesCard page={page} />}
    {page.ready && <BackendCard page={page} />}
  </div>;
}

function CompanionCard({ label, installation, installUrl, companionName }: BrowserCompanion) {
  const t = useT();
  const name = companionName ?? label;
  return <section className="settings-card" aria-labelledby="browser-companion">
    <h2 id="browser-companion">{label}</h2>
    <p>{t('Let the assistant use sites you’re already signed in to in your browser.')}</p>
    {installation === 'installed' && <p>{t('{name} is installed.', { name })}</p>}
    {installation === 'unavailable' && <p>{t('Could not check whether {name} is installed.', { name })}</p>}
    {installUrl && installation !== 'installed' && <a className="om-browser-install" href={installUrl} target="_blank" rel="noreferrer">{t('Install {name}', { name })}</a>}
  </section>;
}

function StatusCard(props: { page: BrowserPageModel }) {
  const t = useT();
  const { page } = props;
  return <section className="settings-card om-browser-status" aria-label={t("Browser status")} data-stopped={page.stopped}>
    {page.ready ? <div>
      <h2>{page.stopped ? t("Stopped") : t("Ready to use")}</h2>
      <p>{page.backend ? t("Browser: {name}", { name: page.backend }) : t("No browser chosen. Pick one below.")}</p>
      {page.stopped && <p>{t("The assistant can't use the browser until you resume.")}</p>}
    </div> : page.busy ? <p role="status">{t("Loading browser…")}</p> : null}
    {page.stopped
      ? <button type="button" className="primary-button om-browser-big" data-agent-element="browser-resume" onClick={page.onResume} disabled={page.busy}>{t("Resume browser actions")}</button>
      : <BrowserStopButton stop={page.onStop} />}
  </section>;
}

export function BrowserStopButton({ stop, disabled }: { stop: () => void; disabled?: boolean }) {
  const t = useT();
  return <button type="button" className="om-browser-big om-browser-stop" data-agent-element="browser-stop-all" onClick={stop} disabled={disabled}>{t('Stop all browser actions')}</button>;
}

function TabsCard(props: { page: BrowserPageModel }) {
  const t = useT();
  return <section className="settings-card" aria-label={t("Open tabs")}>
    <h2>{t("Open tabs")}</h2>
    {props.page.tabs.length === 0 ? <p>{t("No tabs open.")}</p> : <ul className="om-browser-list">{props.page.tabs.map(renderTab)}</ul>}
  </section>;
}

/** React map ABI; handlers come from the model. */
const renderTab = ((row: BrowserTabRow) => <TabRow key={row.tab.tabId} {...row} />) satisfies Parameters<BrowserTabRow[]['map']>[0];

function TabRow(props: BrowserTabRow) {
  const t = useT();
  const site = props.tab.origin ?? t("Unknown page");
  const mine = props.tab.controller === 'user';
  const control = mine ? t("You are in control") : props.stopped ? t("Stopped") : t("Assistant in control");
  return <li>
    <span><strong>{site}</strong> <span className="om-browser-muted">{control}</span></span>
    <button type="button" ref={props.focusRef} data-agent-element={props.handle} onClick={props.onToggle}
      aria-label={mine ? t("Hand back {site}", { site }) : t("Take over {site}", { site })}>{mine ? t("Hand back") : t("Take over")}</button>
  </li>;
}

function PostingAccountsCard({ rows }: { rows: BrowserPostingAccountRow[] }) {
  const t = useT();
  return <section className="settings-card" aria-labelledby="browser-posting-accounts">
    <h2 id="browser-posting-accounts">{t('Saved posting accounts')}</h2>
    <ul className="om-browser-list">{rows.map(renderPostingAccount)}</ul>
  </section>;
}

function renderPostingAccount(row: BrowserPostingAccountRow) {
  return <PostingAccountRow key={row.origin} {...row} />;
}

function PostingAccountRow({ origin, account, busy, onRemove }: BrowserPostingAccountRow) {
  const t = useT();
  const site = URL.parse(origin)?.host || t('Unknown page');
  return <li>
    <span><strong>{site}</strong> <span className="om-browser-muted">{account.handle}</span></span>
    <IconButton variant="ghost" className="om-icon-button" onPress={onRemove} disabled={busy} label={t('Remove posting account for {site}', { site })}><RemixIcon name="close-line" size={18} /></IconButton>
  </li>;
}

function SitesCard(props: { page: BrowserPageModel }) {
  const t = useT();
  const { siteForm, sites, busy } = props.page;
  return <section className="settings-card" aria-label={t("Site rules")}>
    <h2>{t("Site rules")}</h2>
    <p>{t("Sites not listed here are allowed.")}</p>
    <form className="om-browser-row" onSubmit={siteForm.onSubmit}>
      <label>{t("Site address")}<input type="url" required placeholder="https://example.com" data-agent-element="browser-site-url" value={siteForm.url} onChange={siteForm.onUrl} /></label>
      <label>{t("Rule")}<Select aria-label={t("Rule")} agentHandle="browser-site-mode" value={siteForm.mode} onChange={selectChange({ change: siteForm.onMode })} options={siteForm.options} disabled={busy} translate={t} /></label>
      <button type="submit" className="primary-button" data-agent-element="browser-site-add" disabled={busy}>{t("Add rule")}</button>
    </form>
    {sites.length === 0 ? <p>{t("No site rules yet.")}</p> : <ul className="om-browser-list">{sites.map(renderSite)}</ul>}
  </section>;
}

const renderSite = ((row: BrowserSiteRow) => <SiteRow key={row.origin} {...row} />) satisfies Parameters<BrowserSiteRow[]['map']>[0];

function SiteRow(props: BrowserSiteRow) {
  const t = useT();
  return <li>
    <span><strong>{props.origin}</strong> <span className="om-browser-muted">{props.mode === 'block' ? t("Blocked") : t("Read only")}</span></span>
    <button type="button" data-agent-element={props.handle} onClick={props.onRemove} aria-label={t("Remove {site}", { site: props.origin })}>{t("Remove")}</button>
  </li>;
}

function BackendCard(props: { page: BrowserPageModel }) {
  const t = useT();
  const { backendForm, busy } = props.page;
  return <section className="settings-card" aria-label={t("Which browser the assistant uses")}>
    <h2>{t("Which browser the assistant uses")}</h2>
    <form className="om-browser-form" onSubmit={backendForm.onSubmit}>
      <label>{t("Browser")}<Select aria-label={t("Browser")} agentHandle="browser-backend" value={backendForm.picked} onChange={selectChange({ change: backendForm.onPick })} options={backendForm.options} disabled={busy} translate={t} /></label>
      {backendForm.fields.map(renderField)}
      <button type="submit" className="primary-button" data-agent-element="browser-backend-save" disabled={busy || backendForm.formLoading}>{t("Save browser settings")}</button>
    </form>
  </section>;
}

const renderField = ((row: BrowserFieldRow) => <FieldRow key={row.field.name} {...row} />) satisfies Parameters<BrowserFieldRow[]['map']>[0];

/** Plugin-declared fields: labels and hints are the plugin's own text. */
function FieldRow(props: BrowserFieldRow) {
  const { field } = props;
  const hintId = useId();
  if (field.values) return <div className="om-browser-field">
    <KitSelect className="jini-input" label={field.label} agentHandle={props.handle}
      attrs={{ 'aria-describedby': field.hint ? hintId : undefined }}
      value={props.value || field.default || ''} onValueChange={props.onValueChange}
      required={field.required} options={field.values.map(fieldOption)} />
    {field.hint && <small id={hintId} className="om-browser-muted">{field.hint}</small>}
  </div>;
  return <label>{field.label}
    <input data-agent-element={props.handle} value={props.value} placeholder={field.default} onChange={props.onChange} required={field.required} />
    {field.hint && <small className="om-browser-muted">{field.hint}</small>}
  </label>;
}

const fieldOption = ((value: string) => ({ value, label: value })) satisfies Parameters<string[]['map']>[0];
