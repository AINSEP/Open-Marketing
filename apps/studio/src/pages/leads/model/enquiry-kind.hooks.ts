import { useState } from 'react';
import type { ChangeEvent } from 'react';

/** The chosen enquiry type decides whether the lead form asks for a time. */
export function useEnquiryKind() {
  const [kind, setKind] = useState('manual');
  return { kind, reset: () => setKind('manual'), choose: (event: ChangeEvent<HTMLSelectElement>) => setKind(event.currentTarget.value) };
}
