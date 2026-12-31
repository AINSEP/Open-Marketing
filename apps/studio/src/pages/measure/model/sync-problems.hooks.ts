/** Words for the connected accounts whose results cannot be fetched; the server decides which. */
import { useEffect, useState } from 'react';
import { useI18n } from '@jini-ai/ui';
import type { SyncProblem } from '@open-marketing/contracts';
import { connectionOptions, readAdConnections, type NamedOption } from '../../../entities/integrations/index.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export type SyncNoticesProps = { api: StudioApiPort; runtime: StudioRuntime };
type Copy = Pick<ReturnType<typeof useI18n>, 'locale' | 't'>;
type Read = { problems: SyncProblem[]; names: NamedOption[] };
const nothing: Read = { problems: [], names: [] };
const reasons: Record<SyncProblem['reason'], string> = {
  access_refused: 'The platform refused access.', sign_in_expired: 'The sign-in expired.',
  platform_unreachable: 'The platform could not be reached.', fetch_failed: 'Fetching keeps failing.',
};

async function readProblems({ api, runtime, signal }: SyncNoticesProps & { signal: AbortSignal }): Promise<Read> {
  const reply = await api.syncProblems?.({ signal });
  if (!reply?.ok || !reply.value.problems.length) return nothing;
  // The notice still shows, by connection id, when names cannot be read.
  const ads = await readAdConnections({ api, runtime, signal }).catch(() => { /* The caller falls back to the connection ID when names are unavailable. */ return null; });
  return { problems: reply.value.problems, names: connectionOptions({ connections: ads?.connections ?? [] }) };
}

function timeText({ value, locale }: { value: number; locale: string }) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value);
}

function noticeView({ problem, names, t, locale }: Copy & { problem: SyncProblem; names: NamedOption[] }) {
  const connection = names.find(option => option.value === problem.connectionId)?.label ?? problem.connectionId;
  const refused = problem.reason === 'access_refused' || problem.reason === 'sign_in_expired';
  return { id: JSON.stringify([problem.connectionId, problem.accountId]),
    title: t("Results can't be fetched for {connection}, account {account}.", { connection, account: problem.accountId }),
    details: [
      t(reasons[problem.reason]),
      problem.since === null ? '' : t('Since {since}.', { since: timeText({ value: problem.since, locale }) }),
      problem.lastSuccessAt === null ? t('No results have arrived yet.')
        : t('Last results arrived {last}.', { last: timeText({ value: problem.lastSuccessAt, locale }) }),
      refused ? t('Reconnect with a sign-in that has access, or disconnect.') : t('Check the connection, or disconnect it.'),
      problem.retrying ? t('Open Marketing still tries, less often.') : t('Nothing is fetched until you reconnect.'),
    ].filter(Boolean).join(' ') };
}

export type SyncNotice = ReturnType<typeof noticeView>;

/** Reads once per visit; unmount aborts the read.
 * @example useSyncNotices({ api, runtime })
 * @complexity <=100 accounts.
 */
export function useSyncNotices({ api, runtime }: SyncNoticesProps): SyncNotice[] {
  const { t, locale } = useI18n();
  const [read, setRead] = useState<Read>(nothing);
  useEffect(() => {
    const controller = runtime.abort();
    void readProblems({ api, runtime, signal: controller.signal }).catch(() => /* An unavailable diagnostic must not replace saved measurements. */ nothing)
      .then(next => { if (!controller.signal.aborted) setRead(next); });
    return () => controller.abort();
  }, [api, runtime]);
  return read.problems.map(problem => noticeView({ problem, names: read.names, t, locale }));
}
