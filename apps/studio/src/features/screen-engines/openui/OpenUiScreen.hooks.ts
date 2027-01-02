import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { BuiltinActionType, type ActionEvent, type OpenUIError, type ParseResult } from '@openuidev/react-lang';
import type { ScreenAction, ScreenError, ScreenProps } from '../contract.js';

/** Form state is { field: { value } }; only the values travel with a message. */
export function formValues({ state }: { state: unknown }): Record<string, unknown> | undefined {
  const entries = Object.entries((state ?? {}) as Record<string, unknown>).flatMap(([name, field]) => {
    const value = plainValue({ field });
    return value === undefined ? [] : [[name, value] as const];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function plainValue({ field }: { field: unknown }): unknown {
  if (typeof field !== 'object' || field === null) return field;
  if ('value' in field) return field.value;
  return formValues({ state: field });
}

export function screenAction({ event }: { event: ActionEvent }): ScreenAction | null {
  if (event.type === BuiltinActionType.OpenUrl) {
    const url = event.params?.url;
    return typeof url === 'string' ? { type: 'open_link', url } : null;
  }
  if (event.type !== BuiltinActionType.ContinueConversation) return null;
  const values = formValues({ state: event.formState });
  return { type: 'send_to_assistant', message: event.humanFriendlyMessage, ...(values ? { values } : {}) };
}

/** The first parse arrives after the first render. An empty program never gets one, so it is judged now. */
function awaitingParse({ result, errors, source }: { result: ParseResult | null; errors: readonly OpenUIError[]; source: string }): boolean {
  return !result && !errors.length && !!source.trim();
}

/** What is wrong with a finished program, or null. */
export function screenProblem({ result, errors }: { result: ParseResult | null; errors: readonly OpenUIError[] }): ScreenError | null {
  if (!result?.root) return { code: result?.meta.incomplete ? 'cut_off' : 'invalid' };
  if (result.meta.incomplete) return { code: 'cut_off' };
  const bad = errors.find(error => (error as { severity?: string }).severity !== 'warning');
  const unresolved = result.meta.unresolved[0];
  if (bad) return { code: 'invalid', detail: bad.message };
  return unresolved ? { code: 'invalid', detail: unresolved } : null;
}

export function useOpenUiScreen({ source, streaming, onAction, onError }: ScreenProps) {
  const [result, setResult] = useState<ParseResult | null>(null);
  const [errors, setErrors] = useState<readonly OpenUIError[]>([]);
  useEffect(() => {
    if (streaming || awaitingParse({ result, errors, source })) return;
    onError({ error: source.trim() ? screenProblem({ result, errors }) : { code: 'invalid' } });
  }, [streaming, result, errors, onError, source]);
  const act = useCallback((event: ActionEvent) => {
    const action = screenAction({ event });
    if (action) onAction(action);
  }, [onAction]);
  // Links inside text would navigate on their own; they go out through the app's action instead.
  const click = useCallback((event: MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest('a[href]');
    if (!link) return;
    event.preventDefault();
    onAction({ type: 'open_link', url: link.getAttribute('href')! });
  }, [onAction]);
  return { parse: setResult, setErrors, act, click };
}
