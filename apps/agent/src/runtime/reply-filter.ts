/** Filter tool-shaped prose before any delta is published or saved. Keep Markdown code fences intact. */
type JsonCursor = { depth: number; quoted: boolean; escape: boolean };
const toolNamespaces = ['om_', 'vendor_', 'mcp_', 'media_', 'page.', 'navigation.'];
// Website addresses such as /home/pricing are ordinary report content, so match the actual home on Linux.
const localStarts = ['file://', '/Users/', '~/'];
const pathStart = String.raw`(?:file:\/\/|\/Users\/|~\/|[A-Za-z]?:[\\/]Users[\\/])`;
const fenceStart = '`{3,}|~{3,}';
// A link to a file opens nothing in Studio and can name the owner's folders, so only its label is kept.
const fileExtensions = 'png|jpe?g|gif|webp|avif|svg|pdf|mp4|mov|webm|html?|md|csv|tsv|xlsx?|docx?|pptx?|txt|json';
const linkDestination = [String.raw`(?:sandbox:|\/tmp\/|\/private\/|\/var\/folders\/|\/mnt\/data\/|[A-Za-z]:[\\/])`,
  // A relative file name: no scheme, and not a Studio route, anchor or query.
  String.raw`(?![A-Za-z][\w+.-]*:|[\/#?])[^()\n<>"?#]*\.(?:${fileExtensions})(?=[>)\s])`];
