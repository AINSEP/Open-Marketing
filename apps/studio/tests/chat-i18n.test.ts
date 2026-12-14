/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { I18nProvider } from '@jini-ai/ui';
import { supportedLocales } from '@open-marketing/contracts';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { studioDictionaries, studioRtlLocales } from '../src/app/shell/i18n/studio-dictionaries.js';
import { approvalDictionaries } from '../src/features/approve/index.js';
import { chatRunDictionaries } from '../src/features/chat-run/index.js';
import { localizeChatRunNotice } from '../src/features/chat-run/model/localized-transport.js';
import { omChatDictionaries, OMChatPane } from '../src/widgets/om-chat/index.js';
import { ChatApproval } from '../src/widgets/om-chat/ChatApproval.js';
import { testStudio } from './support/studio.js';
import { openChatSettings, renderWithStudioUi as render } from './support/render.js';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
  for (const method of ['showModal', 'close']) Reflect.deleteProperty(HTMLDialogElement.prototype, method);
});

function placeholders({ text }: { text: string }) {
  return (text.match(/\{\w+\}/g) ?? []).sort();
}

const dictionaries = [
  { feature: 'chat dock', dictionary: omChatDictionaries, sourceKeys: ['API keys', 'Send', 'Show {label}', 'Clean up chats', 'Delete selected', 'Folder added to the message: {path}.', 'Sign in using this CLI in your terminal.'] },
  { feature: 'approvals', dictionary: approvalDictionaries, sourceKeys: ['Exact arguments', 'Daily budget: {budget} · Nominal flight estimate: {exposure}'] },
  { feature: 'chat runs', dictionary: chatRunDictionaries, sourceKeys: [
    "We couldn't confirm your message. Check saved chat before sending again.",
    'Invalid chat request field ({field}). Reload and try again.',
    'Prompt must contain text and be at most 65,536 UTF-8 bytes.',
    'This looks like a key or token, so it was not sent. Your draft is still here. Ask me for the connection card to save it.',
    'Saved your {platform} token securely. Checking it now.',
  ] },
];

it('translates the saved-chat instruction while retaining the incident diagnostic', () => {
  const instruction = "We couldn't confirm your message. Check saved chat before sending again.";
  const diagnostic = 'Run service unavailable. (Incident ID: fixture-trace)';
  const translate = ({ key }: { key: string }) => key === instruction ? chatRunDictionaries.es[instruction] : key;
  expect(localizeChatRunNotice({ message: instruction + ' ' + diagnostic, t: key => translate({ key }) }))
    .toBe(chatRunDictionaries.es[instruction] + ' ' + diagnostic);
});

it.each(dictionaries)('$feature covers the same source keys and placeholders in all 21 locales', ({ dictionary, sourceKeys }) => {
  expect(Object.keys(dictionary)).toEqual(supportedLocales.slice(1));
  const keys = Object.keys(dictionary.es);
  expect(keys).toEqual(expect.arrayContaining(sourceKeys));
  for (const [locale, copy] of Object.entries(dictionary)) {
    expect(Object.keys(copy), locale).toEqual(keys);
    for (const key of keys) {
      expect(copy[key].trim(), locale + ' · ' + key).not.toBe('');
      expect(placeholders({ text: copy[key] }), locale + ' · ' + key).toEqual(placeholders({ text: key }));
    }
  }
});

it.each([
  { locale: 'en', dir: 'ltr', assistant: 'Assistant', gear: 'Chat settings', keys: 'API keys', send: 'Send', allow: 'Allow once', argumentsLabel: 'Exact arguments',
    refusal: 'This looks like a key or token, so it was not sent.' },
  { locale: 'es', dir: 'ltr', assistant: 'Asistente', gear: 'Ajustes del chat', keys: 'Claves de API', send: 'Enviar', allow: 'Permitir una vez', argumentsLabel: 'Argumentos exactos',
    refusal: 'Parece una clave o un token, así que no se envió.' },
  { locale: 'ar', dir: 'rtl', assistant: 'المساعد', gear: 'إعدادات المحادثة', keys: 'مفاتيح API', send: 'إرسال', allow: 'السماح مرة واحدة', argumentsLabel: 'المعاملات الدقيقة',
    refusal: 'يبدو أن النص يتضمن مفتاحًا أو رمز وصول، لذا لم يُرسَل.' },
] as const)('renders chat controls, dialog, refusal, and approval in $locale', async ({ locale, dir, assistant, gear, keys, send, allow, argumentsLabel, refusal }) => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const host = testStudio();
  try {
    const snapshot = await host.props.api.snapshot({});
    if (!snapshot.ok) throw new Error('Expected sample approval card');
    const card = { ...snapshot.value.cards[0]!, classification: 'write' as const, arguments: { tool: 'vendor_fixture_write', input: { count: 2 } } };
    render(createElement(I18nProvider, { initialLocale: locale, dictionaries: studioDictionaries, rtlLocales: studioRtlLocales,
      children: [createElement(OMChatPane, { key: 'chat', ...host.props, sample: true, available: true, open: true, toggle() {} }),
        createElement(ChatApproval, { key: 'approval', card, api: host.props.api, runtime: host.props.runtime, sample: true })] }));
    expect(document.documentElement.dir).toBe(dir);
    expect(screen.getByRole('complementary', { name: assistant })).toBeDefined();
    expect(screen.getByRole('button', { name: send })).toBeDefined();
    expect(screen.getByRole('button', { name: allow })).toBeDefined();
    const args = screen.getByLabelText(argumentsLabel);
    expect(args.textContent).toContain('"count": 2');
    expect(args.closest('details')?.open).toBe(false);
    await act(async () => host.props.session.refuseSend({ message: 'This looks like a key or token, so it was not sent. Your draft is still here. Ask me for the connection card to save it.' }));
    expect(screen.getByRole('alert').textContent).toContain(refusal);
    openChatSettings({ label: gear });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: keys })));
    expect(screen.getByRole('heading', { name: keys })).toBeDefined();
  } finally { host.dispose(); }
});
