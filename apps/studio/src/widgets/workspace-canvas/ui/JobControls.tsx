import { useT } from '@jini-ai/ui';
import type { ReactElement } from 'react';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { useJobControls, type JobControlsProps } from './JobControls.hooks.js';
import { jobLabel, jobStateLabel } from './job-labels.rules.js';

const { Button } = studioAdminKit.components;
type Row = ReturnType<typeof useJobControls>['jobs'][number];

/** Background jobs with Cancel for work that has not started, and Try again for a failed request. */
export function JobControls(props: JobControlsProps): ReactElement {
  const t = useT();
  const view = useJobControls(props);
  return <section className="settings-card job-controls" data-shell-surface="card" aria-label={t('Background jobs')} data-agent-element="activity-jobs">
    <div className="section-heading"><h2>{t('Background jobs')}</h2>
      <Button variant="secondary" onPress={view.refresh} disabled={view.busy}>{t('Refresh')}</Button></div>
    {view.loaded && view.jobs.length === 0 && <p>{t('No background jobs right now.')}</p>}
    {view.jobs.length > 0 && <ul className="job-list">{view.jobs.map(renderJob)}</ul>}
    {view.message && <p role="status">{t(view.message)}</p>}
    {view.retry && <Button variant="secondary" onPress={view.retry} disabled={view.busy}>{t('Try again')}</Button>}
  </section>;
}
function JobRow(props: { readonly job: Row }): ReactElement {
  const t = useT();
  const { job } = props;
  // The job ID stays a selection attribute; handler names, raw states and IDs are internal copy, not owner-facing text.
  return <li data-agent-selection="row" data-agent-selection-id={job.jobId}>
    <strong>{t(jobLabel(job))}</strong> <span className="row-status">{t(jobStateLabel(job))}</span>
    {job.cancel && <Button variant="secondary" onPress={job.cancel}>{t('Cancel job')}</Button>}
  </li>;
}
function renderJob(job: Row): ReactElement { return <JobRow key={job.jobId} job={job} />; }
