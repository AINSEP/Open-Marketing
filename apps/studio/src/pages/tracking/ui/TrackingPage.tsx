import { useI18n, useT } from '@jini-ai/ui';
import { InlineCopy } from '../../../widgets/workspace-canvas/index.js';
import { useTracking } from '../model/tracking.hooks.js';
import type { TrackingCampaignKey, TrackingProps, TrackingTemplate } from '../model/tracking.hooks.js';

const collectorStatuses = { missing: "missing", stale: "stale", ready: "ready" };

type Tracking = ReturnType<typeof useTracking>;

/** Existing Measure setup panel: generate, copy, check evidence and explicitly select a fallback. */
export function TrackingPage(props: TrackingProps) {
  const t = useT();
  const tracking = useTracking(props);
  return <section className="measure-panel" aria-label={t("Tracking setup")} aria-busy={tracking.busy}>
    <p>{t("Generate tracking code for your website, then check for recent activity received by OM.")}</p>
    <details className="measure-disclosure"><summary>{t("Website routing requirements")}</summary>
      <p><InlineCopy template={t("On your HTTPS website, proxy these paths to your Open Marketing server: {collector}, {script}, {consent}, {client} and {forms}.")} values={{ "{collector}": <code>/c</code>, "{script}": <code>/web-events.js</code>, "{consent}": <code>/consent</code>, "{client}": <code>/consent/client.min.js</code>, "{forms}": <code>/f/*</code> }} /></p>
    </details>
    <form data-agent-element="tracking-generate" onSubmit={tracking.generate}>
      <fieldset className="measure-fields" disabled={tracking.busy}>
        <legend className="sr-only">{t("Generate tracking setup")}</legend>
        <label>{t("Destination URL")}<input data-agent-element="tracking-change-destination" type="url" required maxLength={2048} value={tracking.destinationUrl} onChange={tracking.changeDestination} placeholder="https://your-site.com/landing" aria-describedby="tracking-destination-help" /></label>
        <p id="tracking-destination-help" className="measure-help">{t("The HTTPS page visitors reach from your campaign.")}</p>
        <details className="measure-disclosure"><summary data-agent-element="tracking-attribution">{t("Campaign attribution (optional, up to 2)")}</summary>
          <p className="measure-help">{t("Link this page to a campaign using its plugin, account and campaign IDs. Leave unused rows blank.")}</p>
          <CampaignKeyFields index={0} value={tracking.campaignKeys[0]!} onChange={tracking.changeKeys} />
          <CampaignKeyFields index={1} value={tracking.campaignKeys[1]!} onChange={tracking.changeKeys} />
        </details>
        <label className="measure-checkbox"><input data-agent-element="tracking-change-consent-banner" type="checkbox" checked={tracking.consentBanner} onChange={tracking.changeConsentBanner} /><span>{t("Show OM consent banner (turn off if your site has its own consent manager)")}</span></label>
        <div className="measure-actions"><button data-agent-element="tracking-generate-setup" className="primary-button" type="submit">{t("Generate setup")}</button></div>
        <div className="measure-subsection">
          <h3>{t("Check installation")}</h3>
          <p className="measure-help">{t("Check for recent tracking activity, or choose a published hosted form as a fallback.")}</p>
          <div className="measure-inline-fields">
            <label>{t("Fallback form slug (optional)")}<input data-agent-element="tracking-change-fallback" maxLength={100} value={tracking.fallbackSlug} onChange={tracking.changeFallback} aria-describedby="tracking-fallback-help" /></label>
            <button data-agent-element="tracking-check-readiness" type="button" onClick={tracking.checkReadiness}>{t("Check readiness")}</button>
          </div>
          <p id="tracking-fallback-help" className="measure-help">{t("The short name in your hosted form’s URL, such as “contact”.")}</p>
        </div>
      </fieldset>
    </form>
    {tracking.busy && <p className="measure-notice" role="status">{t("Checking tracking…")}</p>}
    {tracking.error && <p className="error-notice" role="alert">{tracking.error}</p>}
    {tracking.setup && <div className="measure-subsection measure-stack">
      <h3>{t("Install your tracking code")}</h3>
      <p>{t("Install this JavaScript on your destination. Nothing is collected and no tag runs until the visitor accepts marketing consent and the choice is stored.")}</p>
      <div className="measure-form-grid">
        <label>{t("Consent banner head (put in <head>)")}<textarea className="measure-code" readOnly rows={4} value={tracking.setup.consentBanner.head} /></label>
        <label>{t("Consent banner body (put before </body>)")}<textarea className="measure-code" readOnly rows={4} value={tracking.setup.consentBanner.body} /></label>
      </div>
      <p><InlineCopy template={t("Own consent manager: call {grant} after the visitor accepts. Withdrawal: add a footer link with class {reopen} (or call {open}); withdrawing stops collection and clears OM's visit cookie.")} values={{ "{grant}": <code>window.omGrantConsent()</code>, "{reopen}": <code>jini-consent-reopen</code>, "{open}": <code>window.jiniConsent.open()</code> }} /></p>
      <label>{t("Installation source")}<textarea className="measure-code" readOnly rows={8} ref={tracking.sourceRef} value={tracking.setup.source} /></label>
      <div className="measure-actions"><button data-agent-element="tracking-select-source" type="button" onClick={tracking.selectSource}>{t("Select source to copy")}</button><p>{t("Copy the selected source with your browser’s Copy command.")}</p></div>
      <ul className="measure-templates" aria-label={t("Campaign URL templates")}>{tracking.setup.campaignUrlTemplates.map(renderTemplate)}</ul>
    </div>}
    {tracking.readiness && <div className="measure-subsection measure-stack">
      <h3>{t("Tracking activity")}</h3>
      <p className="measure-notice" role="status">{t('Collector: {status}', { status: t(collectorStatuses[tracking.readiness.status]) })}</p>
      <p>{t("Recent collector evidence does not prove vendor delivery or website reachability.")}</p>
      {tracking.readiness.publishedForms.length > 0 && <ul aria-label={t("Published forms")}>{tracking.readiness.publishedForms.map(renderPublishedForm)}</ul>}
      {tracking.readiness.testUrl && <p><a href={tracking.readiness.testUrl}>{t("Open tagged test link")}</a></p>}
      {tracking.readiness.fallbackUrl && <div className="measure-actions"><p><InlineCopy template={t("Published fallback: {link}")} values={{ "{link}": <a href={tracking.readiness.fallbackUrl}>{tracking.readiness.fallbackUrl}</a> }} /></p><button data-agent-element="tracking-select-fallback" type="button" onClick={tracking.selectFallback}>{t("Use hosted form")}</button></div>}
    </div>}
  </section>;
}

function renderPublishedForm(form: NonNullable<Tracking['readiness']>['publishedForms'][number]) {
  return <li key={form.publicationId}><a href={form.url}>{form.slug}</a></li>;
}

/** Two fixed optional rows share native labels and the same bounded change handler. */
function CampaignKeyFields(props: { index: number; value: TrackingCampaignKey; onChange: Tracking['changeKeys'] }) {
  const { t, locale } = useI18n();
  return <fieldset className="measure-campaign-row">
    <legend>{t('Campaign {number}', { number: new Intl.NumberFormat(locale).format(props.index + 1) })}</legend>
    <div className="measure-form-grid">
      <label>{t("Plugin ID")}<input data-agent-element={"tracking-pluginId-" + props.index} name="pluginId" data-row={props.index} maxLength={256} value={props.value.pluginId} onChange={props.onChange} /></label>
      <label>{t("Account ID")}<input data-agent-element={"tracking-accountId-" + props.index} name="accountId" data-row={props.index} maxLength={256} value={props.value.accountId} onChange={props.onChange} /></label>
      <label>{t("Campaign ID")}<input data-agent-element={"tracking-vendorCampaignId-" + props.index} name="vendorCampaignId" data-row={props.index} maxLength={256} value={props.value.vendorCampaignId} onChange={props.onChange} /></label>
    </div>
  </fieldset>;
}

/** React's map ABI; template text is escaped by React and never executed. */
const renderTemplate = ((item: TrackingTemplate, index: number) =>
  <li key={index}><strong>{item.campaignKey.pluginId} / {item.campaignKey.vendorCampaignId}</strong><pre>{item.template}</pre></li>
) satisfies Parameters<TrackingTemplate[]['map']>[0];
