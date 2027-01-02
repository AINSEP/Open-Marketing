/**
 * The components a model may draw with: the published set, without HtmlView (it runs model-written
 * scripts with public CDNs allowed), plus a video player. Pictures and videos load the address the
 * app resolves, so any web address the model writes is fetched as soon as the screen is drawn.
 */
import { defineComponent, type Library } from '@openuidev/react-lang';
import { library as published } from '@openuidev/intelligent-ui-library';
import { z } from 'zod/v4';
import { HostImage, HostVideo, publishedImage } from './media.js';

/** The model is told nothing about these. */
export const removedComponents = ['HtmlView'];

const video = defineComponent({
  name: 'Video',
  props: z.object({ src: z.string(), title: z.string().optional() }),
  description: 'Video player with controls for a video file (mp4 or webm) at a URL the user or a tool gave, or one saved in the Media library. For a YouTube link use YouTube. Never invent a URL.',
  component: ({ props }) => <HostVideo src={props.src} title={props.title} />,
});

export const screenLibrary: Library = published.extend({ components: { remove: removedComponents, override: [{ ...publishedImage, component: HostImage }], add: [video] } });
