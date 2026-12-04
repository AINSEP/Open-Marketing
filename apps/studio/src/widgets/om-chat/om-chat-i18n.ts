import type { Locale } from '@open-marketing/contracts';
import { copyEsIdDe } from './i18n/es-id-de.js';
import { copyZhcnZhtwPtbr } from './i18n/zh-cn-zh-tw-pt-br.js';
import { copyRuFaAr } from './i18n/ru-fa-ar.js';
import { copyJaKoPl } from './i18n/ja-ko-pl.js';
import { copyHuFrUk } from './i18n/hu-fr-uk.js';
import { copyTrThIt } from './i18n/tr-th-it.js';
import { copyHiUrBn } from './i18n/hi-ur-bn.js';

export const omChatDictionaries: Record<Exclude<Locale, 'en'>, Record<string, string>> = {
  ...copyEsIdDe,
  ...copyZhcnZhtwPtbr,
  ...copyRuFaAr,
  ...copyJaKoPl,
  ...copyHuFrUk,
  ...copyTrThIt,
  ...copyHiUrBn,
};
