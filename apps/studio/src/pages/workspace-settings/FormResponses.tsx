import { Button, Notice } from '@jini-ai/ui-kit/react';
import { useI18n } from '@jini-ai/ui';
import { useFormResponses, type FormResponse } from './form-responses.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

export function FormResponses(props: SettingsHost & { slug: string }) {
  const { t } = useI18n();
  const form = useFormResponses(props);
  return <>
    <Button variant="secondary" onPress={form.preview}>{t('Preview form')}</Button>
    <Button variant="secondary" onPress={form.show}>{t('Show responses')}</Button>
    {form.error && <Notice tone="danger">{t(form.error)}</Notice>}
    {form.html && <iframe title={t('Preview form')} sandbox="" srcDoc={form.html} width="100%" height={360} />}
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
  return <li><time dateTime={response.submittedAt}>{received}</time> {Object.entries(response.data).filter(isAnswer).map(answer).join(', ')}</li>;
}

/** The om_ fields are bookkeeping the form sends with the answers. */
function isAnswer([field]: [string, unknown]) { return !field.startsWith('om_'); }
function answer([field, value]: [string, unknown]) { return field + ': ' + String(value); }
