import { useI18n, type I18nContextValue } from '@jini-ai/ui';
import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { createDictionaryTranslator, interpolate } from '@jini-ai/core/text';
import type { ConfirmationCard } from '@open-marketing/contracts';
import { approvalDictionaries } from '../approve-i18n.js';

export type ApprovalText = I18nContextValue['t'];

const translator = createDictionaryTranslator({ featureDictionary: approvalDictionaries });

export function approvalTranslator({ locale = 'en' }: { locale?: string } = {}): ApprovalText {
  const t: ApprovalText = (key, vars = {}) => {
    const template = translator({ locale, key });
    return interpolate({ template: template === key ? approvalText({ locale, key }) : template, vars });
  };
  return t;
}

export function useApprovalText(): ApprovalText {
  const { locale } = useI18n();
  return approvalTranslator({ locale });
}

export function approvalTitle({ classification, t }: { classification: ConfirmationCard['classification']; t: ApprovalText }): string {
  switch (classification) {
    case 'spend': return t('Exact spend approval');
    case 'destructive': return t('Confirm destructive action');
    case 'generation': return t('Review generation');
    case 'write': return t('Review tool call');
  }
}
