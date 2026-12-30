import { isValidElementHandle, resolveHandleSelector, type AgentElementDescriptor } from '@jini-ai/core/agent-handles';
import type { PageDriver } from '@jini-ai/agentic';
import { chatWatchPreferenceHandle, mayHoldToken } from '@open-marketing/contracts';
import { frontmostModal, renderedOnPage } from '../../../shared/ui/page-visibility.js';

// Jini keeps one header across chats and moves it into each pane's header slot, inside one unnamed wrapper.
// Only the slot is a direct child of the pane with Jini's header marker, so the transcript cannot pose as the header.
const header = '.jini-chat-pane > [data-jini-chat-header] > div:not([class]) > .jini-chat-pane__header';
const composer = '.jini-chat-pane__body > .jini-chat-pane__controls';
const editable = 'input:not([type]), input[type="search"], input[type="text"], textarea';
const aliases = new Map([
  ['chat-history-toggle', header + ' .jini-conv-trigger'],
  ['chat-settings-toggle', header + ' .jini-assistant-dock-icon-button'],
  ['chat-history-search', header + ' [data-testid="conversation-search"]'],
  ['chat-history-new', header + ' .jini-conv-new'],
  ['chat-title-rename', header + ' .jini-conv-title-button'],
  ['chat-title-edit', header + ' .jini-chat-pane__title .jini-conv-rename'],
  ['chat-title-commit', header + ' .jini-chat-pane__title .jini-conv-rename'],
  ['chat-queue-cancel', '[data-testid="chat-pane-queued"] .jini-chat-pane__queued-cancel'],
]);
const published = /^chat-(?:dock-toggle|api-keys|server-effort(?:-option-[a-z0-9-]+)?|watch-(?:resume|background)|composer-(?:draft|send|stop|discovery|discover-addons-[a-z0-9-]+|remove-[a-z0-9-]+)|runtime-(?:trigger|mode-(?:local|api)|agent-[a-z0-9-]+|(?:model|reasoning|byok-model)(?:-option-[a-z0-9-]+)?))$/;
const historyRow = /^chat-history-(select|rename-button|rename-commit|rename|delete)-([a-z0-9-]+)$/;
const addonRemove = /^chat-addon-remove-([a-z0-9-]+)$/;

export function isChatControl({ handle }: { handle: string }): boolean {
  return isValidElementHandle({ handle }) && (aliases.has(handle) || published.test(handle) || historyRow.test(handle)
    || addonRemove.test(handle) || handle === 'chat-settings-more');
}

const watchLabel = 'Watch the assistant work on screen or choose background work';

/** Publish the existing virtual preference when the attached chat can actually use it. */
export function watchPreferenceElement({ root, filter }: { root: ParentNode; filter?: Parameters<PageDriver['findElements']>[1] }): AgentElementDescriptor | undefined {
  const query = filter?.query?.trim().toLowerCase();
  if (!query || (filter?.role && filter.role !== 'field')) return;
  if (!watchLabel.toLowerCase().includes(query) && !chatWatchPreferenceHandle.includes(query)) return;
  const dock = root.querySelector('#om-chat');
  if (!dock || !renderedOnPage({ element: dock }) || frontmostModal({ doc: dock.ownerDocument })) return;
  return { handle: chatWatchPreferenceHandle, label: watchLabel, labelTruncated: false, role: 'field', page: undefined };
}

function one({ root, selector }: { root: ParentNode; selector: string }): HTMLElement | undefined {
  const elements = root.querySelectorAll<HTMLElement>(selector);
  return elements.length === 1 ? elements[0] : undefined;
}

/** Follow only portals named by an expanded, package-owned trigger in this dock. */
function runtimePortal({ scope, triggerHandle }: { scope: HTMLElement; triggerHandle: string }): HTMLElement | undefined {
  const trigger = one({ root: scope, selector: resolveHandleSelector({ handle: triggerHandle }) + '[aria-expanded="true"]' });
  const id = trigger?.getAttribute('aria-controls');
  return id ? scope.ownerDocument.getElementById(id) ?? undefined : undefined;
}

