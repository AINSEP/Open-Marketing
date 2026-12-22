import { useState, type FormEvent } from 'react';
import type { cardFields } from './credential-form.js';

type Fields = ReturnType<typeof cardFields>;

/** A save is possible once something is typed and every required field holds more than spaces.
 * @complexity O(f), f <=16. */
function hasValues(required: { form: HTMLFormElement; fields: Fields }): boolean {
  const data = new FormData(required.form);
  const typed = (field: Fields[number]) => String(data.get(field.name) ?? '').trim() !== '';
  return required.fields.some(typed) && required.fields.every(field => !field.required || typed(field));
}

/** Tracks only whether a private form is filled, never its values. A form reset empties it again. */
export function useFilledForm({ fields }: { fields: Fields }) {
  const [filled, setFilled] = useState(false);
  const onChange = (event: FormEvent<HTMLFormElement>): void => setFilled(hasValues({ form: event.currentTarget, fields }));
  const onReset = (): void => setFilled(false);
  return { filled, form: { onChange, onReset } };
}
