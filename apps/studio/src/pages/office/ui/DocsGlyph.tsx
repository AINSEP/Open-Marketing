import { RemixIcon } from '@jini-ai/ui';

/** Without a host icon, Jini's editor prints each icon's name as text in its toolbar. */
export function DocsGlyph({ name }: { name: string }) {
    return <RemixIcon name={name} size={16} />;
}

export function withDocsIcons<Options extends object, Editor>({ adapter }: { adapter: { mountEditor(options: Options): Editor } }) {
    return { ...adapter, mountEditor: (options: Options) => adapter.mountEditor({ ...options, Glyph: DocsGlyph }) };
}