const linkBody = String.raw`(?:[^()\n]|\([^()\n]*\))*`;
// Longer than this is released as ordinary text, where the path filter still applies.
const unfinishedLink = /!(?=$)|!?\[[^[\]\n]{0,200}(?:\](?:\((?:[^()\n]|\([^()\n]{0,100}\)?){0,600})?)?$/u;
// Some models wrap a renderer directive in private-use characters. Studio cannot draw it.
const directiveStart = '\uE200';
const directiveStop = /[\uE201\n]/u;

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

function homeMarkers({ localHome }: { localHome?: string }) {
 const home = localHome?.replace(/[\\/]+$/u, '');
 if (!home) return { roots: [], pattern: '' };
 const slash = home.replaceAll('\\', '/');
 const uri = 'file://' + (slash.startsWith('/') ? '' : '/') + slash;
 const roots = [...new Set([home, slash, uri, encodeURI(uri)])];
 const escaped = roots.map(root => root.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&'));
 return { roots, pattern: '(?:' + escaped.join('|') + ')(?=[\\\\/\\s<>"\x27\x60)\\]]|$)' };
}

// Assignments and spaces inside a home name can split a path across ordinary token boundaries.
function pendingHome({ text, roots }: { text: string; roots: readonly string[] }) {
 let held = 0;
 for (const root of roots) {
  for (let i = Math.max(0, text.length - root.length); i < text.length - held; i++) {
   if (i && /[\w/:]/u.test(text[i - 1])) continue;
   if (root.startsWith(text.slice(i))) { held = text.length - i; break; }
  }
 }
 return held;
}

function localLink({ paths }: { paths: string }): string {
  const destinations = [paths, ...linkDestination].join('|');
  return String.raw`!?\[([^[\]\n]{0,200})\]\(\s*<?(?:${destinations})${linkBody}\)`;
}

export function createReplyFilter({ tools, localHome }: { tools: readonly string[]; localHome?: string }) {
 const { roots, pattern } = homeMarkers({ localHome });
 const paths = pattern ? '(?:' + pattern + '|' + pathStart + ')' : pathStart;
 // Keep fenced examples, but redact the actual home there too, including file URLs.
 const fencedPath = pattern ? '|(?<![\\w/:])(' + pattern + ')' : '';
 const names = [...new Set(['visualize', ...tools.filter(name => /^[\w.-]+$/.test(name))])];
 const explicitNames = names.map(name => name.replaceAll('.', '\\.'));
 const delegatedNames = toolNamespaces.map(prefix => prefix.replaceAll('.', '\\.') + '[\\w.-]+');
 const calls = [...explicitNames, ...delegatedNames].join('|');
 const marker = new RegExp(`(${fenceStart})|(?<![\\w/:])(${paths})|${directiveStart}|(?<![\\w.-])(?:${calls})\\{|${localLink({ paths })}`);
 const pathLabel = new RegExp(`^(?:${paths})`);
 const prefixes = [...names, ...toolNamespaces, ...localStarts, ':\\users\\', ':/users/'].map(value => value.toLowerCase());
 let pending = '';
 let fence = '';
 let skippingPath = false;
 let json: JsonCursor | undefined;
 let adjoining = false;
 let directive = false;

 // A leaked call can carry further argument groups, written with no space between them.
 function openAdjoining({ text }: { text: string }) {
  if (adjoining && text.startsWith('{')) json = { depth: 0, quoted: false, escape: false };
  adjoining = false;
 }

 // An unclosed directive ends with its line, so it cannot swallow the rest of a reply.
 function afterDirective({ text }: { text: string }): string {
  const end = text.search(directiveStop);
  directive = end === -1;
  if (directive) return '';
  return text.slice(text[end] === '\n' ? end : end + 1);
 }

 function skip({ text }: { text: string }): string {
  if (json) {
   const end = afterJson({ cursor: json, text });
   if (json.depth === 0) { json = undefined; adjoining = true; }
   return text.slice(end);
  }
  if (directive) return afterDirective({ text });
  const end = text.search(/[\s<>"'`)\]]/u);
  skippingPath = end === -1;
  return skippingPath ? '' : text.slice(end);
 }

 function copySafeTail({ rest, finish, markerLength }: { rest: string; finish: boolean; markerLength?: number }) {
  const held = finish ? 0 : markerLength ?? Math.max(trailingPrefix({ text: rest, prefixes }), pendingHome({ text: rest, roots }));
  pending = rest.slice(rest.length - held);
  return rest.slice(0, rest.length - held);
 }

 function keepMarker({ match }: { match: RegExpExecArray }): boolean {
  if (match[1]) {
   fence = fence ? '' : match[0];
   return true;
  }
  if (match[2]) skippingPath = true;
  else if (match[0] === directiveStart) directive = true;
  else json = { depth: 1, quoted: false, escape: false };
  return false;
 }

 function matchMarker({ text }: { text: string }) {
  return fence ? new RegExp('(' + fence[0] + '{' + fence.length + ',})' + fencedPath).exec(text) : marker.exec(text);
 }

 // Wait for the next character before treating a bare home or a fence as complete.
 function incomplete({ match, rest }: { match: RegExpExecArray; rest: string }) {
  return match.index + match[0].length === rest.length && (Boolean(match[1]) || roots.includes(match[0]));
 }

 // A link's label goes back through the filter, unless the label is itself the file's path.
 function consume({ match, parts, rest }: { match: RegExpExecArray; parts: string[]; rest: string }): string {
  if (match[3] !== undefined) return (pathLabel.test(match[3]) ? '' : match[3]) + rest;
  if (keepMarker({ match })) parts.push(match[0]);
  return rest;
 }

 function scan({ text, finish }: { text: string; finish: boolean }): string {
  let rest = pending + text;
  pending = '';
  // A link is judged whole, so an open one waits for its closing bracket.
  const open = finish ? '' : unfinishedLink.exec(rest)?.[0] ?? '';
  rest = rest.slice(0, rest.length - open.length);
  const parts: string[] = [];
  while (rest) {
   openAdjoining({ text: rest });
   if (json || skippingPath || directive) { rest = skip({ text: rest }); continue; }
   const match = matchMarker({ text: rest });
   if (!match || (!finish && incomplete({ match, rest }))) {
    parts.push(copySafeTail({ rest, finish, markerLength: match?.[0].length }));
    break;
   }
   parts.push(rest.slice(0, match.index));
   rest = consume({ match, parts, rest: rest.slice(match.index + match[0].length) });
  }
  pending += open;
  return parts.join('');
 }

 return {
  push: ({ text }: { text: string }) => scan({ text, finish: false }),
  flush() {
   const result = scan({ text: '', finish: true });
   json = undefined;
   skippingPath = false;
   adjoining = false;
   directive = false;
   fence = '';
   return result;
  },
 };
}
