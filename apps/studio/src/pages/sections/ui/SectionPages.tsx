import { useT } from '@jini-ai/ui';
import type { ReactNode } from 'react';
import './settings-page.css';
import { PageTabs, PageTabIcon, type PageSection } from '../../../shared/ui/index.js';

export function MeasureSections(props: { readonly tracking: ReactNode; readonly results: ReactNode }) {
  const t = useT();
  return <PageTabs page="measure" tabs={[
    { id: 'tracking-setup', label: t("Tracking setup"), icon: <PageTabIcon path="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2" />, content: props.tracking },
    { id: 'campaign-results', label: t("Campaign results"), icon: <PageTabIcon path="M4 20V10 M12 20V4 M20 20v-7" />, content: props.results },
  ]} />;
}

export function SettingsSections(props: {
  readonly contributions: readonly PageSection[];
  readonly localAccess?: ReactNode;
  readonly chartRenderer?: ReactNode;
  readonly developer: ReactNode;
  readonly language?: ReactNode;
}) {
  const t = useT();
  return <div className="settings-page"><PageTabs page="settings" tabs={[
    ...(props.localAccess ? [{ id: 'local-access', label: t('Local access'), content: props.localAccess }] : []),
    ...(props.chartRenderer ? [{ id: 'chart-renderer', label: t('Chart renderer'), content: props.chartRenderer }] : []),
    ...props.contributions,
    ...(props.language ? [{ id: 'language', label: t('Language'), icon: <PageTabIcon path="M2 5h12 M8 2v3 M5 8c2 4 5 7 9 9 M11 5c-1 5-4 9-8 12 M13 22l5-11 5 11 M15 18h6" />, content: props.language }] : []),
    { id: 'developer', label: t('Developer'), icon: <PageTabIcon path="m8 7-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16" />, content: props.developer },
  ]} /></div>;
}

export function ActivitySections(props: { readonly leads: ReactNode; readonly alerts: ReactNode; readonly activity: ReactNode }) {
  const t = useT();
  return <PageTabs page="activity" tabs={[
    { id: 'leads', label: t("Leads"), icon: <PageTabIcon path="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 8v6 M17 11h6" />, content: props.leads },
    { id: 'alerts', label: t("Alerts"), icon: <PageTabIcon path="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4" />, content: props.alerts },
    { id: 'activity', label: t("Activity"), icon: <PageTabIcon path="M2 12h5l3-9 4 18 3-9h5" />, content: props.activity },
  ]} />;
}
