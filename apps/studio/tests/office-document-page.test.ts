/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createElement } from 'react';
import { createNavigationController } from '../src/features/navigate/index.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { connectDocs } from '../src/pages/office/model/office-docs.js';
import { officePageAsset } from '../src/pages/office/model/office-assets.js';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import type { PublishHeader } from '../src/pages/office/model/office-header.js';
import { OfficeFileBar } from '../src/pages/office/ui/OfficeFileBar.js';
import type { PluginPageChat } from '../src/shared/api/plugin-page.js';
import { currentRoute, goToRoute, installCleanRoutes } from '../src/shared/ui/route-location.js';
import { installedOfficePage, officeAssets } from './support/office-page.js';
import { testRuntime } from './support/runtime.js';
import { renderWithStudioUi as render } from './support/render.js';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

it('loads the declared Docs module from the installed Office fragment', async () => {
    const { assets } = await installedOfficePage();
    expect(officePageAsset({ assets, module: 'docs/page' })).toBe(officeAssets + '/docs/page.js');
});

it('keeps Docs routes through reload and browser Back', async () => {
    window.history.replaceState(null, '', '/docs');
    const uninstall = installCleanRoutes();
    const { runtime } = testRuntime();
    goToRoute({ route: '#/docs/november-report' });
    const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: runtime.timers, timeoutMs: 5000 });
    try {
        expect(navigation.getSnapshot()).toBe('/docs');
        expect(officePieceRoute({ piece: 'docs', hash: currentRoute() })).toEqual({ piece: 'docs', view: 'editor', params: { ref: 'november-report' } });
        window.history.back();
        await waitFor(() => expect(officePieceRoute({ piece: 'docs', hash: currentRoute() })).toEqual({ piece: 'docs', view: 'list' }));
    } finally {
        navigation.dispose();
        uninstall();
        window.history.replaceState(null, '', '/');
    }
});

const docsAction = z.function({ input: [z.unknown()] });
const docsSubscribe = z.function({ input: [z.unknown(), docsAction] });
interface DocsHooks {
    docs: Record<'accept' | 'edit', ReturnType<typeof docsAction.parse>>;
    subscribe: ReturnType<typeof docsSubscribe.parse>;
}

