import { DataTable } from '@jini-ai/admin/react';
import { Button, Checkbox, Notice, Spinner, TextField } from '@jini-ai/ui-kit/react';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { FormResponses } from './FormResponses.js';
import { formTitle, useFormEditor, useFormsSettings, type SettingsHost } from './forms-settings.hooks.js';

export function FormsSettings(props: SettingsHost) {
  const t = useT();
  const forms = useFormsSettings(props);
  const columns = [{ key: 'name', header: t('Form'), cell: formName },
    { key: 'fields', header: t('Fields'), cell: fieldCount },
    { key: 'responses', header: t('Responses'), cell: responseCount },
    { key: 'edit', headerLabel: t('Actions'), cell: renderForm }];
  if (forms.loading && !forms.error) return <Spinner label={t('Loading forms…')} />;
  if (forms.error) return <section className="settings-card" aria-label={t('Published lead forms')}>
    <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(forms.error)} retrying={forms.loading} onRetry={forms.retry} />
  </section>;
  if (forms.slug) return <FormEditor key={forms.slug} {...props} slug={forms.slug} close={forms.close} />;
  return <section className="settings-card" aria-label={t('Published lead forms')}>
    <DataTable rows={forms.rows} rowKey={formKey} columns={columns} empty={<p>{t('No lead forms have been published yet.')}</p>} />
  </section>;
}

type FormRow = ReturnType<typeof useFormsSettings>['rows'][number];

function formKey({ slug }: FormRow) { return slug; }
function formName({ title }: FormRow) { return title; }
function fieldCount({ fieldCount }: FormRow) { return fieldCount; }
function responseCount({ responseCount }: FormRow) { return responseCount; }

function renderForm(row: FormRow) {
  return <EditFormButton title={row.title} edit={row.edit} />;
}

function EditFormButton({ title, edit }: { title: string; edit(): void }) {
  const t = useT();
  return <Button onPress={edit} attrs={{ 'aria-label': t('Edit {form}', { form: title }) }}>{t('Edit')}</Button>;
}

function FormEditor(props: SettingsHost & { slug: string; close(): void }) {
  const t = useT();
  const form = useFormEditor(props);
  const title = formTitle({ slug: props.slug });
  return <section className="settings-card" aria-label={title}>
    <Button variant="secondary" onPress={props.close} disabled={form.operation.waiting}>{t('Back to forms')}</Button>
    <h2>{title}</h2>
    {form.loading && <Spinner label={t('Opening form…')} />}
    {form.error && <Notice tone="danger">{t(form.error)}</Notice>}
    {form.rows.length > 0 && <fieldset disabled={form.operation.waiting}>
      <legend>{t('Questions visitors see')}</legend>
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
