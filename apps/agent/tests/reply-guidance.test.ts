import { describe, expect, it } from 'vitest';
import { replyLengthGuidance } from '@jini-ai/core/contracts/agents/reply-length';
import { replyGuidance, replyLanguage } from '../src/runtime/reply-language.js';

describe('reply settings in the system instructions', () => {
 it.each(['short', 'normal', 'detailed'] as const)('adds the Jini guidance for a %s reply', replyLength => {
  expect(replyGuidance({ replyLength })).toEqual([replyLengthGuidance({ replyLength })]);
 });

 it('keeps the reply language first and adds nothing for an unset length', () => {
  expect(replyGuidance({ locale: 'es', replyLength: 'detailed' })).toEqual([replyLanguage({ locale: 'es' }), replyLengthGuidance({ replyLength: 'detailed' })]);
  expect(replyGuidance({})).toEqual([]);
 });
});
