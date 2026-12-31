import { useEffect, useState } from 'react';
import type { AudienceEmails } from '@open-marketing/contracts';
import { useProjectionRevision } from '../../../shared/api/projections.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

type Request = { subjectIds: string[]; revision: number; read: StudioApiPort['audienceEmails'] };
type Result = Request & { emails: AudienceEmails | null };

/** Drop old addresses as soon as the list or settings revision changes. */
export function useAudienceEmails({ api, runtime, subjectIds, loaded }: { api: StudioApiPort; runtime: StudioRuntime; subjectIds: string[]; loaded: boolean }) {
  const revision = useProjectionRevision({ revisions: api.projections, projection: 'assistant-settings' });
  const read = api.audienceEmails;
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    if (!read || !loaded) return;
    const controller = runtime.abort();
    const save = ({ emails }: { emails: Result['emails'] }) => {
      if (!controller.signal.aborted) setResult({ subjectIds, revision, read, emails });
    };
    void read({ subjectIds, signal: controller.signal }).then(
      outcome => save({ emails: outcome.ok ? outcome.value : null }),
      () => /* An unavailable address list differs from an empty audience. */ save({ emails: null }),
    );
    return () => controller.abort();
  }, [read, runtime, subjectIds, revision, loaded]);
  const current = result?.subjectIds === subjectIds && result.revision === revision && result.read === read ? result.emails : undefined;
  return {
    bySubject: current?.enabled ? new Map(current.items.map(({ subjectId, email }) => [subjectId, email])) : null,
    failed: current === null,
  };
}
