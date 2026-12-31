/** @vitest-environment jsdom */
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { ToolCard } from '@jini-ai/chat/react';
import { conversationSchema } from '@open-marketing/contracts';
import { savedMessages } from '../src/widgets/om-chat/dock-transcript.hooks.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio, TestChatProviders } from './support/studio.js';

it('reopens a saved tool table with its download and CSV actions', async () => {
  const host = testStudio();
  try {
    const preview = { columns: ['spendMicros', 'spend'], rows: [{ spendMicros: '9007199254740993', spend: 4 }],
      files: [{ name: 'chart.csv', url: '/api/media/asset/content' }] };
    const operationId = 'read-records';
    const { messages } = conversationSchema.parse({
      conversation: { conversationId: 'saved', title: 'Saved chat', createdAt: 100, updatedAt: 100 }, cursor: null,
      messages: [{ id: 'reply', role: 'assistant', text: '', toolSteps: [
        { kind: 'request', operationId, name: 'read_records' },
        { kind: 'result', operationId, status: 'completed', preview },
      ] }],
    });
    const saved = savedMessages({ state: { ...host.props.session.getSnapshot(), messages } });
    const [use, result] = saved.at(-1)?.events ?? [];
    if (use?.kind !== 'tool_use' || result?.kind !== 'tool_result') throw new Error('Missing saved tool pair');
    expect(result.toolUseId).toBe(use.id);
    expect(result.content).toBe(JSON.stringify(preview));
    render(createElement(ToolCard, { use, result }), { wrapper: TestChatProviders });
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(await screen.findByRole('table')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'chart.csv' });
    expect(link.getAttribute('href')).toBe('/api/media/asset/content');
    expect(link.getAttribute('download')).toBe('chart.csv');
    expect(screen.getByText('Download CSV')).toBeTruthy();
  } finally { cleanup(); host.dispose(); }
});
