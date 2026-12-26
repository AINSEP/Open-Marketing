/** Filter tool-shaped prose before any delta is published or saved. Keep Markdown code fences intact. */
type JsonCursor = { depth: number; quoted: boolean; escape: boolean };
const toolNamespaces = ['om_', 'vendor_', 'mcp_', 'media_', 'page.', 'navigation.'];
// Website addresses such as /home/pricing are ordinary report content, so match the actual home on Linux.
const localStarts = ['file://', '/Users/', '~/'];
const pathStart = String.raw`(?:file:\/\/|\/Users\/|~\/|[A-Za-z]?:[\\/]Users[\\/])`;
const fenceStart = '`{3,}|~{3,}';

function jsonCharacter({ cursor, char }: { cursor: JsonCursor; char: string }) {
 if (cursor.escape) { cursor.escape = false; return; }
 if (cursor.quoted && char === '\\') { cursor.escape = true; return; }
 if (char === '"') { cursor.quoted = !cursor.quoted; return; }
 if (cursor.quoted) return;
 if (char === '{') cursor.depth++;
 if (char === '}') cursor.depth--;
}

function afterJson({ cursor, text }: { cursor: JsonCursor; text: string }): number {
 for (let index = 0; index < text.length; index++) {
  jsonCharacter({ cursor, char: text[index] });
  if (cursor.depth === 0) return index + 1;
 }
 return text.length;
}

function trailingPrefix({ text, prefixes }: { text: string; prefixes: readonly string[] }): number {
 // Only a token at the end can be split across consecutive chunks.
 const suffix = /(?:^|[\s([<"`'])([^\s([<"`']+|[`~]{1,2})$/u.exec(text)?.[1] ?? '';
 const token = suffix.toLowerCase();
 if (token && prefixes.some(prefix => prefix.startsWith(token))) return suffix.length;
 if (/^[\w.-]+$/.test(token) && toolNamespaces.some(namespace => token.startsWith(namespace))) return suffix.length;
 return /[`~]{1,2}$/.exec(text)?.[0].length ?? 0;
}

function incompleteFence({ match, rest, finish }: { match: RegExpExecArray; rest: string; finish: boolean }) {
 return !finish && Boolean(match[1]) && match.index + match[0].length === rest.length;
}

export function createReplyFilter({ tools, localHome }: { tools: readonly string[]; localHome?: string }) {
 const home = localHome?.replace(/[\\/]+$/u, '');
 const homePrefix = home ? home + (home.includes('\\') ? '\\' : '/') : '';
 const escapedHome = homePrefix.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
 const paths = homePrefix ? '(?:' + escapedHome + '|' + pathStart + ')' : pathStart;
 // Keep fenced examples, but redact the actual home there too, including file URLs.
 const fencedPath = homePrefix ? '|(?<![\\w/:])((?:file://)?' + escapedHome + ')' : '';
 const names = [...new Set(['visualize', ...tools.filter(name => /^[\w.-]+$/.test(name))])];
 const explicitNames = names.map(name => name.replaceAll('.', '\\.'));
 const delegatedNames = toolNamespaces.map(prefix => prefix.replaceAll('.', '\\.') + '[\\w.-]+');
 const calls = [...explicitNames, ...delegatedNames].join('|');
 const marker = new RegExp(`(${fenceStart})|(?<![\\w/:])(${paths})|(?<![\\w.-])(?:${calls})\\{`);
 const prefixes = [...names, ...toolNamespaces, ...localStarts, homePrefix, 'file://' + homePrefix, ':\\users\\', ':/users/'].map(value => value.toLowerCase());
 let pending = '';
 let fence = '';
 let skippingPath = false;
 let json: JsonCursor | undefined;

 function skip({ text }: { text: string }): string {
  if (json) {
   const end = afterJson({ cursor: json, text });
   if (json.depth === 0) json = undefined;
   return text.slice(end);
  }
  const end = text.search(/[\s<>"'`)\]]/u);
  skippingPath = end === -1;
  return skippingPath ? '' : text.slice(end);
 }

 function copySafeTail({ rest, finish, fence }: { rest: string; finish: boolean; fence?: string }) {
  const held = finish ? 0 : fence?.length ?? trailingPrefix({ text: rest, prefixes });
  pending = rest.slice(rest.length - held);
  return rest.slice(0, rest.length - held);
 }

 function keepMarker({ match }: { match: RegExpExecArray }): boolean {
  if (match[1]) {
   fence = fence ? '' : match[0];
   return true;
  }
  if (match[2]) skippingPath = true;
  else json = { depth: 1, quoted: false, escape: false };
  return false;
 }

 function matchMarker({ text }: { text: string }) {
  return fence ? new RegExp('(' + fence[0] + '{' + fence.length + ',})' + fencedPath).exec(text) : marker.exec(text);
 }

 function scan({ text, finish }: { text: string; finish: boolean }): string {
  let rest = pending + text;
  pending = '';
  const parts: string[] = [];
  while (rest) {
   if (json || skippingPath) { rest = skip({ text: rest }); continue; }
   const match = matchMarker({ text: rest });
   if (!match || incompleteFence({ match, rest, finish })) {
    parts.push(copySafeTail({ rest, finish, fence: match?.[1] }));
    break;
   }
   parts.push(rest.slice(0, match.index));
   rest = rest.slice(match.index + match[0].length);
   if (keepMarker({ match })) parts.push(match[0]);
  }
  return parts.join('');
 }

 return {
  push: ({ text }: { text: string }) => scan({ text, finish: false }),
  flush() {
   const result = scan({ text: '', finish: true });
   json = undefined;
   skippingPath = false;
   fence = '';
   return result;
  },
 };
}
