import { expect, it } from 'vitest';
import { OM_LOCALES } from '@open-marketing/contracts';
import { studioDictionaries } from '../src/app/shell/i18n/studio-dictionaries.js';
import { serviceFailureDictionaries } from '../src/app/shell/i18n/service-failure-i18n.js';

it.each(OM_LOCALES.filter(({ code }) => code !== 'en'))('words the AI service failures in $code', ({ code }) => {
  for (const sentence of Object.keys(serviceFailureDictionaries.en)) expect(studioDictionaries[code]?.[sentence]).toBeTruthy();
});
