/** Owner words for background jobs. Server handler names and raw job states are internal
 * dispatch vocabulary, so the row names the work and its state in plain language instead. */
const handlerLabels: Readonly<Record<string, string>> = {
  'alerts.evaluate': 'Alert check', 'alerts.email': 'Alert email', 'alerts.weekly_report': 'Weekly report email',
  'alerts.new_lead': 'New lead', 'alerts.pause': 'Budget pause',
  'forms.accept': 'Form submission', 'creative.generate': 'Image generation', 'campaign.create': 'Campaign setup',
  'measure.sync_metrics': 'Metrics sync', 'measure.conversion': 'Conversion upload', 'organic.review': 'Scheduled post',
  'agent-plugin.invoke': 'Plugin task', 'agent-plugin.halt-stop': 'Stop request',
};
/** Handler families whose suffix names a variant (media.share.<action>, campaign.activate.<mode>). */
const familyLabels: ReadonlyArray<readonly [string, string]> = [['media.share.', 'Media sharing'], ['campaign.activate.', 'Campaign launch']];

const stateLabels: Readonly<Record<string, string>> = {
  pending: 'Waiting to start', leased: 'In progress', dispatching: 'In progress', retry: 'Will try again',
  succeeded: 'Finished', denied: 'Not allowed', failed: 'Did not finish', reconcile: 'Confirming the outcome', cancelled: 'Cancelled',
};

/** English source key for a job's work; unknown handlers read as a generic background task. */
export function jobLabel({ handler }: { handler: string }): string {
  return handlerLabels[handler] ?? familyLabels.find(([prefix]) => handler.startsWith(prefix))?.[1] ?? 'Background task';
}

/** English source key for a job state; an unrecognised state never shows its raw value. */
export function jobStateLabel({ state }: { state: string }): string {
  return stateLabels[state] ?? 'Status unknown';
}
