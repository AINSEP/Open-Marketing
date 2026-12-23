import { DocsGlyph } from '../ui/DocsGlyph.js';

/** The Jini Docs adapter with OM's toolbar icons. */
export function withDocsIcons<Options extends Record<never, never>, Editor>({ adapter }: { adapter: { mountEditor(options: Options): Editor } }) {
    return { ...adapter, mountEditor: (options: Options) => adapter.mountEditor({ ...options, Glyph: DocsGlyph }) };
}
