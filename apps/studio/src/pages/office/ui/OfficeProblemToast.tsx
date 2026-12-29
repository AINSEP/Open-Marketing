import { Toast, useT } from '@jini-ai/ui';
import type { OfficeProblem } from '../model/office-problem.hooks.js';

/** A failed save or command in an Office editor. It stays until the failure is over, or can be closed if nothing is at stake. */
export function OfficeProblemToast({ problem, dismiss }: { problem: OfficeProblem; dismiss: () => void }) {
  const t = useT();
  return <div className="om-office__toast">
    <Toast className="connection-toast" tone="error" role="alert" ttlMs={0} message={t(problem.message)}
      actionLabel={problem.actionLabel && t(problem.actionLabel)} onAction={problem.run} onDismiss={problem.keep ? undefined : dismiss} />
  </div>;
}
