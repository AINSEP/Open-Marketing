import type { SelectProps } from '@jini-ai/ui/admin-widgets';

/** Adapt Jini's positional Select callback to an owned object argument at the JSX binding. */
export function selectChange({ change }: { change(input: { value: string }): void }): SelectProps['onChange'] {
  return value => change({ value });
}
