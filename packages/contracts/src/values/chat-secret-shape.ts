/** Pure shape checks for chat text, shared by Studio and the server. Nothing is stored or echoed.
 * All checks are O(characters) over text already capped by the callers.
 */
export type ChatTextRedaction = { readonly text: string; readonly secretRedacted: boolean; readonly count: number };
export type ChatTextRedactor = (required: { readonly text: string }, optional?: { readonly secretField?: boolean }) => ChatTextRedaction;

const MIN_WORD = 40;
const MIN_MIXED_RUN = 32;
const MIN_WRAPPED_LINE = 8;
const MIN_SPACED_PIECE = 16;
const MIXED_RATIO = 0.3;
const SINGLE_CASE_ENTROPY = 3.8;
const urlPattern = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`,|;​-‍﻿]+/gi;
const wordBreak = /[\s"'`,;:()<>[\]{}=&?|]+/;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const idTail = '(?:[a-f0-9]{16,128}|[A-F0-9]{16,128}|' + uuid + ')';
const idPrefix = '[a-z]{3,}(?:-[a-z]{2,})*';
const safeIdWord = new RegExp('^(' + idPrefix + ')-' + idTail + '$');
const longWordInText = /(?<![A-Za-z0-9_+/.-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_+/=-])/g;
const secretLabelBefore = /(?:pass(?:word|wd|phrase)?|pwd|secret|token|key|credentials?|auth\w*|bearer)(?:\s+(?:is|was))?["'`\s:=-]*$/i;
const bareUuid = new RegExp('^' + uuid + '$', 'i');
const secretWords = /^(?:key|keys|auth|api|sk|pk|rk|pat|pwd|pass|session|access|refresh|private|signing|sig)$/;
const secretParts = /token|secret|passw|apikey|credential|bearer|oauth/;

/** A readable noun prefix on a hex or UUID tail. Credential-sounding or vowel-less prefixes stay suspect. */
function isReadablePrefix(required: { prefix: string }): boolean {
  return required.prefix.split('-').every(word => /[aeiouy]/.test(word) && !secretWords.test(word) && !secretParts.test(word));
}
/** Readable words and short numbers, as in `spring-sale-2026-audience-v2`. */
function isReadableSlug(required: { word: string }): boolean {
  const segments = required.word.split(/[-_]/);
  const words = segments.filter(segment => !/^v?\d{1,8}$/.test(segment));
  return segments.length >= 3 && words.every(word => /^[a-z]{2,}$/.test(word)) && isReadablePrefix({ prefix: words.join('-') });
}
function isSafeId(required: { word: string }): boolean {
  const match = safeIdWord.exec(required.word);
  return match ? isReadablePrefix({ prefix: match[1] }) : isReadableSlug(required);
}
function entropy(required: { text: string }): number {
  const counts = new Map<string, number>();
  for (const char of required.text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / required.text.length) * Math.log2(count / required.text.length);
  return bits;
}
/** Random keys change character class at most positions; names, slugs and dates rarely do. */
function isMixedRun(required: { run: string }): boolean {
  if (required.run.length < MIN_MIXED_RUN || !/[A-Za-z]/.test(required.run) || !/[A-Z0-9]/.test(required.run)) return false;
  const changes = required.run.match(/[A-Z](?=[^A-Z])|[a-z](?=[^a-z])|\d(?=\D)/g)?.length ?? 0;
  return changes / (required.run.length - 1) >= MIXED_RATIO;
}
function isHexRun(required: { run: string }): boolean {
  return /^[a-f0-9]+$/i.test(required.run) && /\d/.test(required.run) && /[a-f]/i.test(required.run);
}
function hasSingleCaseRun(required: { word: string }): boolean {
  return /(?<![A-Za-z0-9])(?:[a-z0-9]{32,}|[A-Z0-9]{32,})(?![A-Za-z0-9])/.test(required.word) && /[A-Za-z]/.test(required.word) && entropy({ text: required.word }) >= SINGLE_CASE_ENTROPY;
}
function isOpaqueWord(required: { word: string }): boolean {
  const word = required.word.replace(/^[^A-Za-z0-9/~+]+|[^A-Za-z0-9+/]+$/g, '');
  if (word.length < MIN_WORD || isSafeId({ word })) return false;
  if (/^(?:~\/|\/)/.test(word)) return word.split('/').some(segment => isOpaqueWord({ word: segment }));
  const run = word.replace(/[^A-Za-z0-9]/g, '');
  return isHexRun({ run }) || isMixedRun({ run }) || hasSingleCaseRun({ word });
}
/** Consecutive one-word lines; a token copied across wrapped lines has this form. */
export function oneWordLineRuns(required: { text: string }): readonly (readonly string[])[] {
  const runs: (readonly string[])[] = [];
  let current: string[] = [];
  for (const line of required.text.split(/\r\n|\r|\n/)) {
    const piece = line.trim();
    if (piece && !/\s/.test(piece)) { current.push(piece); continue; }
    if (current.length > 1) runs.push(current);
    current = [];
  }
  if (current.length > 1) runs.push(current);
  return runs;
}
/** Pieces of a token that was split by whitespace. Short words are refused so prose never joins up. */
export function wrappedWordRuns(required: { text: string }): readonly (readonly string[])[] {
  const runs = [...oneWordLineRuns(required)];
  const pieces = required.text.trim().split(/\s+/);
  const spaced = pieces.length > 1 && pieces.slice(0, -1).every(piece => piece.length >= MIN_SPACED_PIECE);
  if (spaced && !runs.some(run => run.length === pieces.length)) runs.push(pieces);
  return runs;
}
function isOpaqueRun(required: { pieces: readonly string[] }): boolean {
  const { pieces } = required;
  if (pieces.slice(0, -1).some(piece => piece.length < MIN_WRAPPED_LINE)) return false;
  if (pieces.some(piece => isSafeId({ word: piece }) || bareUuid.test(piece))) return false;
  const joined = pieces.join('');
  const run = joined.replace(/[^A-Za-z0-9]/g, '');
  return joined.length >= MIN_WORD && (isHexRun({ run }) || isMixedRun({ run }));
}
/** Cheap gate: should this text go through the secure token check before anything else sees it? */
export function mayHoldToken(required: { text: string }): boolean {
  return /\S{40}/.test(required.text) || wrappedWordRuns(required).some(run => run.join('').length >= MIN_WORD);
}
/** True when the text carries a bare high-entropy string that is not a URL, path or readable prefixed ID. */
export function holdsOpaqueToken(required: { text: string }): boolean {
  const text = required.text.replace(urlPattern, ' ');
  return text.split(wordBreak).some(word => isOpaqueWord({ word })) || wrappedWordRuns({ text }).some(pieces => isOpaqueRun({ pieces }));
}
/** Runs a stricter credential redactor while keeping readable prefixed IDs. An ID right after a credential
 * label is left for the redactor; other rules still see each stand-in, which is never restored once removed.
 */
export function redactKeepingSafeIds(required: { text: string; redact: ChatTextRedactor }, optional: { secretField?: boolean } = {}): ChatTextRedaction {
  if (optional.secretField) return required.redact({ text: required.text }, { secretField: true });
  let standIn = 'omsafeid';
  while (required.text.includes(standIn)) standIn += 'x';
  const kept: string[] = [];
  const shielded = required.text.replace(longWordInText, (id: string, offset: number) => {
    if (!isSafeId({ word: id }) || secretLabelBefore.test(required.text.slice(Math.max(0, offset - 32), offset))) return id;
    kept.push(id);
    return standIn + (kept.length - 1) + 'z';
  });
  const redacted = redactRemainingOpaqueWords(required.redact({ text: shielded }));
  if (!kept.length) return redacted;
  const restore = new RegExp(standIn + '(\\d+)z', 'g');
  return { ...redacted, text: redacted.text.replace(restore, (_match: string, index: string) => kept[Number(index)] ?? '') };
}

/** Keep the chat ingress's opaque-word check when the upstream redactor misses a bare key. */
function redactRemainingOpaqueWords(required: ChatTextRedaction): ChatTextRedaction {
  let count = 0;
  const text = required.text.replace(longWordInText, word => {
    if (!isOpaqueWord({ word })) return word;
    count++;
    return '[REDACTED:chat_secret]';
  });
  return count ? { text, secretRedacted: true, count: required.count + count } : required;
}
