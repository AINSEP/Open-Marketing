import type { ReactNode } from 'react';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';

/** Shell-owned sections are slots so this job does not import or edit app/shell. */
export function MeasureSections(props: { readonly tracking: ReactNode; readonly results: ReactNode }) {
  return <PageTabs page="measure" tabs={[
    { id: 'tracking-setup', label: 'Tracking setup', icon: <PageTabIcon path="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2" />, content: props.tracking },
    { id: 'campaign-results', label: 'Campaign results', icon: <PageTabIcon path="M4 20V10 M12 20V4 M20 20v-7" />, content: props.results },
  ]} />;
}

export function SettingsSections(props: { readonly appearance: ReactNode; readonly allowance: ReactNode; readonly developer: ReactNode }) {
  return <PageTabs page="settings" tabs={[
    { id: 'appearance', label: 'Appearance', icon: <PageTabIcon path="M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3a5 5 0 0 0 5-5c0-3-4-5-9-5 M7 8h.01 M12 6h.01 M17 8h.01" />, content: props.appearance },
    { id: 'allowance', label: 'Allowance', icon: <PageTabIcon path="M12 3v18 M17 6H9a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H6" />, content: props.allowance },
    { id: 'developer', label: 'Developer', icon: <PageTabIcon path="m8 7-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16" />, content: props.developer },
  ]} />;
}

export function ActivitySections(props: { readonly leads: ReactNode; readonly alerts: ReactNode; readonly activity: ReactNode }) {
  return <PageTabs page="activity" tabs={[
    { id: 'leads', label: 'Leads', icon: <PageTabIcon path="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 8v6 M17 11h6" />, content: props.leads },
    { id: 'alerts', label: 'Alerts', icon: <PageTabIcon path="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4" />, content: props.alerts },
    { id: 'activity', label: 'Activity', icon: <PageTabIcon path="M2 12h5l3-9 4 18 3-9h5" />, content: props.activity },
  ]} />;
}