function publishedControl({ dock, handle }: { dock: HTMLElement; handle: string }): HTMLElement | undefined {
  const selector = resolveHandleSelector({ handle });
  if (handle === 'chat-api-keys') return one({ root: dock, selector: header + ' ' + selector });
  if (handle.startsWith('chat-watch-')) return one({ root: dock, selector: '.jini-chat-pane > .om-chat-status ' + selector });
  const direct = one({ root: dock, selector: composer + ' ' + selector });
  if (direct || !handle.startsWith('chat-runtime-') && !handle.startsWith('chat-server-effort-')) return direct;
  const controls = one({ root: dock, selector: composer });
  if (!controls) return;
  const popover = runtimePortal({ scope: controls, triggerHandle: 'chat-runtime-trigger' });
  const [triggerHandle, option] = handle.split('-option-', 2);
  if (!option) return popover && one({ root: popover, selector });
  const menu = runtimePortal({ scope: popover ?? controls, triggerHandle }) ?? runtimePortal({ scope: controls, triggerHandle });
  return menu && one({ root: menu, selector });
}

/** Jini supplies the native actions. Its 0.7.4 history and gear have no agentHandle prop. */
function dockControl({ dock, handle }: { dock: HTMLElement; handle: string }): HTMLElement | undefined {
  const selector = aliases.get(handle);
  if (selector) return one({ root: dock, selector });
  const row = historyRow.exec(handle);
  if (row) {
    const action = row[1] === 'rename-commit' ? 'rename' : row[1];
    return one({ root: dock, selector: header + ` [data-testid="conversation-${action}-${row[2]}"]` });
  }
  const addon = addonRemove.exec(handle);
  if (addon) {
    const tray = one({ root: dock, selector: composer + ' [data-chat-addons]' });
    const ids = tray?.dataset.chatAddons?.split(' ') ?? [];
    const index = ids.indexOf(addon[1]);
    return index >= 0 && index === ids.lastIndexOf(addon[1]) ? tray?.querySelectorAll<HTMLButtonElement>('.jini-attachment-remove')[index] : undefined;
  }
  if (handle === 'chat-settings-more' && dock.querySelector(header + ' .jini-assistant-dock-icon-button[aria-expanded="true"]'))
    return one({ root: dock.ownerDocument, selector: '.jini-dock-settings-menu button[role="menuitem"]' });
  return publishedControl({ dock, handle });
}

/** Exact chat actions are available to the bound run. All other chat DOM stays outside page access. */
export function chatControl({ root, handle }: { root: ParentNode; handle: string }): HTMLElement | undefined {
  const dock = one({ root, selector: '#om-chat' });
  if (!dock) return;
  const target = handle === 'chat-dock-toggle'
    ? one({ root, selector: '.shell .chat-fab' + resolveHandleSelector({ handle }) })
    : renderedOnPage({ element: dock }) ? dockControl({ dock, handle }) : undefined;
  if (!target || !renderedOnPage({ element: target }) || target.closest('[data-agent-private], [data-a2ui-surface-id], .approval-card')) return;
  const modal = frontmostModal({ doc: dock.ownerDocument });
  if (!modal || modal.contains(target)) return target;
}

export function chatControlField({ target, handle }: { target?: HTMLElement; handle: string }) {
  return target?.matches(editable) ? { type: 'text', id: handle } : null;
}

export function chatControlState({ target, handle, value }: { target: HTMLElement; handle: string; value?: string }) {
  const field = chatControlField({ target, handle });
  const expanded = target.getAttribute('aria-expanded');
  return { text: '', field: field ?? undefined, value, valueWithheld: !!field && value === undefined, visible: true,
    disabled: target.matches(':disabled, [aria-disabled="true"]'), expanded: expanded === null ? undefined : expanded === 'true',
    checked: target.matches('[aria-checked="true"], [aria-selected="true"], .jini-runtime-mode.is-active') };
}

/** React observes the same input change as it does for typing. Never fill a secret-shaped value. */
export function fillChatControl({ target, text }: { target: HTMLElement; text: string }) {
  const prototype = target instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || text.length > 4096
    || !target.matches(editable) || target.readOnly || mayHoldToken({ text }) || mayHoldToken({ text: target.value }))
    throw new Error('Chat field is unavailable');
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(target, text);
  target.dispatchEvent(new Event('input', { bubbles: true }));
}
