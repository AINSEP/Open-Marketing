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

type ArgumentValue = ConfirmationCard['arguments'][string];

/** Keep nested values readable without changing or shortening the reviewed arguments. */
export function approvalArgumentsText({ card, t }: { card?: ConfirmationCard; t: ApprovalText }): string {
  if (!card) return t('Unsafe or invalid server card rejected.');
  if (card.arguments.tool !== 'om_assistant_settings_set') {
    const lines: string[] = [];
    for (const [path, value] of Object.entries(card.arguments)) appendArgument({ path, value, lines });
    return lines.join('\n');
  }
  const settings = assistantSettingsSchema.safeParse(card.arguments.input);
  if (!settings.success) return t('Unsafe or invalid server card rejected.');
  const { mode, runtimeId, provider, model, effort } = settings.data;
  return t('Chat settings') + ': ' + [runtimeId ?? provider ?? mode, model, effort].filter(Boolean).join(' · ');
}

function appendArgument({ path, value, lines }: { path: string; value: ArgumentValue; lines: string[] }) {
  if (Array.isArray(value) && value.length) {
    for (const [index, item] of value.entries()) appendArgument({ path: path + '[' + (index + 1) + ']', value: item, lines });
    return;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) lines.push(path + ': —');
    for (const [key, item] of entries) appendArgument({ path: path + '.' + key, value: item, lines });
    return;
  }
  lines.push(path + ': ' + String(value));
}

export function approvalTitle({ classification, t }: { classification: ConfirmationCard['classification']; t: ApprovalText }): string {
  switch (classification) {
    case 'spend': return t('Exact spend approval');
    case 'destructive': return t('Confirm destructive action');
    case 'generation': return t('Review generation');
    case 'write': return t('Review tool call');
  }
}
