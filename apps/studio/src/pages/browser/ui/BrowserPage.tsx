import { useT } from '@jini-ai/ui';
import { useBrowserPage } from '../model/browser.hooks.js';
import type { BrowserFieldRow, BrowserPageModel, BrowserPageProps, BrowserSiteRow, BrowserTabRow } from '../model/browser.hooks.js';
import './browser.css';

/** Owner controls for the assistant's browser: Stop all, take over, site rules and the backend choice. */
export function BrowserPage(props: BrowserPageProps) {
  const t = useT();
  const page = useBrowserPage(props);
  return <div className="om-browser">
    <StatusCard page={page} />
    {page.error && <p role="alert" className="error-notice">{page.error}</p>}
    {page.busy && !page.ready && <p role="status">{t("Loading browser…")}</p>}
    {page.ready && <TabsCard page={page} />}
    {page.ready && <SitesCard page={page} />}
    {page.ready && <BackendCard page={page} />}
  </div>;
}

function StatusCard(props: { page: BrowserPageModel }) {
  const t = useT();
  const { page } = props;
  return <section className="settings-card om-browser-status" aria-label={t("Browser status")} data-stopped={page.stopped}>
    <div>
      <h2>{page.stopped ? t("Stopped") : t("Running")}</h2>
      <p>{page.backend ? t("Browser: {name}", { name: page.backend }) : t("No browser chosen. Pick one below.")}</p>
      {page.stopped && <p>{t("The assistant can't use the browser until you resume.")}</p>}
    </div>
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
  return <li>
    <span><strong>{site}</strong> <span className="om-browser-muted">{mine ? t("You are in control") : t("Assistant in control")}</span></span>
    <button type="button" data-agent-element={props.handle} onClick={props.onToggle}
      aria-label={mine ? t("Hand back {site}", { site }) : t("Take over {site}", { site })}>{mine ? t("Hand back") : t("Take over")}</button>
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
      <label>{t("Rule")}<select data-agent-element="browser-site-mode" value={siteForm.mode} onChange={siteForm.onMode}>
        <option value="read">{t("Read only")}</option><option value="block">{t("Blocked")}</option>
      </select></label>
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
  return <section className="settings-card" aria-label={t("Browser backend")}>
    <h2>{t("Browser backend")}</h2>
    <form className="om-browser-form" onSubmit={backendForm.onSubmit}>
      <label>{t("Backend")}<select data-agent-element="browser-backend" value={backendForm.picked} onChange={backendForm.onPick}>
        <option value="">{t("None")}</option>{backendForm.options.map(renderOption)}
      </select></label>
      {backendForm.fields.map(renderField)}
      <button type="submit" className="primary-button" data-agent-element="browser-backend-save" disabled={busy}>{t("Save browser settings")}</button>
    </form>
  </section>;
}

const renderOption = ((item: BrowserPageModel['backendForm']['options'][number]) => <option key={item.pluginId} value={item.pluginId}>{item.label}</option>) satisfies Parameters<BrowserPageModel['backendForm']['options'][number][]['map']>[0];
const renderField = ((row: BrowserFieldRow) => <FieldRow key={row.field.name} {...row} />) satisfies Parameters<BrowserFieldRow[]['map']>[0];

/** Plugin-declared fields: labels and hints are the plugin's own text. */
function FieldRow(props: BrowserFieldRow) {
  const { field } = props;
  return <label>{field.label}
    {field.values
      ? <select data-agent-element={props.handle} value={props.value || field.default || ''} onChange={props.onChange} required={field.required}>{field.values.map(renderValue)}</select>
      : <input data-agent-element={props.handle} value={props.value} placeholder={field.default} onChange={props.onChange} required={field.required} />}
    {field.hint && <small className="om-browser-muted">{field.hint}</small>}
  </label>;
}

const renderValue = ((value: string) => <option key={value} value={value}>{value}</option>) satisfies Parameters<string[]['map']>[0];
