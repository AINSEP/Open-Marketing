import { useState } from 'react';
import { useI18n } from '@jini-ai/ui';
import { useFetchQuery } from '@jini-ai/ui/fetch-query';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';
import { displayName } from '../../../shared/api/addon-display-name.js';
import type { StudioRow } from '../../../shared/api/index.js';
import { useBrowserBackends } from '../../../shared/api/browser-backends.hooks.js';
import { browserCompanion } from '../../../shared/ui/browser-onboarding.rules.js';
import type { WorkspaceCanvasProps } from './WorkspaceCanvas.hooks.js';
import { formatMoney } from './WorkspaceCanvas.hooks.js';
import { readBrandRevision } from './BrandProfile.hooks.js';
import { overviewMedia, readOverviewAddons, readOverviewMediaFirstPage, readOverviewMediaRemaining, readSavedConnections } from './overview-reads.js';
import { newImageHref } from './NewGeneration.hooks.js';

const accountSetup = '#/addons/agent-plugins?tab=installed';
export const mediaLibraryHref = '#media-library?tab=library';
const actions = [
  { icon: 'megaphone-line', label: 'Make an ad', hint: 'Start a campaign with help from AI.',
    prompt: 'Help me draft a new ad campaign. Ask me what I want to promote and who I want to reach.' },
  { icon: 'line-chart-line', label: 'See how my ads are doing', hint: 'Check what you spent and what you got.',
    prompt: 'Show me how my ads did over the last 7 days. Summarize what I spent and what results I got.' },
] as const;
/** Opens the Creative -> Generations form directly instead of prefilling chat. */
export const imageAction = { icon: 'image-line', label: 'Create an image', hint: 'Make something for your next ad or post.', href: newImageHref } as const;
export const connectAction = { icon: 'plug-line', label: 'Connect an account', hint: 'Link an ad or social account.', href: accountSetup + '&account=all' } as const;
const statusLabels = new Map([
  ['draft', 'Draft'], ['paused', 'Paused · not spending'], ['partial', 'Not finished: open to complete'],
  ['unknown', 'Needs a check'], ['active', 'Running'],
]);
export type OverviewProps = Pick<WorkspaceCanvasProps, 'api' | 'runtime' | 'snapshot'> & {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  settings: AssistantSettingsStatus | null;
  onPrompt(input: { text: string }): void;
};

function readDismissed({ storage, key }: { storage: OverviewProps['storage']; key: string }): boolean {
  try { return storage?.getItem(key) === 'true'; }
  catch { return false; }
}

function useChecklistDismissal({ storage, workspace }: Pick<OverviewProps, 'storage'> & { workspace: string }) {
  const key = 'om.overview-checklist.v1:' + workspace;
  const [dismissed, setDismissed] = useState(() => readDismissed({ storage, key }));
  function dismiss() {
    setDismissed(true);
    try { storage?.setItem(key, 'true'); }
    catch { /* The current view can still dismiss it. */ }
  }
  return { dismissed, dismiss };
}

function setupSteps({ ad, social, ai, companion, brand, media }: Record<'ad' | 'social' | 'ai' | 'brand' | 'media', boolean | undefined> & { companion?: string }) {
  return [
    { complete: ad, label: 'Connect an ad account', href: accountSetup + '&account=ad' },
    { complete: social, label: 'Connect a social account', href: accountSetup + '&account=social' },
    { complete: ai, label: 'Set up AI', hint: 'Sign in or add an API key.', href: '#workspaces?setup=ai' },
    { complete: !companion, label: 'Install {name}', name: companion, hint: 'Let the assistant use sites you’re already signed in to in your browser.', href: '#browser' },
    { complete: brand, label: 'Add your brand details', href: '#creative?tab=brand-profile' },
    { complete: media, label: 'Upload your first media', href: mediaLibraryHref },
  ].filter(step => step.complete === false);
}

function channelName({ row, names, fallback }: { row: StudioRow; names: ReadonlyMap<string, string>; fallback: string }): string {
  const labels = row.channelIds?.flatMap(id => {
    const label = names.get(id);
    return label ? [label] : [];
  });
  return labels?.join(', ') || fallback;
}

