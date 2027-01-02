import { useContext } from 'react';
import { OpenUiHostContext } from './host.js';

/** The address to load for a picture or video the model named, or null to load nothing. */
export function useHostMediaUrl({ url }: { url: unknown }): string | null {
  const host = useContext(OpenUiHostContext);
  return typeof url === 'string' ? host?.resolveMedia({ url }) ?? null : null;
}
