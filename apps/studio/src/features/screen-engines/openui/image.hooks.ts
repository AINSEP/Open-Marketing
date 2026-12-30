import { useContext } from 'react';
import { OpenUiHostContext } from './host.js';

export function useHostImage({ src, alt }: { src: unknown; alt: unknown }) {
  const host = useContext(OpenUiHostContext);
  return { url: typeof src === 'string' ? host?.resolveImage({ url: src }) ?? null : null, alt: typeof alt === 'string' ? alt : '' };
}
