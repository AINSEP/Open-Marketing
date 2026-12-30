import { useHostImage } from './image.hooks.js';

export function HostImage({ src, alt }: { src: unknown; alt: unknown }) {
  const image = useHostImage({ src, alt });
  return image.url ? <img src={image.url} alt={image.alt} referrerPolicy="no-referrer" style={{ maxWidth: '100%' }} />
    : <span role="img" aria-label={image.alt}>{image.alt}</span>;
}
