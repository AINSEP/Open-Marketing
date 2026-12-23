import { RemixIcon } from '@jini-ai/ui';

/** Without a host icon, Jini's editor prints each icon's name as text in its toolbar. */
export function DocsGlyph({ name }: { name: string }) {
    return <RemixIcon name={name} size={16} />;
}
