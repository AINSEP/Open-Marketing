import type { ChangeEvent } from 'react';
import type { SelectProps } from '@jini-ai/ui/admin-widgets';

/** Adapt Jini's positional Select callback to an owned object argument at the JSX binding. */
export function selectChange({ change }: { change(input: { value: string }): void }): SelectProps['onChange'] {
  return value => change({ value });
}

/** The same adapter for a native text input. */
export function inputChange({ change }: { change(input: { value: string }): void }) {
  return (event: ChangeEvent<HTMLInputElement>) => change({ value: event.target.value });
}
