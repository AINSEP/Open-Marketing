import type { ComponentProps } from 'react';
import type { Library } from '@openuidev/react-lang';
import { library as published } from '@openuidev/intelligent-ui-library';
import { useHostMediaUrl } from './media.hooks.js';

export const publishedImage: Library['components'][string] = published.components['Image']!;
const PublishedImage = publishedImage.component;

/** The library's own picture, with the app deciding which address it loads. */
export function HostImage(args: ComponentProps<typeof PublishedImage>) {
  const props = args.props as { src?: unknown };
  const src = useHostMediaUrl({ url: props.src });
  return <PublishedImage {...args} props={{ ...props, src: src ?? '' }} />;
}

export function HostVideo({ src, title }: { src: unknown; title: unknown }) {
  const url = useHostMediaUrl({ url: src });
  const name = typeof title === 'string' ? title : '';
  return url ? <video src={url} controls playsInline preload="metadata" aria-label={name} style={{ display: 'block', width: '100%' }} />
    : <span role="img" aria-label={name}>{name}</span>;
}
