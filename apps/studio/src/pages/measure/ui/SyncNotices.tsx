import { useT } from '@jini-ai/ui';
import { useSyncNotices, type SyncNotice, type SyncNoticesProps } from '../model/sync-problems.hooks.js';

/** Says which connected accounts have no results coming in, and where to fix that. */
export function SyncNotices(props: SyncNoticesProps) {
  const t = useT();
  const notices = useSyncNotices(props);
  if (!notices.length) return null;
  return <section className="measure-panel" aria-label={t("Results that can't be fetched")}>{notices.map(renderNotice)}</section>;
}
function renderNotice(notice: SyncNotice) {
  return <Notice key={notice.id} notice={notice} />;
}
function Notice({ notice }: { notice: SyncNotice }) {
  const t = useT();
  return <div className="measure-notice measure-warning" role="status">
    <p><strong>{notice.title}</strong></p>
    <p>{notice.details}</p>
    <a className="primary-button" href="#/addons/agent-plugins">{t("Reconnect or disconnect")}</a>
  </div>;
}
