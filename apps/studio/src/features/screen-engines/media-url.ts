import { mediaContentUrlPattern } from '@open-marketing/contracts';

/** Web addresses and inline data load as written; a Media library file is made absolute. Nothing else loads. */
export function screenMediaUrl({ url }: { url: string }): string | null {
  if (mediaContentUrlPattern.test(url)) return new URL(url, window.location.origin).href;
  return /^(https?:\/\/|data:(image|video)\/)/i.test(url) ? url : null;
}
