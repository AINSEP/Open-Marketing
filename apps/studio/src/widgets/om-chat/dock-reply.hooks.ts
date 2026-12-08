import { useCallback, useState } from 'react';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { DEFAULT_ASSISTANT_RUNTIME_PREFERENCES, readAssistantRuntimePreferences, REPLY_LENGTH_KEY, type ReplyLength } from '@jini-ai/admin/shell/components/AssistantDock/assistant-runtime-preferences';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import type { ChatPaneProps, ChatPaneRunContextInput } from '@jini-ai/chat/react/chat-pane';
import type { ChatDisplayStorage } from '../../shared/ui/chat-display.js';

type RuntimePreferencesHook = AssistantDockBinding['state']['hooks']['useAssistantRuntimePreferences'];
const replyLengthKey = 'om.chat-reply-length.v1';

export function useDockReplyPreferences({ storage }: { storage?: ChatDisplayStorage }): ReturnType<RuntimePreferencesHook> {
  const [replyLength, setReplyLength] = useState(() => orFallbackSync({
    work: () => {
      const saved = storage?.getItem(replyLengthKey);
      return readAssistantRuntimePreferences({ values: new Map([[REPLY_LENGTH_KEY, saved]]) }).replyLength;
    },
    fallback: DEFAULT_ASSISTANT_RUNTIME_PREFERENCES.replyLength, step: 'Read chat reply length',
  }));
  const update: ReturnType<RuntimePreferencesHook>['update'] = change => {
    if (!change.replyLength) return;
    setReplyLength(change.replyLength);
    try { storage?.setItem(replyLengthKey, change.replyLength); } catch { /* The active dock still honors the choice. */ }
  };
  return { preferences: { ...DEFAULT_ASSISTANT_RUNTIME_PREFERENCES, replyLength }, update, saveFailed: false };
}

/** Studio supplies the current operator preference and browser folder hint at send time. */
export function useStudioRunContext({ runContext, replyLength }: Pick<ChatPaneProps, 'runContext'> & { replyLength: ReplyLength }): ChatPaneProps['runContext'] {
  return useCallback((input: ChatPaneRunContextInput) => {
    const context = typeof runContext === 'function' ? runContext(input) : runContext;
    return { ...context, replyLength, folderHint: input.workingDirectory };
  }, [runContext, replyLength]);
}
