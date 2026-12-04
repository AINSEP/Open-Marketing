import { useI18n, type I18nContextValue } from '@jini-ai/ui';
import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { createDictionaryTranslator, interpolate } from '@jini-ai/core/text';
import { assistantSettingsSchema, type ConfirmationCard } from '@open-marketing/contracts';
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

/** Cards saved before runtime changes were approved by default still use the original digest. */
export function approvalArgumentsText({ card, t }: { card?: ConfirmationCard; t: ApprovalText }): string {
  if (!card) return t('Unsafe or invalid server card rejected.');
  if (card.arguments.tool !== 'om_assistant_settings_set') return JSON.stringify(card.arguments, null, 2);
  const settings = assistantSettingsSchema.safeParse(card.arguments.input);
  if (!settings.success) return t('Unsafe or invalid server card rejected.');
  const { mode, runtimeId, provider, model, effort } = settings.data;
  return [t('Chat settings'), runtimeId ?? provider ?? mode, model, effort].filter(Boolean).join(' · ');
}

export function approvalTitle({ classification, t }: { classification: ConfirmationCard['classification']; t: ApprovalText }): string {
  switch (classification) {
    case 'spend': return t('Exact spend approval');
    case 'destructive': return t('Confirm destructive action');
    case 'generation': return t('Review generation');
    case 'write': return t('Review tool call');
  }
}
