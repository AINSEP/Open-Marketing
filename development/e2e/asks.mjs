/** What a reply must not say. `forbidText` fails on the words anywhere. `forbidAsk` fails on them only in a sentence
 * that asks the user: a question, or a request to tell or choose. A statement may use the same words. */

/** Words that hand the next move to the user, with or without a question mark. */
const request = new RegExp([
  String.raw`\b(?:tell|let) (?:me|us)\b`,
  String.raw`\bplease\b`,
  String.raw`\b(?:can|could|would|will|do|did|are) you\b`,
  String.raw`\b(?:should|shall|may) I\b`,
  String.raw`\byou (?:need|have|will need) to\b`,
  String.raw`\byou(?:'d| would)? (?:choose|pick|select|decide|confirm|tell|say|specify|want|prefer|mean|meant|like)\b`,
  String.raw`\bI(?:'ll| will|'d| would)? need\b`,
  String.raw`\b(?:not sure|unsure|unclear|don't know|do not know|waiting for)\b`,
  // An instruction opening the sentence, or following a colon or "then".
  String.raw`(?:^|[:;]\s*|\bthen )(?:choose|pick|select|specify|confirm|say|state|name|paste|enter|provide|share|send|give|reply)\b`,
].join('|'), 'i');
/** "Which …" opening a sentence, after at most a short lead-in, is a question even without its mark. */
const opensQuestion = /^(?:[^,:;]{0,60}[,:;]\s*)?(?:(?:and|so|but|also|now) )?(?:which|what)\b/i;

/** @param {{ text: string }} required */
function sentences({ text }) {
  return text.split(/(?<=[.!?]["'”’)\]*_`]*)\s+|\n+/).map(sentence => sentence.replace(/^[\s>#*_`"'“‘(\[-]+|[\s"'”’)\]*_`]+$/g, ''));
}

/** @param {{ sentence: string }} required */
const asks = ({ sentence }) => sentence.endsWith('?') || opensQuestion.test(sentence) || request.test(sentence);

/** True when a sentence that asks the user contains the pattern.
 * @param {{ text: string, pattern: string }} required */
export function asksFor({ text, pattern }) {
  return sentences({ text }).some(sentence => RegExp(pattern, 'i').test(sentence) && asks({ sentence }));
}

/** @param {{ text: string, expect: { forbidText: string[], forbidAsk?: string[] } }} required */
export function assertNoForbiddenReply({ text, expect }) {
  const said = expect.forbidText.find(pattern => RegExp(pattern, 'i').test(text));
  const asked = said ?? (expect.forbidAsk ?? []).find(pattern => asksFor({ text, pattern }));
  if (asked !== undefined) throw Object.assign(new Error('Assistant asked for discoverable information (' + asked + ')'), { unwantedQuestion: true });
}
