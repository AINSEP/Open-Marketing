/** Drawn screens in the chat, full page or docked. A switched-off chat never loads an engine. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { getPlaygroundRenderTarget, subscribeToPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';
import { useT } from '@jini-ai/ui';
import type { ChatMessage } from '@jini-ai/chat';
import { defaultScreenConfig, hasScreenReply, readDrawnScreens, saveDrawnScreens, screenRuntime, useScreenRuntime, type ScreenAction, type ScreenAppConfig, type ScreenSurface } from '../../features/screen-engines/index.js';

export type ScreenSend = MutableRefObject<((required: { text: string }) => Promise<void>) | undefined>;

interface Options { fullPage?: boolean; storage?: Pick<Storage, 'getItem' | 'setItem'> | null; config?: ScreenAppConfig; insert(required: { text: string }): void }

export function useDrawnScreens({ fullPage, storage, config = defaultScreenConfig, insert }: Options) {
  const t = useT();
  const [on, setOn] = useState(() => readDrawnScreens({ storage }));
  const onRef = useRef(on);
  useLayoutEffect(() => { onRef.current = on; }, [on]);
  const board = useSyncExternalStore(subscribeToPlaygroundRenderTarget, getPlaygroundRenderTarget, () => null);
  const send: ScreenSend = useRef(undefined);
  const insertRef = useRef(insert);
  useLayoutEffect(() => { insertRef.current = insert; }, [insert]);
  // An action or a picture comes from a drawn screen, so the screen code is already here.
  const onAction = useCallback((action: ScreenAction) => screenRuntime()?.runChatAction({ action, send: send.current, insert: input => insertRef.current(input) }), []);
  /** The engine to instruct the model with, or null. */
  const engine = useCallback(async () => onRef.current ? screenRuntime()?.currentEngine() ?? null : null, []);
  const colorScheme = config.colorScheme();
  const surface = useMemo<ScreenSurface>(() => ({ enabled: on, onAction, board, host: {
    colorScheme,
    resolveMedia: input => screenRuntime()?.screenMediaUrl(input) ?? null,
  } }), [on, colorScheme, onAction, board]);
  const toggle = fullPage ? { label: t('Drawn screens (trial)'), checked: on,
    onCheckedChange: ({ checked }: { checked: boolean }) => { setOn(checked); saveDrawnScreens({ storage, on: checked }); } } : undefined;
  return { surface, send, engine, toggle };
}

/** Saved replies with their screens split out. `loading` holds the chat back the one time the code for
 * that is still on its way, because the pane reads saved messages only when it mounts. */
export function useSavedScreens({ saved }: { saved: ChatMessage[] }) {
  const { runtime, loading } = useScreenRuntime({ needed: hasScreenReply({ messages: saved }) });
  return { loading, messages: runtime ? saved.map(message => runtime.screenMessage({ message })) : saved };
}
