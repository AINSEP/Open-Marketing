import { RemixIcon, useT } from '@jini-ai/ui';
import { ComingSoonPanel } from '@jini-ai/ui/admin-widgets';
import type { MarketplaceNavigationTarget } from '@open-marketing/contracts';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';
import { usePlannedTabs } from '../model/planned-tabs.js';
import type { PlannedTarget } from '../model/planned-tabs.js';
import './marketplace.css';

const PUZZLE = 'M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z';
const BLOCKS = 'M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2 M15 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z';

/** Placeholder marketplace pages: reachable now, listings come later. */
export function MarketplacePage(props: { readonly target: MarketplaceNavigationTarget }) {
  if (props.target === '/marketplace/plugins') return <PluginMarketplace />;
  return <PlannedMarketplace key={props.target} target={props.target} />;
}

const SOON_PANEL = <ComingSoon />;

function PlannedMarketplace(props: { readonly target: PlannedTarget }) {
  const t = useT();
  const tabs = usePlannedTabs({ target: props.target, content: SOON_PANEL });
  return <PageTabs page={props.target} soon={t('Soon')} tabs={tabs} />;
}

function PluginMarketplace() {
  const t = useT();
  return <PageTabs page="/marketplace/plugins" soon={t('Soon')} tabs={[
    { id: 'plugins', label: t('Plugins'), icon: <PageTabIcon path={PUZZLE} />, content: <ComingSoon lead={t('Plugins that add pages, charts and connections to Open Marketing.')} /> },
    { id: 'agent-plugins', label: t('Agent Plugins'), icon: <PageTabIcon path={BLOCKS} />, content: <ComingSoon lead={t('Agent plugins that give the assistant new tools and skills.')} /> },
  ]} />;
}

function ComingSoon(props: { readonly lead?: string }) {
  const t = useT();
  return <section className="om-marketplace-soon">
    {props.lead && <p>{props.lead}</p>}
    <ComingSoonPanel label={t('Soon')} note={t('This part of the marketplace is not open yet.')}>{null}</ComingSoonPanel>
  </section>;
}

/** Add-ons pages link to the matching marketplace tab, so either menu reaches it. */
export function MarketplaceLink(props: { readonly tab: 'plugins' | 'agent-plugins' }) {
  const t = useT();
  return <p className="om-marketplace-link"><a href={'#/marketplace/plugins?tab=' + props.tab}>{t('Browse the marketplace')}<RemixIcon name="arrow-right-line" size={16} /></a></p>;
}
