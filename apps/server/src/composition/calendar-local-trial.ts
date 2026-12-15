// LOCAL TRIAL ONLY - do not commit. The calendar itself now loads through the real bundled path.
// LOCAL TRIAL ONLY - a scripted OpenAI-compatible model so the assistant can create one event
// without real AI turns. Turn 1 searches the catalog, turn 2 runs create_event, turn 3 reports.
type Message = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: { id: string; function: { name: string } }[] };
type ChatBody = { model?: string; messages?: Message[]; tools?: { function: { name: string } }[] };

function nextTurn(body: ChatBody): { calls?: { name: string; input: unknown }[]; text?: string } {
    const messages = body.messages ?? [];
    const advertised = (body.tools ?? []).map(tool => tool.function.name);
    const names = new Map(messages.flatMap(message => message.tool_calls ?? []).map(call => [call.id, call.function.name]));
    const last = [...messages].reverse().find(message => message.role === 'tool');
    const lastName = last?.tool_call_id ? names.get(last.tool_call_id) : undefined;
    const lastText = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    const event = { title: 'Assistant-made launch sync', start: '2026-12-16T14:00', end: '2026-12-16T14:30', location: 'Created by the scripted assistant' };
    if (!last) return advertised.includes('om_calendar_create_event') ? { calls: [{ name: 'om_calendar_create_event', input: event }] }
        : { calls: [{ name: 'search_tools', input: { query: 'calendar create event', limit: 5 } }] };
    if (lastName === 'search_tools') {
        const toolId = /[\w.:-]*calendar_create_event[\w.:-]*/.exec(lastText)?.[0];
        const executor = advertised.find(name => /^execute_.*delegated_tool$/.test(name) && !/readonly/.test(name));
        if (toolId && executor) return { calls: [{ name: executor, input: { toolId, input: event } }] };
        return { text: 'Scripted trial: search_tools did not return om_calendar_create_event or no write executor was offered (' + advertised.join(', ') + ').' };
    }
    return { text: 'Scripted trial: ' + lastName + ' returned ' + lastText.slice(0, 400) };
}

export function scriptedCalendarUpstream(_required: Record<string, never>): { send(input: { body: string; signal: AbortSignal }): Promise<Response>; deadline(input: { timeoutMs: number }): { signal: AbortSignal; dispose(): void } } {
    let count = 0;
    return {
        async send({ body }) {
            const parsed = JSON.parse(body) as ChatBody;
            const turn = nextTurn(parsed);
            count += 1;
            const frame = (delta: unknown, finish: string | null = null) => JSON.stringify({ id: 'trial-' + count, model: parsed.model, object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta, finish_reason: finish }] });
            const calls = (turn.calls ?? []).map((call, index) => ({ index, id: 'trial_' + count + '_' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }));
            const frames = [frame({ role: 'assistant' }), ...(turn.text ? [frame({ content: turn.text })] : []), ...(calls.length ? [frame({ tool_calls: calls })] : []),
                frame({}, calls.length ? 'tool_calls' : 'stop'), JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }), '[DONE]'];
            return new Response(frames.map(data => 'data: ' + data + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
        },
        deadline({ timeoutMs }) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            return { signal: controller.signal, dispose: () => clearTimeout(timer) };
        },
    };
}
