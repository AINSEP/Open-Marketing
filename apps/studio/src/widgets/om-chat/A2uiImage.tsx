import { useT } from '@jini-ai/ui';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import type { InteractiveComponentEntry, InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';

/** Jini's A2UI catalog admits the basic-catalog Image, but its chat card has no renderer for it.
 * OM registers one under the same id and keeps the catalog's own props schema. */
const catalogImage = createLabCatalog({}).components.get('Image');

/** Only files from this workspace's Media library: no third-party fetch happens before consent. */
const mediaContentUrl = /^\/api\/media\/[A-Za-z0-9._~%-]{1,200}\/content$/;
const objectFit: Readonly<Record<string, string>> = { contain: 'contain', cover: 'cover', fill: 'fill', none: 'none', scaleDown: 'scale-down' };
const variants = new Set(['icon', 'avatar', 'smallFeature', 'mediumFeature', 'largeFeature', 'header']);

const text = ({ value }: { value: unknown }) => (typeof value === 'string' ? value : '');

export function A2uiImage(props: Record<string, unknown>) {
  const t = useT();
  const url = text({ value: props.url });
  if (!mediaContentUrl.test(url))
    return <span className="a2ui-placeholder" data-a2ui-status="image-refused">{t('Only images saved in Media can be shown here.')}</span>;
  const variant = variants.has(text({ value: props.variant })) ? text({ value: props.variant }) : 'mediumFeature';
  return <img className={'a2ui-image a2ui-image-' + variant} src={url} alt={text({ value: props.description })} loading="lazy"
    decoding="async" style={{ objectFit: (objectFit[text({ value: props.fit })] ?? 'fill') as 'fill' }} />;
}

export const a2uiImageEntry: InteractiveComponentEntry = {
  id: 'Image', provider: 'om', capabilities: ['image'], Component: A2uiImage,
  propsSchema: catalogImage?.propsSchema as unknown as InteractiveComponentEntry['propsSchema'],
  description: 'Show one image saved in Media. url is the contentUrl a tool returned (/api/media/<id>/content); description is its alt text.',
};

/** Adds the Image renderer to a chat surface registry. */
export function withImage(registry: InteractiveUiRegistry): InteractiveUiRegistry {
  return registry.register({ entry: a2uiImageEntry });
}
