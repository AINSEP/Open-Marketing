import { useMemo } from 'react';
import { useI18n, type I18nContextValue } from '@jini-ai/ui';
import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { interpolate } from '@jini-ai/core/text';
import { assistantSettingsSchema, type ConfirmationCard } from '@open-marketing/contracts';

export type ApprovalText = I18nContextValue['t'];

/** Studio's own words come first, then the words Jini ships for approval cards. */
export function approvalTranslator({ locale = 'en', studio }: { locale?: string; studio?: ApprovalText } = {}): ApprovalText {
  return (key, vars = {}) => {
    const template = studio?.(key) ?? key;
    return interpolate({ template: template === key ? approvalText({ locale, key }) : template, vars });
  };
}

export function useApprovalText(): ApprovalText {
  const { locale, t } = useI18n();
  return useMemo(() => approvalTranslator({ locale, studio: t }), [locale, t]);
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