it('shows chat edits on the open document and saves suggestions through the assistant tools', async () => {
    const { runtime } = testRuntime();
    const toolOperations = createStudioToolOperations();
    const run = vi.spyOn(toolOperations, 'run').mockResolvedValue({ ok: true, value: {} });
    const saved = { title: 'Brief', revision: 1, html: '<p>Draft</p>' };
    const officeCommand = async () => ({ ok: true as const, value: { kind: 'value' as const, value: { ...saved } } });
    let tools: { operationId: string; name: string; status: string }[] = [];
    const listeners = new Set<() => void>();
    const session: PluginPageChat = { getSnapshot: () => ({ tools }), subscribe: ({ listener }) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    const chat = ({ name }: { name: string }) => { tools = [...tools, { operationId: name, name, status: 'completed' }]; for (const listener of listeners) listener(); };
    const shown = vi.fn();
    let hooks: DocsHooks | undefined;
    const createDocsPage = (input: DocsHooks) => ({ mount: async () => { hooks = input; return input.subscribe({}, shown); } });
    const root = document.createElement('section');
    const leave = new AbortController();
    const { signal } = leave;
    const onHeader = vi.fn<PublishHeader>();
    const header = () => onHeader.mock.lastCall![0];
    const bar = () => createElement(OfficeFileBar, { piece: 'docs', file: 'brief', header: header() });
    try {
        const page = await connectDocs({ runtime, signal, session, onHeader, page: await installedOfficePage(),
            api: { ...createSampleStudioApi({ runtime }), toolOperations, officeCommand },
            host: { render: () => root, loadStylesheet: async () => () => undefined, importModule: async () => ({ createDocsPage }) } });
        const release = await page.mount({ root, signal, t: (key: string) => key, route: { piece: 'docs', view: 'editor', params: { ref: 'brief' } } });
        const view = render(bar());
        fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
        const title = screen.getByRole<HTMLInputElement>('textbox', { name: 'Document title' });
        expect(title.value).toBe('Brief');
        chat({ name: 'om_doc_read' });
        Object.assign(saved, { title: 'Launch brief', revision: 2 });
        chat({ name: 'mcp__om__om_doc_rename' });
        await waitFor(() => expect(shown.mock.calls).toEqual([[{ ...saved }]]));
        expect(header().title).toBe('Launch brief');
        fireEvent.blur(title);
        view.rerender(bar());
        fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
        const typing = screen.getByRole<HTMLInputElement>('textbox', { name: 'Document title' });
        expect(typing.value).toBe('Launch brief');
        fireEvent.change(typing, { target: { value: 'My own title' } });
        Object.assign(saved, { title: 'Spring brief', revision: 3 });
        chat({ name: 'om_doc_replace_text' });
        await waitFor(() => expect(shown).toHaveBeenCalledTimes(2));
        expect(header().title).toBe('Spring brief');
        view.rerender(bar());
        expect(typing.value).toBe('My own title');

        await hooks!.docs.edit({ ref: 'brief', expectedRevision: 2, suggestion: true, patch: { op: 'doc.edit', html: '<p>New</p>', review: true } });
        expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_doc_edit', input: { id: 'brief', revision: 2, html: '<p>New</p>', suggest: true } }));
        await hooks!.docs.accept({ ref: 'brief', expectedRevision: 3 });
        expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_doc_accept', input: { id: 'brief', revision: 3 } }));
        release?.();
        expect(listeners.size).toBe(0);
        leave.abort();
        await hooks!.docs.edit({ ref: 'brief', expectedRevision: 3, suggestion: false, patch: { op: 'doc.edit', html: '<p>Left</p>' } });
        expect(run.mock.lastCall?.[0].signal?.aborted).toBe(false);
    } finally { toolOperations.dispose(); cleanup(); window.sessionStorage.clear(); }
});

it('passes the list search on and moves files to Trash and back', async () => {
    const { runtime } = testRuntime();
    const toolOperations = createStudioToolOperations();
    const run = vi.spyOn(toolOperations, 'run').mockResolvedValue({ ok: true, value: {} });
    const file = { id: 'brief', title: 'Brief', revision: 3, trashed: false };
    const officeCommand = vi.fn(async () => ({ ok: true as const, value: { kind: 'value' as const, value: { items: [file] } } }));
    const { signal } = new AbortController();
    try {
        const { invoke } = await connectDocs({ runtime, signal, page: await installedOfficePage(),
            session: { getSnapshot: () => ({ tools: [] }), subscribe: () => () => undefined },
            api: { ...createSampleStudioApi({ runtime }), toolOperations, officeCommand },
            host: { render: () => undefined, loadStylesheet: async () => () => undefined, importModule: async () => ({ createDocsPage: vi.fn() }) } });
        expect(await invoke('doc_list', { search: 'bri' }, { signal })).toEqual([file]);
        expect(officeCommand).toHaveBeenCalledWith(expect.objectContaining({ name: 'doc.list', input: { search: 'bri' } }));
        for (const [trashed, name] of [[true, 'om_doc_trash'], [false, 'om_doc_restore']] as const) {
            await invoke('doc_trash', { id: 'brief', revision: 3, trashed }, { signal });
            expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name, input: { id: 'brief', revision: 3 } }));
        }
        await invoke('doc_rename', { id: 'brief', revision: 3, title: 'Plan' }, { signal });
        expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_doc_rename', input: { id: 'brief', revision: 3, title: 'Plan' } }));
        officeCommand.mockResolvedValueOnce({ ok: true, value: { kind: 'value', value: file as never } });
        await invoke('doc_duplicate', { id: 'brief', revision: 3 }, { signal });
        expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_doc_duplicate', input: { id: 'brief', title: 'Brief copy' } }));
        const long = { ...file, title: 'a'.repeat(194) + '🌎' };
        officeCommand.mockResolvedValueOnce({ ok: true, value: { kind: 'value', value: long as never } });
        await invoke('doc_duplicate', { id: 'brief', revision: 3 }, { signal });
        expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_doc_duplicate', input: { id: 'brief', title: 'a'.repeat(194) + ' copy' } }));
    } finally { toolOperations.dispose(); }
});

it('returns focus to Rename after keyboard dismissal and respects blur', () => {
    const rename = vi.fn();
    const button = () => screen.getByRole('button', { name: 'Rename' });
    const edit = () => {
        fireEvent.click(button());
        const title = screen.getByRole('textbox', { name: 'Document title' });
        fireEvent.change(title, { target: { value: 'New title' } });
        return title;
    };
    try {
        render(createElement(OfficeFileBar, { piece: 'docs', file: 'brief', header: { title: 'Brief', icons: [], menu: [], rename } }));
        fireEvent.keyDown(edit(), { key: 'Escape' });
        expect(rename).not.toHaveBeenCalled();
        expect(document.activeElement === button()).toBe(true);
        expect(fireEvent.keyDown(edit(), { key: 'Enter' })).toBe(false);
        expect(rename).toHaveBeenCalledWith({ title: 'New title' });
        expect(document.activeElement === button()).toBe(true);
        fireEvent.blur(edit());
        expect(document.activeElement === button()).toBe(false);
        expect(rename).toHaveBeenCalledTimes(1);
    } finally { cleanup(); window.sessionStorage.clear(); }
});
