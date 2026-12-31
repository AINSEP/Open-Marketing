/** Drawn screens in the chat, full page or docked. A switched-off chat never loads an engine. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useT } from '@jini-ai/ui';
import { mediaContentUrlPattern } from '@open-marketing/contracts';
import { defaultScreenConfig, readDrawnScreens, runScreenAction, saveDrawnScreens, screenEngines, type ScreenAction, type ScreenAppConfig, type ScreenSurface } from '../../features/screen-engines/index.js';

export type ScreenSend = MutableRefObject<((required: { text: string }) => Promise<void>) | undefined>;

interface Options { fullPage?: boolean; canvasPage?: boolean; storage?: Pick<Storage, 'getItem' | 'setItem'> | null; config?: ScreenAppConfig; insert(required: { text: string }): void }

export function useDrawnScreens({ fullPage, canvasPage, storage, config = defaultScreenConfig, insert }: Options) {
  const t = useT();
  const [on, setOn] = useState(() => readDrawnScreens({ storage }));
  // A page with its own chart canvas (Playground) is filled by the card tools. Instructing the model to draw
  // in the reply would leave that canvas empty, so only already drawn screens show there.
  const instructs = on && !canvasPage;
  const instructsRef = useRef(instructs);
  useLayoutEffect(() => { instructsRef.current = instructs; }, [instructs]);
  const send: ScreenSend = useRef(undefined);
  const insertRef = useRef(insert);
  useLayoutEffect(() => { insertRef.current = insert; }, [insert]);
  const onAction = useCallback((action: ScreenAction) => runScreenAction({ action, ports: {
    // A send the pane refuses stays in the draft, so nothing the person clicked is lost.
    send: ({ text }) => void send.current?.({ text }).catch(() => insertRef.current({ text })),
    openLink: ({ url }) => window.open(url, '_blank', 'noopener,noreferrer'),
  } }), []);
  /** The engine to instruct the model with, or null. A load failure sends an ordinary text turn. */
  const engine = useCallback(async () => instructsRef.current ? screenEngines.current.load().catch(() => null) : null, []);
  const colorScheme = config.colorScheme();
  const surface = useMemo<ScreenSurface>(() => ({ enabled: on, engines: screenEngines, onAction, host: {
    colorScheme,
    resolveImage: ({ url }) => mediaContentUrlPattern.test(url) ? url : null,
  } }), [on, colorScheme, onAction]);
  const toggle = fullPage ? { label: t('Drawn screens (trial)'), checked: on,
    onCheckedChange: ({ checked }: { checked: boolean }) => { setOn(checked); saveDrawnScreens({ storage, on: checked }); } } : undefined;
  return { surface, send, engine, toggle };
}
