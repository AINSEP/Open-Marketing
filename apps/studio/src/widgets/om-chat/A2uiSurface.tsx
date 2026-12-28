import { memo, useContext } from 'react';
import { useT } from '@jini-ai/ui';
import { A2uiSurfaceCard } from '@jini-ai/chat/react';
import type { A2uiSurfaceCardProps } from '@jini-ai/chat/react';
import { RoutedA2uiSurfaceCard } from '@jini-ai/chat/react/components/RoutedA2uiSurfaceCard';
import { useRoutedA2uiSurfaceCard } from '@jini-ai/admin/shell/components/AssistantDock/hooks/use-routed-a2ui-surface-card.hooks';
import { SurfaceRenderContext, useA2uiSurface, useSurfaceChartRegistry } from './A2uiSurface.hooks.js';
import type { A2uiSurfaceProps } from './A2uiSurface.hooks.js';
import { surfaceShape } from './surface-shape.rules.js';

/** Keep the acknowledgement ref on the actual card in either DOM destination. */
function ObservedSurfaceCard(props: A2uiSurfaceCardProps) {
  const t = useT();
  const model = useContext(SurfaceRenderContext)!;
  return <div ref={model.root} data-om-shape={surfaceShape({ messages: props.events })} data-agent-private>
    <A2uiSurfaceCard {...props} />
    {model.notice && <p role="status">{t(model.notice)}</p>}
  </div>;
}

const routedA2uiCardBindings = {
  SurfaceCard: ObservedSurfaceCard, useTHook: useT,
  useRoutedA2uiSurfaceCardHook: useRoutedA2uiSurfaceCard, useChartRegistryHook: useSurfaceChartRegistry,
};

/** One dock renderer. Jini places it inline or in the currently registered Playground. */
function SurfaceCard(props: A2uiSurfaceProps) {
  const model = useA2uiSurface({ props, providers: props.providers });
  return <SurfaceRenderContext.Provider value={model}>
    <RoutedA2uiSurfaceCard key={props.surface.invocationId} {...routedA2uiCardBindings} name="a2ui" events={props.surface.messages} runId={props.surface.runId}
      runStreaming={props.streaming} runSucceeded={props.succeeded} clock={model.clock} onAgentAction={model.onAgentAction} />
  </SurfaceRenderContext.Provider>;
}

export const A2uiSurface = memo(SurfaceCard);