function useSetupReads({ api, runtime, snapshot, settings, dismissed }: OverviewProps & { dismissed: boolean }) {
  const connected = snapshot.mode === 'connected';
  const showChecklist = connected && !dismissed;
  const { addons, media, tool } = api;
  const packages = useFetchQuery({ key: ['overview', 'addons'], fetch: () => readOverviewAddons({ api: addons! }) }, { enabled: connected && !!addons, staleTime: 0 });
  const connections = useFetchQuery({ key: ['overview', 'connections'], fetch: () => readSavedConnections({ api: addons! }) },
    { enabled: showChecklist && !!addons, staleTime: 0 });
  const brand = useFetchQuery({ key: ['overview', 'brand'], fetch: () => readBrandRevision({ api, runtime, name: 'om_brand_get' }) },
    { enabled: showChecklist && !!tool, staleTime: 0 });
  const recentMedia = useRecentMedia({ api: media, connected });
  const browsers = useBrowserBackends({ api, enabled: showChecklist });
  const companion = missingCompanion({ inventory: browsers });
  const accounts = connectedAccounts({ packages: packages.data, saved: connections.data });
  const steps = setupSteps({ ...accounts,
    ai: settings ? settings.ready && settings.settings.mode !== 'sandbox' : undefined,
    companion,
    brand: brand.status === 'success' ? Boolean(brand.data?.kit.business.name.trim()) : undefined,
    media: media?.upload ? recentMedia.uploaded : undefined });
  return { steps: showChecklist ? steps : [], packages, recentMedia };
}

function useRecentMedia({ api, connected }: { api: OverviewProps['api']['media']; connected: boolean }) {
  const enabled = connected && !!api;
  const first = useFetchQuery({ key: ['overview', 'media'], fetch: () => readOverviewMediaFirstPage({ api: api! }) }, { enabled, staleTime: 0 });
  const cursor = first.data?.cursor;
  const remaining = useFetchQuery({ key: ['overview', 'media', cursor ?? ''], fetch: () => readOverviewMediaRemaining({ api: api!, cursor: cursor! }) },
    { enabled: enabled && !!cursor, staleTime: 0 });
  const { recent, uploaded } = overviewMedia({ items: [...(first.data?.items ?? []), ...(remaining.data ?? [])] });
  const pending = !!cursor && remaining.status === 'loading';
  const error = first.status === 'error' || (!!cursor && remaining.status === 'error');
  return { recent, error, uploaded: uploaded || (!error && !pending && !!first.data ? false : undefined),
    loading: enabled && recent.length === 0 && (first.status === 'loading' || pending) };
}

/** The companion's name while it still needs installing, so the checklist can say what to install. */
function missingCompanion({ inventory }: Parameters<typeof browserCompanion>[0]): string | undefined {
  const companion = browserCompanion({ inventory });
  return companion?.installation === 'missing' ? companion.label : undefined;
}

function connectedAccounts({ packages, saved }: {
  packages: Awaited<ReturnType<typeof readOverviewAddons>> | undefined;
  saved: Awaited<ReturnType<typeof readSavedConnections>> | undefined;
}) {
  if (!packages || !saved) return { ad: undefined, social: undefined };
  const active = packages.filter(addon => addon.enabled && saved.has(addon.id));
  return { ad: active.some(addon => addon.accountKinds?.includes('ad')),
    social: active.some(addon => addon.accountKinds?.includes('social')) };
}

export function useOverview(props: OverviewProps) {
  const { locale, t } = useI18n();
  const { api, snapshot, onPrompt } = props;
  const checklist = useChecklistDismissal({ storage: props.storage, workspace: snapshot.workspace });
  const { steps, packages, recentMedia } = useSetupReads({ ...props, dismissed: checklist.dismissed });
  const names = new Map(packages.data?.map(addon => [addon.id, displayName(addon)]));
  const legacyRows = snapshot.rows.campaigns ?? [];
  const campaigns = (snapshot.mode === 'sample' ? legacyRows : snapshot.rows.workspaces ?? legacyRows).slice(0, 5).map(row => ({
    id: row.id, title: row.title, href: '#campaigns?campaign=' + encodeURIComponent(row.id),
    channel: channelName({ row, names, fallback: t('Channel unavailable') }),
    status: t(statusLabels.get(row.status.toLowerCase()) ?? 'Needs a check'),
  }));
  const media = recentMedia.recent.map(item => ({ id: item.id, title: item.title || item.filename || t('Untitled'),
    href: mediaLibraryHref + '&item=' + encodeURIComponent(item.id),
    src: api.media!.contentUrl({ id: item.id }), video: item.contentType?.startsWith('video/') === true }));
  return { checklist: { ...checklist, steps }, campaigns, media,
    actions: actions.map(action => ({ ...action, press: () => onPrompt({ text: t(action.prompt) }) })),
    mediaError: recentMedia.error, mediaLoading: recentMedia.loading,
    allowance: formatMoney({ locale, t, money: snapshot.allowance.remaining }) };
}
