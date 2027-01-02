/** What a scripted model service needs to know about one request of the embedded engine. */
export interface EngineRequest { /** The engine names a new chat in a request without tools. */ naming: boolean;
 /** The name the engine offers an app tool under. */ offered(required: { name: string }): string }

/** @example const { naming, offered } = readEngineRequest({ body: input.body }); */
export function readEngineRequest({ body }: { body: string }): EngineRequest {
 const { tools = [] } = JSON.parse(body) as { tools?: { function: { name: string } }[] };
 const names = tools.map(tool => tool.function.name);
 return { naming: names.length === 0, offered: ({ name }) => names.find(offered => offered.endsWith('_' + name)) ?? name };
}

/** The answer to a naming request, in the OpenAI-compatible format. */
export function namingReply(): Response {
 const base = { id: 'naming', model: 'gpt-5.2', object: 'chat.completion.chunk', created: 1 };
 const frames = [{ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Fixture chat' }, finish_reason: 'stop' }] },
  { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }].map(frame => JSON.stringify(frame));
 return new Response([...frames, '[DONE]'].map(data => 'data: ' + data + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
}
