import { expect, it } from 'vitest';
import { shippedWords, translatedLocales } from './support/words.js';

/** The chat footer sentences and the retry notice with the engine's name, for a run the AI service refused. */
const sentences = [
  'The selected AI needs sign-in or a valid API key.',
  'The selected AI has reached its usage limit. Try again later or choose another AI.',
  'The selected AI service is overloaded or unavailable. Try again in a moment.',
  '{name} needs sign-in.', '{name} has reached its usage limit.', '{name} is unavailable right now. Try again in a moment.',
];

it.each(translatedLocales)('words the AI service failures in %s', locale => {
  const words = shippedWords({ locale });
  expect(sentences.filter(sentence => !words[sentence])).toEqual([]);
});
