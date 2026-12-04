import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import { createAdmin } from '@jini-ai/admin/core/module';
import { bindReact, useController, type LazyTabView } from '@jini-ai/admin/core/react';
import { media } from '@jini-ai/admin/media/react';
import { queryMedia } from '@jini-ai/admin/media';
import type { EmbedPolicyPort, LibraryState, MediaApiPort, MediaQuery } from '@jini-ai/admin/media';
import type { MediaItem } from '@open-marketing/contracts';
import type { AdminKit, ButtonProps, MenuProps, TextFieldProps } from '@jini-ai/admin/react/kit';
import type { ModulePageProps } from '@jini-ai/core/contracts/admin-module';
import type { ControllerStore } from '@jini-ai/core/admin-runtime';
import { useT } from '@jini-ai/ui';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';

export const MediaQueryContext = createContext<{
  status?: MediaItem['status']; search?: string; rows?: ReadonlyMap<string, MediaItem>;
}>({});
const { Button, Menu, TextField } = studioAdminKit.components;

function searchSnapshot<T>(required: { snapshot: T; search?: string; rows?: ReadonlyMap<string, MediaItem> }): T {
  const { snapshot, search, rows } = required;
  if (!search?.trim() || !rows || !snapshot || typeof snapshot !== 'object' || !('items' in snapshot) || !Array.isArray(snapshot.items)) return snapshot;
  const items: NonNullable<LibraryState['items']> = snapshot.items;
  // Include the canonical filename and caption in the matching text without changing the displayed alt.
  const indexed = items.map(item => {
    const record = rows.get(item.id);
    return { ...item, alt: [item.alt, record?.filename, record?.caption].join(' ') };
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
  return { controller, snapshot };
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
export const MediaTab = library.react.pages.library.tabs.all;
const read = 'media.read', upload = 'media.upload', edit = 'media.update', trash = 'media.trash';
export const trashPermissions = [read, 'media.restore', 'media.delete.force'];
export function mediaPermissions(required: { canUpload: boolean; canTrash: boolean }): readonly string[] {
  return [read, edit, ...(required.canTrash ? [trash] : []), ...(required.canUpload ? [upload] : [])];
}

export function useMediaAdmin(required: { api: MediaApiPort }) {
  const { api } = required;
  return useMemo(() => createAdmin({ modules: [library], ports: { mediaApi: api, embedPolicy } }, { permissions: [read] }), [api]);
}

function MediaButton(props: ButtonProps) {
  const t = useT();
  return createElement(Button, { ...props, children: props.attrs?.['data-jini-part'] === 'media.upload.button' ? t('Upload media') : props.children });
}

function MediaMenu(props: MenuProps) {
  return createElement(Menu, { ...props, items: props.items.map(item => ({
    ...item, attrs: { ...item.attrs, 'data-om-media-action': item.id },
  })) });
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

export const mediaAdminKit: AdminKit = { ...studioAdminKit, components: {
  ...studioAdminKit.components, Button: MediaButton, Menu: MediaMenu, TextField: MediaTextField,
} };
