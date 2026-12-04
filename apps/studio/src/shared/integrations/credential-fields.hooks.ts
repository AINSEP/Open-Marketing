import { useEffect, useRef, useState, type ChangeEvent } from 'react';

/** Controlled values let Jini remask on form reset before a credential write starts. */
export function useCredentialSecret() {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  useEffect(() => {
    const form = ref.current?.form;
    const reset = () => setValue('');
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, []);
  return { ref, value, onChange: (event: ChangeEvent<HTMLInputElement>) => setValue(event.currentTarget.value) };
}
