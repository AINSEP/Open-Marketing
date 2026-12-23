/** Pick an ad platform item by name. The typed number field stays whenever there is no list to pick from. */
import type { ChangeEvent, ReactNode } from 'react';
import { Select } from '@jini-ai/ui/admin-widgets';
import type { SelectProps } from '@jini-ai/ui/admin-widgets';
import { selectChange } from '../ui/select-change.js';
import type { AdChoices } from './ad-choices.hooks.js';
import { keepSelected, type NamedOption } from './ad-connections.hooks.js';

export type AdChoiceText = { label: string; numberLabel: string; choose: string; loading: string; failed: string; empty: string; shortened: string };
export type AdChoiceFieldProps = {
  choices: AdChoices; value: string; change(input: { value: string }): void; text: AdChoiceText; hint: ReactNode; hintId: string;
  agentHandle: string; name?: string; required?: boolean; className?: string; translate: SelectProps['translate'];
};

/** The ID is shown only to tell two equal names apart. A value that is not listed stays selected. */
export function choiceOptions({ items, value }: { items: AdChoices['items']; value: string }): NamedOption[] {
  const listed = items.map(item => ({ value: item.id,
    label: items.some(other => other !== item && other.label === item.label) ? `${item.label} (${item.id})` : item.label }));
  return keepSelected({ options: listed, value, label: value });
}

function inputChange({ change }: { change(input: { value: string }): void }) {
  return (event: ChangeEvent<HTMLInputElement>) => change({ value: event.target.value });
}

function notice({ choices, text }: { choices: AdChoices; text: AdChoiceText }): string {
  if (choices.status === 'loading') return text.loading;
  if (choices.status === 'failed') return choices.reason ? '' : text.failed;
  return choices.status === 'ready' ? text.empty : '';
}

export function AdChoiceField(props: AdChoiceFieldProps) {
  return props.choices.status === 'ready' && props.choices.items.length > 0 ? <ListedChoice {...props} /> : <TypedChoice {...props} />;
}

function TypedChoice({ choices, value, change, text, hint, hintId, agentHandle, name, required, className }: AdChoiceFieldProps) {
  const sentence = notice({ choices, text });
  return <>
    {choices.reason && <p className="measure-help" role="note">{choices.reason}</p>}
    <label>{text.numberLabel} <input className={className} data-agent-element={agentHandle} name={name} maxLength={256} required={required} value={value} onChange={inputChange({ change })} aria-describedby={hintId} /></label>
    <p id={hintId} className="measure-help">{sentence && <span>{sentence} </span>}{hint}</p>
  </>;
}

function ListedChoice({ choices, value, change, text, hintId, agentHandle, name, className, translate }: AdChoiceFieldProps) {
  return <>
    <label>{text.label}<Select aria-label={text.label} agentHandle={agentHandle} value={value} onChange={selectChange({ change })}
      options={[{ value: '', label: text.choose }, ...choiceOptions({ items: choices.items, value })]} translate={translate} /></label>
    {name && <input type="hidden" name={name} value={value} />}
    {choices.hasMore && <>
      <label>{text.numberLabel} <input className={className} maxLength={256} value={value} onChange={inputChange({ change })} aria-describedby={hintId} /></label>
      <p id={hintId} className="measure-help">{text.shortened}</p>
    </>}
  </>;
}

export type AccountCheckText = { checking: string; found(input: { name: string }): string; missing: string; failed: string };

function checkSentence({ check, accountId, text }: { check: AdChoices; accountId: string; text: AccountCheckText }): string {
  if (check.status === 'idle') return '';
  if (check.status === 'loading') return text.checking;
  if (check.status === 'failed') return check.reason ?? text.failed;
  const found = check.items.find(item => item.id === accountId);
  return found ? text.found({ name: found.label }) : text.missing;
}

/** Says whether a typed account ID works, or why not. */
export function AccountCheck({ check, accountId, text }: { check: AdChoices; accountId: string; text: AccountCheckText }) {
  const sentence = checkSentence({ check, accountId, text });
  return sentence ? <p className="measure-help" role="status">{sentence}</p> : null;
}
