/** Finds a person's name in text from keyed digests alone, so the name itself is not kept until the text is cleaned. */
import { z } from 'zod';
import { erasedMark } from './person-matcher.js';

export const savedNamesSchema = z.array(z.strictObject({ words: z.number().int().min(2), digest: z.string().min(1) }));
export type SavedNames = z.infer<typeof savedNamesSchema>;
export type NameDigest = (required: { name: string }) => string;

const maxWords = 12;
const wordPattern = /[\p{L}\p{M}\p{N}]+/gu;
/** What may stand between two parts of one name: "Anne-Marie  O'Neil", "J. Smith", "ada_king". */
const gapPattern = /^[\s.'’_-]{1,3}$/u;

type Word = { text: string; start: number; end: number };
function wordsOf({ text }: { text: string }): Word[] {
    return [...text.matchAll(wordPattern)].map(found => ({ text: found[0].normalize('NFC').toLowerCase(),
        start: found.index, end: found.index + found[0].length }));
}
const joined = ({ words }: { words: readonly Word[] }) => words.map(word => word.text).join(' ');

/** Only names of two or more words are kept: a lone first name also occurs in ordinary sentences.
 * @example digestNames({ names: ['Ada King'], nameDigest }) */
export function digestNames(required: { names: readonly string[]; nameDigest: NameDigest }): SavedNames {
    const saved = new Map<string, SavedNames[number]>();
    for (const name of required.names) {
        const words = wordsOf({ text: name });
        if (name.trim().split(/\s+/u).length < 2 || words.length < 2 || words.length > maxWords) continue;
        const digest = required.nameDigest({ name: joined({ words }) });
        saved.set(digest, { words: words.length, digest });
    }
    return [...saved.values()];
}

/** @complexity One digest per word and distinct name length, less what repeats. */
export function createNameScrubber(required: { saved: SavedNames; nameDigest: NameDigest }): (input: { text: string }) => string {
    const counts = [...new Set(required.saved.map(name => name.words))].sort((left, right) => right - left);
    const digests = new Set(required.saved.map(name => name.digest));
    const known = new Map<string, boolean>();
    function isName({ name }: { name: string }): boolean {
        const before = known.get(name);
        if (before !== undefined) return before;
        if (known.size >= 50_000) known.clear();
        const found = digests.has(required.nameDigest({ name }));
        known.set(name, found);
        return found;
    }
    function nameAt({ text, words, index }: { text: string; words: readonly Word[]; index: number }): number | undefined {
        return counts.find(count => {
            const part = words.slice(index, index + count);
            const together = part.length === count && part.every((word, at) => at === 0 || gapPattern.test(text.slice(part[at - 1].end, word.start)));
            return together && isName({ name: joined({ words: part }) });
        });
    }
    return ({ text }) => {
        if (!counts.length) return text;
        const words = wordsOf({ text });
        let cleaned = '';
        let copied = 0;
        for (let index = 0; index < words.length;) {
            const count = nameAt({ text, words, index });
            if (!count) { index += 1; continue; }
            cleaned += text.slice(copied, words[index].start) + erasedMark;
            copied = words[index + count - 1].end;
            index += count;
        }
        return cleaned + text.slice(copied);
    };
}
