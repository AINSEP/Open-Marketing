// @vitest-environment jsdom
import { createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { connectPdf } from '../src/pages/office/model/office-pdf.js';
import { testStudio } from './support/studio.js';

vi.mock('@jini-ai/agent-plugins/office/pdf', () => ({
  loadPdfPage: () => ({
    mount({ root }: { root: HTMLElement }) {
      const pdf = createRoot(root);
      pdf.render('PDF viewer');
      return () => pdf.unmount();
    },
  }),
}));

function PdfHost({ release }: { release: () => void }) {
  useLayoutEffect(() => release, [release]);
  return null;
}

it('releases the PDF root outside the React commit when changing views', async () => {
  const studio = testStudio();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const parent = document.createElement('div');
  const target = document.createElement('div');
  const hostRoot = createRoot(parent);
  const signal = new AbortController().signal;
  const unsubscribe = vi.fn();
  try {
    const pdf = await connectPdf({
      page: { html: '', assets: ['/api/addons/v1/office-assets/pdf/page.mjs'] },
      host: { render: () => undefined, loadStylesheet: async () => () => {}, importModule: async () => ({}) },
      api: studio.props.api, runtime: studio.props.runtime, signal,
      session: { getSnapshot: () => ({ tools: [] }), subscribe: () => unsubscribe },
    });
    await act(async () => {
      const release = await pdf.mount({ root: target, signal, t: key => key, route: { piece: 'pdf', view: 'list' } });
      hostRoot.render(createElement(PdfHost, { release }));
    });
    expect(target.textContent).toBe('PDF viewer');
    await act(async () => hostRoot.render(null));
    expect(unsubscribe).toHaveBeenCalledOnce();
    await act(async () => studio.timer.advance({ ms: 0 }));
    expect(target.textContent).toBe('');
    expect(error.mock.calls.flat().join(' ')).not.toContain('Attempted to synchronously unmount a root');
  } finally {
    await act(async () => hostRoot.unmount());
    error.mockRestore();
    studio.dispose();
  }
});
