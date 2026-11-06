import { useTracking } from '../model/tracking.hooks.js';
import type { TrackingCampaignKey, TrackingProps, TrackingTemplate } from '../model/tracking.hooks.js';

type Tracking = ReturnType<typeof useTracking>;

/** Existing Measure setup panel: generate, copy, check evidence and explicitly select a fallback. */
export function TrackingPage(props: TrackingProps) {
  const tracking = useTracking(props);
  return <section className="measure-panel" aria-label="Tracking setup" aria-busy={tracking.busy}>
    <p>Generate tracking code for your website, then check for recent activity received by OM.</p>
    <details className="measure-disclosure"><summary>Website routing requirements</summary>
      <p>On your HTTPS website, proxy these paths to your Open Marketing server: <code>/c</code>, <code>/web-events.js</code>, <code>/consent</code>, <code>/consent/client.min.js</code> and <code>/f/*</code>.</p>
    </details>
    <form data-agent-element="tracking-generate" onSubmit={tracking.generate}>
      <fieldset className="measure-fields" disabled={tracking.busy}>
        <legend className="sr-only">Generate tracking setup</legend>
        <label>Destination URL<input data-agent-element="tracking-change-destination" type="url" required maxLength={2048} value={tracking.destinationUrl} onChange={tracking.changeDestination} placeholder="https://your-site.com/landing" aria-describedby="tracking-destination-help" /></label>
        <p id="tracking-destination-help" className="measure-help">The HTTPS page visitors reach from your campaign.</p>
        <details className="measure-disclosure"><summary data-agent-element="tracking-attribution">Campaign attribution (optional, up to 2)</summary>
          <p className="measure-help">Link this page to a campaign using its plugin, account and campaign IDs. Leave unused rows blank.</p>
          <CampaignKeyFields index={0} value={tracking.campaignKeys[0]!} onChange={tracking.changeKeys} />
          <CampaignKeyFields index={1} value={tracking.campaignKeys[1]!} onChange={tracking.changeKeys} />
        </details>
        <label className="measure-checkbox"><input data-agent-element="tracking-change-consent-banner" type="checkbox" checked={tracking.consentBanner} onChange={tracking.changeConsentBanner} /><span>Show OM consent banner (turn off if your site has its own consent manager)</span></label>
        <div className="measure-actions"><button data-agent-element="tracking-generate-setup" className="primary-button" type="submit">Generate setup</button></div>
        <div className="measure-subsection">
          <h3>Check installation</h3>
          <p className="measure-help">Check for recent tracking activity, or choose a published hosted form as a fallback.</p>
          <div className="measure-inline-fields">
            <label>Fallback form slug (optional)<input data-agent-element="tracking-change-fallback" maxLength={100} value={tracking.fallbackSlug} onChange={tracking.changeFallback} aria-describedby="tracking-fallback-help" /></label>
            <button data-agent-element="tracking-check-readiness" type="button" onClick={tracking.checkReadiness}>Check readiness</button>
          </div>
          <p id="tracking-fallback-help" className="measure-help">The short name in your hosted form’s URL, such as “contact”.</p>
        </div>
      </fieldset>
    </form>
    {tracking.busy && <p className="measure-notice" role="status">Checking tracking…</p>}
    {tracking.error && <p className="error-notice" role="alert">{tracking.error}</p>}
    {tracking.setup && <div className="measure-subsection measure-stack">
      <h3>Install your tracking code</h3>
      <p>Install this JavaScript on your destination. Nothing is collected and no tag runs until the visitor accepts marketing consent and the choice is stored.</p>
      <div className="measure-form-grid">
        <label>Consent banner head (put in &lt;head&gt;)<textarea className="measure-code" readOnly rows={4} value={tracking.setup.consentBanner.head} /></label>
        <label>Consent banner body (put before &lt;/body&gt;)<textarea className="measure-code" readOnly rows={4} value={tracking.setup.consentBanner.body} /></label>
      </div>
      <p>Own consent manager: call <code>window.omGrantConsent()</code> after the visitor accepts. Withdrawal: add a footer link with class <code>jini-consent-reopen</code> (or call <code>window.jiniConsent.open()</code>); withdrawing stops collection and clears OM's visit cookie.</p>
      <label>Installation source<textarea className="measure-code" readOnly rows={8} ref={tracking.sourceRef} value={tracking.setup.source} /></label>
      <div className="measure-actions"><button data-agent-element="tracking-select-source" type="button" onClick={tracking.selectSource}>Select source to copy</button><p>Copy the selected source with your browser’s Copy command.</p></div>
      <ul className="measure-templates" aria-label="Campaign URL templates">{tracking.setup.campaignUrlTemplates.map(renderTemplate)}</ul>
    </div>}
    {tracking.readiness && <div className="measure-subsection measure-stack">
      <h3>Tracking activity</h3>
      <p className="measure-notice" role="status">Collector: {tracking.readiness.status}</p>
      <p>Recent collector evidence does not prove vendor delivery or website reachability.</p>
      {tracking.readiness.fallbackUrl && <div className="measure-actions"><p>Published fallback: <a href={tracking.readiness.fallbackUrl}>{tracking.readiness.fallbackUrl}</a></p><button data-agent-element="tracking-select-fallback" type="button" onClick={tracking.selectFallback}>Use hosted form</button></div>}
    </div>}
  </section>;
}

/** Two fixed optional rows share native labels and the same bounded change handler. */
function CampaignKeyFields(props: { index: number; value: TrackingCampaignKey; onChange: Tracking['changeKeys'] }) {
  return <fieldset className="measure-campaign-row">
    <legend>Campaign {props.index + 1}</legend>
    <div className="measure-form-grid">
      <label>Plugin ID<input data-agent-element={"tracking-pluginId-" + props.index} name="pluginId" data-row={props.index} maxLength={256} value={props.value.pluginId} onChange={props.onChange} /></label>
      <label>Account ID<input data-agent-element={"tracking-accountId-" + props.index} name="accountId" data-row={props.index} maxLength={256} value={props.value.accountId} onChange={props.onChange} /></label>
      <label>Campaign ID<input data-agent-element={"tracking-vendorCampaignId-" + props.index} name="vendorCampaignId" data-row={props.index} maxLength={256} value={props.value.vendorCampaignId} onChange={props.onChange} /></label>
    </div>
  </fieldset>;
}

/** React's map ABI; template text is escaped by React and never executed. */
const renderTemplate = ((item: TrackingTemplate, index: number) =>
  <li key={index}><strong>{item.campaignKey.pluginId} / {item.campaignKey.vendorCampaignId}</strong><pre>{item.template}</pre></li>
) satisfies Parameters<TrackingTemplate[]['map']>[0];
