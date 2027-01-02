/** Drawn screens in the chat, full page or docked. A switched-off chat never loads an engine. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { getPlaygroundRenderTarget, subscribeToPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';
import { useT } from '@jini-ai/ui';
import type { ChatMessage } from '@jini-ai/chat';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import { hasScreenReply, loadScreenRuntime, readDrawnScreens, saveDrawnScreens, screenRuntime, useScreenRuntime, type ScreenAction, type ScreenAppConfig, type ScreenSurface } from '../../features/screen-engines/index.js';

export type ScreenSend = MutableRefObject<((required: { text: string }) => Promise<void>) | undefined>;

interface Options { open: boolean; fullPage?: boolean; storage?: Pick<Storage, 'getItem' | 'setItem'> | null; config?: ScreenAppConfig; composer: NonNullable<ChatPaneProps['composerHandle']> }

export function useDrawnScreens({ open, fullPage, storage, config, composer }: Options) {
  const t = useT();
  const [on, setOn] = useState(() => readDrawnScreens({ storage }));
  const onRef = useRef(on);
  useLayoutEffect(() => { onRef.current = on; }, [on]);
  const board = useSyncExternalStore(subscribeToPlaygroundRenderTarget, getPlaygroundRenderTarget, () => null);
  const send: ScreenSend = useRef(undefined);
  useEffect(() => { if (open) void loadScreenRuntime(); }, [open]);
  // An action or a picture comes from a drawn screen, so the screen code is already here.
  const onAction = useCallback((action: ScreenAction) => screenRuntime()?.runChatAction({ action, send: send.current, insert: ({ text }) => composer.current?.insertText(text) }), [composer]);
  /** The engine to instruct the model with, or null. */
  const engine = useCallback(async () => onRef.current ? (await loadScreenRuntime())?.currentEngine() ?? null : null, []);
  const colorScheme = config?.colorScheme() ?? 'light';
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
