import { DataTable } from '@jini-ai/admin/react';
import { Button, Checkbox, Notice, Spinner, TextField } from '@jini-ai/ui-kit/react';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { FormResponses } from './FormResponses.js';
import { useFormEditor, useFormsSettings, useNewForm, type SettingsHost } from './forms-settings.hooks.js';

export function FormsSettings(props: SettingsHost) {
  const t = useT();
  const forms = useFormsSettings(props);
  const columns = [{ key: 'name', header: t('Form'), cell: formName },
    { key: 'fields', header: t('Fields'), cell: fieldCount },
    { key: 'responses', header: t('Responses'), cell: responseCount },
    { key: 'edit', headerLabel: t('Actions'), cell: renderActions }];
  if (forms.loading && !forms.error) return <Spinner label={t('Loading forms…')} />;
  if (forms.error) return <section className="settings-card" aria-label={t('Published lead forms')}>
    <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(forms.error)} retrying={forms.loading} onRetry={forms.retry} />
  </section>;
  if (forms.slug) return <FormEditor key={forms.slug} {...props} slug={forms.slug} close={forms.close} />;
  return <section className="settings-card" aria-label={t('Published lead forms')}>
    <p>{t('A form collects sign-ups and enquiries from visitors. Their answers are kept with the form and show up as leads in Activity.')}</p>
    <p>{t('To put a form on your website, copy its website code and paste it into your page. To send it to someone, copy its link.')}</p>
    {forms.localOnly && <Notice tone="warning">{t('These links work only on this computer. To put a form on your website, your workspace needs a public web address.')}</Notice>}
    <NewForm {...props} takenSlugs={forms.takenSlugs} created={forms.reload} />
    <DataTable rows={forms.rows} rowKey={formKey} columns={columns} empty={<p>{t('No lead forms have been published yet.')}</p>} />
    {forms.share.status === 'copied' && <p role="status">{t('Copied. Paste it wherever you need it.')}</p>}
    {forms.share.status === 'failed' && <p role="alert">{t('Could not copy. Select and copy this text:')} <code>{forms.share.text}</code></p>}
  </section>;
}

function NewForm(props: Parameters<typeof useNewForm>[0]) {
  const t = useT();
  const form = useNewForm(props);
  return <>
    {!form.open && <p><Button onPress={form.start}>{t('New form')}</Button></p>}
    {form.open && <form onSubmit={form.create}>
      <TextField label={t('Form name')} value={form.title} onValueChange={form.changeTitle} />
      <p>{t('A new form asks for a name and an email address. You can change the question labels after creating it.')}</p>
      <Button type="submit" disabled={form.waiting || !form.title.trim()}>{t('Create form')}</Button>
      <Button variant="secondary" onPress={form.cancel} disabled={form.waiting}>{t('Cancel')}</Button>
    </form>}
    {form.waiting && <p role="status">{t('Waiting for publication…')}</p>}
    {form.notice === 'created' && <p role="status">{t('Form created. Copy its link to share it.')}</p>}
    {form.notice === 'failed' && <Notice tone="danger">{t('Could not create the form. Check the list before trying again.')}</Notice>}
  </>;
}

type FormRow = ReturnType<typeof useFormsSettings>['rows'][number];

function formKey({ slug }: FormRow) { return slug; }
function formName({ title }: FormRow) { return title; }
function fieldCount({ fieldCount }: FormRow) { return fieldCount; }
function responseCount({ responseCount }: FormRow) { return responseCount; }

function renderActions(row: FormRow) {
  return <FormActions row={row} />;
}

function FormActions({ row }: { row: FormRow }) {
  const t = useT();
  return <>
    <Button variant="secondary" onPress={row.copyLink} attrs={{ 'aria-label': t('Copy link for {form}', { form: row.title }) }}>{t('Copy link')}</Button>
    {row.copyCode && <Button variant="secondary" onPress={row.copyCode} attrs={{ 'aria-label': t('Copy website code for {form}', { form: row.title }) }}>{t('Copy website code')}</Button>}
    <Button variant="secondary" onPress={row.edit} attrs={{ 'aria-label': t('Edit {form}', { form: row.title }) }}>{t('Edit')}</Button>
  </>;
}

function FormEditor(props: SettingsHost & { slug: string; close(): void }) {
  const t = useT();
  const form = useFormEditor(props);
  return <section className="settings-card" aria-label={form.title}>
    <Button variant="secondary" className="om-minor-action" onPress={props.close} disabled={form.operation.waiting}>{t('Back to forms')}</Button>
    <h2>{form.title}</h2>
    {form.loading && <Spinner label={t('Opening form…')} />}
    {form.error && <Notice tone="danger">{t(form.error)}</Notice>}
    {form.rows.length > 0 && <fieldset disabled={form.operation.waiting}>
      <legend>{t('Questions visitors see')}</legend>
      <TextField label={t('Form name')} value={form.name} onValueChange={form.changeName} />
      {form.rows.map(renderField)}
      <p>{t('Publishing updates the form your visitors see. Past answers stay as they were.')}</p>
      <Button onPress={form.save} disabled={!form.canSave}>{t('Publish changes')}</Button>
    </fieldset>}
    {form.operation.waiting && <p role="status">{t('Waiting for publication…')}</p>}
    {form.notice && <p role="status">{t(form.notice)}</p>}
    {!form.loading && <FormResponses api={props.api} runtime={props.runtime} slug={props.slug} />}
  </section>;
}

function renderField(row: ReturnType<typeof useFormEditor>['rows'][number]) {
  return <FormField key={row.id} row={row} />;
}

function FormField({ row }: { row: ReturnType<typeof useFormEditor>['rows'][number] }) {
  const t = useT();
  if (row.consent) return <p><strong>{row.label}</strong> {row.consent.wording}</p>;
  return <div>
    <TextField label={t('Field label for {field}', { field: row.id })} value={row.label} onValueChange={row.changeLabel} />
    <Checkbox label={t('Require an answer for {field}', { field: row.id })} checked={row.required} onCheckedChange={row.changeRequired} />
  </div>;
}
