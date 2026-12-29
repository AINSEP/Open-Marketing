import { Button, Notice } from '@jini-ai/ui-kit/react';
import { useI18n } from '@jini-ai/ui';
import { answerText, useFormResponses, type FormResponse } from './form-responses.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

/** Same rules as the server's hosted form page (inbound/public.ts), light in every theme. Change both together. */
const previewStyle = '<style>'
  + 'body{margin:16px;font:16px/1.5 system-ui,sans-serif;color:#1c2421;background:#fff}form label{display:block}form .jini-form-field{margin:0 0 12px}'
  + 'form input:not([type=checkbox],[type=radio],[type=hidden]),form select,form textarea{display:block;box-sizing:border-box;width:100%;max-width:420px;margin-top:4px;padding:8px 10px;font:inherit;border:1px solid #7b8a84;border-radius:8px}'
  + 'form .jini-form-field:has(>input[type=checkbox]){display:flex;flex-wrap:wrap;align-items:center;gap:8px}form .jini-form-field>input[type=checkbox]{order:-1;margin:0}'
  + 'form button{padding:8px 18px;font:inherit;font-weight:600;color:#fff;background:#007a52;border:0;border-radius:8px}'
  + '</style>';

export function FormResponses(props: SettingsHost & { slug: string }) {
  const { t } = useI18n();
  const form = useFormResponses(props);
  return <>
    <Button variant="secondary" onPress={form.preview}>{t('Preview form')}</Button>
    <Button variant="secondary" onPress={form.show}>{t('Show responses')}</Button>
    {form.error && <Notice tone="danger">{t(form.error)}</Notice>}
    {form.html && <iframe title={t('Preview form')} sandbox="" srcDoc={previewStyle + form.html} width="100%" height={360} />}
    {form.responses?.length === 0 && !form.more && <p>{t('No responses yet.')}</p>}
    {form.responses && <ul aria-label={t('Responses')}>{form.responses.map(renderResponse)}</ul>}
    {form.more && <Button variant="secondary" onPress={form.more}>{t('Show more responses')}</Button>}
  </>;
}

function renderResponse(response: FormResponse) {
  return <ResponseItem key={response.id} response={response} />;
}

function ResponseItem({ response }: { response: FormResponse }) {
  const { locale } = useI18n();
  const received = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(response.submittedAt));
  return <li><time dateTime={response.submittedAt}>{received}</time> {answerText({ data: response.data })}</li>;
}
