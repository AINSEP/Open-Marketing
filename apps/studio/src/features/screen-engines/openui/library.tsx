/**
 * The components a model may draw with. The published set minus the ones that reach the network on
 * their own: HtmlView runs model-written scripts with public CDNs allowed, YouTube embeds a third
 * party, and Image loads any URL, which would let a reply carry data out in a query string. Image is
 * replaced by one the app resolves.
 */
import { defineComponent, type Library } from '@openuidev/react-lang';
import { library as published } from '@openuidev/intelligent-ui-library';
import { z } from 'zod/v4';
import { HostImage } from './image.js';

/** Dropped or replaced: the model is told nothing about the published versions. */
export const removedComponents = ['HtmlView', 'YouTube', 'Image'];

const image = defineComponent({
  name: 'Image',
  props: z.object({ src: z.string(), alt: z.string() }),
  description: 'A picture saved in this app’s Media library, by the URL a tool gave. Other URLs show only the alt text.',
  component: ({ props }) => <HostImage src={props.src} alt={props.alt} />,
});

export const screenLibrary: Library = published.extend({ components: { remove: removedComponents.filter(name => name !== 'Image'), override: [image] } });
