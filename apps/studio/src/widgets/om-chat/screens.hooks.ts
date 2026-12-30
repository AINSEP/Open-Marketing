/** Drawn screens on the full chat page. The dock and a switched-off page never load an engine. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useT } from '@jini-ai/ui';
import { mediaContentUrlPattern } from '@open-marketing/contracts';
import { defaultScreenConfig, readDrawnScreens, runScreenAction, saveDrawnScreens, screenEngines, type ScreenAction, type ScreenAppConfig, type ScreenSurface } from '../../features/screen-engines/index.js';

export type ScreenSend = MutableRefObject<((required: { text: string }) => Promise<void>) | undefined>;

interface Options { fullPage?: boolean; storage?: Pick<Storage, 'getItem' | 'setItem'> | null; config?: ScreenAppConfig; insert(required: { text: string }): void }

export function useDrawnScreens({ fullPage, storage, config = defaultScreenConfig, insert }: Options) {
  const t = useT();
  const [on, setOn] = useState(() => readDrawnScreens({ storage }));
  const enabled = !!fullPage && on;
  const enabledRef = useRef(enabled);
  useLayoutEffect(() => { enabledRef.current = enabled; }, [enabled]);
  const send: ScreenSend = useRef(undefined);
  const insertRef = useRef(insert);
  useLayoutEffect(() => { insertRef.current = insert; }, [insert]);
  const onAction = useCallback((action: ScreenAction) => runScreenAction({ action, ports: {
    // A send the pane refuses stays in the draft, so nothing the person clicked is lost.
    send: ({ text }) => void send.current?.({ text }).catch(() => insertRef.current({ text })),
    openLink: ({ url }) => window.open(url, '_blank', 'noopener,noreferrer'),
  } }), []);
  /** The engine to instruct the model with, or null. A load failure sends an ordinary text turn. */
  const engine = useCallback(async () => enabledRef.current ? screenEngines.current.load().catch(() => null) : null, []);
  const colorScheme = config.colorScheme();
  const surface = useMemo<ScreenSurface>(() => ({ enabled, engines: screenEngines, onAction, host: {
    colorScheme, mapStyleUrl: config.mapStyleUrl,
    resolveImage: ({ url }) => mediaContentUrlPattern.test(url) ? url : null,
  } }), [enabled, colorScheme, config.mapStyleUrl, onAction]);
  const toggle = fullPage ? { label: t('Drawn screens (trial)'), checked: on,
    onCheckedChange: ({ checked }: { checked: boolean }) => { setOn(checked); saveDrawnScreens({ storage, on: checked }); } } : undefined;
  return { surface, send, engine, toggle };
}
