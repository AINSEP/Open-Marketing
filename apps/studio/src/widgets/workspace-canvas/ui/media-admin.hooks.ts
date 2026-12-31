import { createContext, createElement, Fragment, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import { createPortal } from 'react-dom';
import { createAdmin } from '@jini-ai/admin/core/module';
import { bindReact, useController, type LazyTabView } from '@jini-ai/admin/core/react';
import { media } from '@jini-ai/admin/media/react';
import { queryMedia } from '@jini-ai/admin/media';
import type { EmbedPolicyPort, LibraryState, MediaApiPort, MediaQuery } from '@jini-ai/admin/media';
import type { MediaItem } from '@open-marketing/contracts';
import type { AdminKit, BadgeProps, ButtonProps, MenuProps, SelectProps, TextFieldProps } from '@jini-ai/admin/react/kit';
import type { ModulePageProps } from '@jini-ai/core/contracts/admin-module';
import type { ControllerStore } from '@jini-ai/core/admin-runtime';
import { RemixIcon, useT } from '@jini-ai/ui';
import { IconButton } from '@jini-ai/ui-kit/react';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { purgeCancelled } from './media-admin-port.js';
import { MediaLightbox } from './media-lightbox.hooks.js';

export const MediaQueryContext = createContext<{
  status?: MediaItem['status']; search?: string; rows?: ReadonlyMap<string, MediaItem>; sortTarget?: HTMLDivElement | null;
}>({});
const { Badge, Button, Menu, Select, TextField } = studioAdminKit.components;

function searchSnapshot<T>(required: { snapshot: T; search?: string; rows?: ReadonlyMap<string, MediaItem> }): T {
  const { snapshot, search, rows } = required;
  if (!search?.trim() || !rows || !snapshot || typeof snapshot !== 'object' || !('items' in snapshot) || !Array.isArray(snapshot.items)) return snapshot;
  const items: NonNullable<LibraryState['items']> = snapshot.items;
  // Include the canonical filename and caption in the matching text without changing the displayed alt.
  const indexed = items.map(item => {
    const record = rows.get(item.id);
    return { ...item, alt: [item.alt, record?.filename, record?.caption, record?.folderId].join(' ') };
  });
  const ids = new Set(queryMedia({ media: indexed, query: { search } }).map(item => item.id));
  return { ...snapshot, items: items.filter(item => ids.has(item.id)) };
}

function useMediaController<C extends ControllerStore<unknown>>(
  required: Parameters<typeof useController<C>>[0], optional?: Parameters<typeof useController<C>>[1],
) {
  const { search, status, rows } = useContext(MediaQueryContext);
  const result = useController(required, optional);
  const { controller } = result;
  useEffect(() => {
    if (controller && 'setQuery' in controller && typeof controller.setQuery === 'function') {
      const snapshot = controller.getSnapshot() as { query: MediaQuery };
      void controller.setQuery({ query: { ...snapshot.query, status } });
    }
  }, [controller, status]);
  const snapshot = useMemo(() => searchSnapshot({ snapshot: result.snapshot, search, rows }), [result.snapshot, search, rows]);
  return useCancelledPurge({ controller, snapshot });
}

/** Cancelling the delete review is a choice, not a failure: close Jini's own confirm and show no error box. */
function useCancelledPurge<C, S>(required: { controller: C; snapshot: S }) {
  const { controller, snapshot } = required;
  const state: { error?: unknown; busy?: unknown } = snapshot ?? {};
  const cancelled = state.error === purgeCancelled;
  const busy = Boolean(state.busy);
  useEffect(() => {
    if (cancelled && !busy && controller && typeof controller === 'object' && 'cancelPurge' in controller && typeof controller.cancelPurge === 'function') controller.cancelPurge();
  }, [cancelled, busy, controller]);
  return useMemo(() => ({ controller, snapshot: cancelled ? { ...snapshot, error: null } : snapshot }), [controller, snapshot, cancelled]);
}

const embedPolicy: EmbedPolicyPort = {
  allowedAttributeNames: [],
  isAllowedAttributeName: () => false,
  parseAttributes: ({ text }) => {
    const error = text.trim() ? { reason: 'disallowed-name' as const, attribute: text } : null;
    return { attributes: {}, error, errors: error ? [error] : [] };
  },
};

// Media library owns no overlay opener. The registry needs this port only for its optional picker.
type MediaPage = LazyExoticComponent<ComponentType<ModulePageProps<LazyTabView>>>;
const library = media<MediaPage, LazyTabView>({ ui: { bindReact, useController: useMediaController }, overlays: { open: async () => null } });
export const { Provider: MediaProvider } = library.react;
export const MediaTab: LazyTabView = library.react.pages.library.tabs.all;
const read = 'media.read', edit = 'media.update', trash = 'media.trash';
export const trashPermissions = [read, 'media.restore', 'media.delete.force'];
export function mediaPermissions(required: { canTrash: boolean }): readonly string[] {
  return required.canTrash ? [read, edit, trash] : [read, edit];
}

export function useMediaAdmin(required: { api: MediaApiPort }) {
  const { api } = required;
  return useMemo(() => createAdmin({ modules: [library], ports: { mediaApi: api, embedPolicy } }, { permissions: [read] }), [api]);
}

function MediaButton(props: ButtonProps) {
  const t = useT();
  const part = props.attrs?.['data-jini-part'];
  if (part === 'media.edit') {
    const label = t('Edit details');
    const attrs = { ...props.attrs, 'data-tooltip': label, 'aria-label': label };
    return createElement(Button, { ...props, attrs, children: createElement(RemixIcon, { name: 'edit-line', size: 16 }) });
  }
  if (part === 'media.preview' && props.className === 'jini-media-card-expand') {
    return createElement(Button, { ...props, children: createElement(RemixIcon, { name: 'play-fill', size: 20 }) });
  }
  return createElement(Button, props);
}

function MediaBadge(props: BadgeProps) {
  if (props.attrs?.['data-jini-part'] !== 'media.status') return createElement(Badge, props);
  // The Library and Trash tabs already say where an item is, so a status chip only repeats it.
  if (props.children === 'active' || props.children === 'trashed') return null;
  return createElement(Badge, props);
}

// Jini owns the sort choices and change handler. Studio supplies the toolbar slot.
function MediaSelect(props: SelectProps) {
  const { sortTarget, status } = useContext(MediaQueryContext);
  if (props.attrs?.['data-jini-part'] !== 'media.sort') return createElement(Select, props);
  if (!sortTarget) return null;
  const field = createElement('div', { 'data-media-sort-for': status }, createElement(Select, props));
  return createPortal(field, sortTarget);
}

function MediaMenu(props: MenuProps) {
  const t = useT();
  // The trigger is a bare icon, so its label doubles as the tooltip.
  const menu = createElement(Menu, { ...props, attrs: { ...props.attrs, 'data-tooltip': props.label }, items: props.items.map(item => ({
    ...item, label: item.id === 'edit' ? t('Edit details') : item.label, attrs: { ...item.attrs, 'data-om-media-action': item.id },
  })) });
  // Only a trashed card offers Restore; show it on the card instead of only inside the menu.
  const restore = props.items.find(item => item.id === 'restore');
  if (!restore) return menu;
  const label = t('Restore');
  return createElement(Fragment, null, createElement(IconButton, {
    label, className: 'om-icon-button', variant: 'ghost', disabled: Boolean(props.disabled || restore.disabled), onPress: restore.onPress,
    children: createElement(RemixIcon, { name: 'arrow-go-back-line', size: 16 }),
  }), menu);
}

const omDetailFields = new Set(['media.editor.title', 'media.editor.alt', 'media.editor.caption', 'media.editor.credit']);
function MediaTitleField(props: TextFieldProps) {
  const { disabled, ref } = props;
  useLayoutEffect(() => {
    const field = ref && typeof ref === 'object' ? ref.current : null;
    const dialog = field?.closest('dialog[open]');
    const doc = field?.ownerDocument;
    // The review can close before Jini enables the editor fields again.
    if (disabled || !field || !dialog || !doc) return;
    if (doc.activeElement === doc.body || doc.activeElement === dialog) field.focus({ preventScroll: true });
  }, [disabled, ref]);
  return createElement(TextField, props);
}

function MediaTextField(props: TextFieldProps) {
  const part = props.attrs?.['data-jini-part'];
  if (part === 'media.search') return null;
  if (part === 'media.editor.title') return createElement(MediaTitleField, props);
  if (typeof part === 'string' && part.startsWith('media.editor.') && !omDetailFields.has(part)) return null;
  return createElement(TextField, props);
}

const { useFetchQuery } = studioAdminKit.query;

/** A failed reload keeps the old rows in the query cache, and Jini paints whatever rows it is given over its own list,
 * which brought a permanently deleted file back. So a failed read hands out no rows. */
const useFreshFetchQuery: typeof useFetchQuery = (...input) => {
  const query = useFetchQuery(...input);
  return useMemo(() => query.error ? { ...query, data: undefined } : query, [query]);
};

export const mediaAdminKit: AdminKit = { ...studioAdminKit, query: { ...studioAdminKit.query, useFetchQuery: useFreshFetchQuery }, components: {
  ...studioAdminKit.components, Badge: MediaBadge, Button: MediaButton, Lightbox: MediaLightbox, Menu: MediaMenu, Select: MediaSelect, TextField: MediaTextField,
} };
