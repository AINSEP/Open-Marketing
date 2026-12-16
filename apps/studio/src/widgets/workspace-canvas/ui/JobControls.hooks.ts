import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';

export interface JobControlsProps { readonly api: StudioApiPort; readonly runtime: StudioRuntime }

const jobSchema = z.object({ jobId: z.string().min(1), operationId: z.string().min(1), handler: z.string(), state: z.string(), attempts: z.number().int().nonnegative() });
const pageSchema = z.object({ items: z.array(jobSchema).max(100), cursor: z.string().nullable() });
const cancelSchema = z.object({ cancelled: z.boolean() });
type Job = z.infer<typeof jobSchema>;
type Failed = { readonly action: 'list' } | { readonly action: 'cancel'; readonly jobId: string };
/** Only never-claimed work can be cancelled here; the server refuses anything already running. */
const cancellable = new Set(['pending', 'retry']);

/** Activity -> Operations hand controls over the same owner tools the assistant uses.
 * A failed list or cancel request keeps its target so Try again re-sends that request deliberately.
 */
export function useJobControls(props: JobControlsProps) {
  const operation = useAddonOperation(props);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState<Failed>();
  async function list(): Promise<void> {
    const page = await operation.run({ name: 'om_jobs_list', input: { limit: 25 }, schema: pageSchema });
    if (!page.ok) { setFailed({ action: 'list' }); setMessage(page.error.message); return; }
    setJobs(page.value.items); setLoaded(true); setFailed(undefined); setMessage('');
  }
  async function cancel(input: { jobId: string }): Promise<void> {
    const result = await operation.run({ name: 'om_jobs_cancel', input, schema: cancelSchema, target: input.jobId });
    if (!result.ok) { setFailed({ action: 'cancel', jobId: input.jobId }); setMessage(result.error.message); return; }
    await list();
    setMessage(result.value.cancelled ? 'Job cancelled.' : 'This job already started or finished, so it cannot be cancelled here.');
  }
  const retry = (): void => {
    if (!failed) return;
    void (failed.action === 'list' ? list() : cancel({ jobId: failed.jobId }));
  };
  // One read per API/runtime pair; Refresh and Try again are deliberate owner reads.
  useEffect(() => { void list(); }, [props.api, props.runtime]);
  return { jobs: jobs.map(job => ({ ...job, cancel: cancellable.has(job.state) ? () => { void cancel({ jobId: job.jobId }); } : undefined })),
    loaded, message, busy: operation.waiting, refresh: () => { void list(); }, retry: failed ? retry : undefined };
}
