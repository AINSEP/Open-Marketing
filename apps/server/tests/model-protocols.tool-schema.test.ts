import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { modelProviderSchema } from '@open-marketing/contracts';
import { createOmCommandBinding } from '../src/composition/om-command-surface.js';
import { modelProtocols, providerRequest } from '../src/model-protocols.js';

// Regression 2026-12-30: describe_tool's top-level anyOf reached providers unchanged; Anthropic and OpenAI
// answered 400 and every chat message with their API keys failed.
type Protocol = keyof typeof modelProtocols;
type Schema = Record<string, unknown>;
type Tool = { name: string; description?: string; schema: Schema };
const combinators = ['oneOf', 'anyOf', 'allOf'];

const protocols: Record<Protocol, { provider: string; body(required: { tools: Tool[] }): Schema; schemas(required: { body: any }): Schema[] }> = {
    anthropic: { provider: 'anthropic',
        body: ({ tools }) => ({ stream: true, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }],
            tools: tools.map(({ name, description, schema }) => ({ name, description, input_schema: schema })) }),
        schemas: ({ body }) => body.tools.map(({ input_schema }: { input_schema: Schema }) => input_schema) },
    openai: { provider: 'openai',
        body: ({ tools }) => ({ stream: true, stream_options: { include_usage: true }, max_completion_tokens: 16, messages: [{ role: 'user', content: 'hi' }],
            tools: tools.map(({ name, description, schema }) => ({ type: 'function', function: { name, description, parameters: schema } })) }),
        schemas: ({ body }) => body.tools.map(({ function: declared }: { function: { parameters: Schema } }) => declared.parameters) },
    google: { provider: 'google',
        body: ({ tools }) => ({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 16 },
            tools: [{ functionDeclarations: tools.map(({ name, description, schema }) => ({ name, description, parameters: schema })) }] }),
        schemas: ({ body }) => body.tools[0].functionDeclarations.map(({ parameters }: { parameters: Schema }) => parameters) },
};

function upstreamSchemas({ protocol, tools }: { protocol: Protocol; tools: Tool[] }): Schema[] {
    const { provider, body, schemas } = protocols[protocol];
    const manifest = JSON.parse(readFileSync(new URL(`../../../content/agent-plugins/${provider}/plugin.json`, import.meta.url), 'utf8'));
    const declaration = modelProviderSchema.parse(manifest.extensions['io.github.ainsep.openmarketing'].modelProvider);
    const request = modelProtocols[protocol].requestSchema.parse({ ...body({ tools }), ...(protocol === 'google' ? {} : { model: declaration.models[0].id }) });
    const wire = providerRequest({ settings: { mode: 'model', provider, model: declaration.models[0].id, connectionId: 'fixture' }, declaration, body: request, apiKey: 'fixture-key' });
    if (!wire.ok) throw new Error(wire.error.message);
    return schemas({ body: JSON.parse(wire.value.body) });
}

const all = Object.keys(protocols) as Protocol[];

it.each(all)('%s: removes top-level combinators, keeps the branch arguments and leaves nested ones', protocol => {
    const nested = { anyOf: [{ type: 'string' }, { type: 'number' }] };
    const schema = {
        properties: { shared: { type: 'string' }, nested },
        oneOf: [{ properties: { op: { const: 'a' }, first: { type: 'string' } } }, { properties: { op: { const: 'b' } } }],
        anyOf: [{ required: ['shared'] }, { properties: { shared: { type: 'number' } } }],
        allOf: [{ allOf: [{ properties: { deep: { type: 'boolean' } } }] }],
        additionalProperties: false,
    };
    const before = structuredClone(schema);
    const [sent, plain] = upstreamSchemas({ protocol, tools: [{ name: 'combined', schema }, { name: 'plain', schema: { type: 'object', properties: { nested } } }] });
    expect(sent).toEqual({ type: 'object', additionalProperties: false, properties: {
        shared: { type: 'string' }, nested, op: { anyOf: [{ const: 'a' }, { const: 'b' }] },
        first: { type: 'string' }, deep: { type: 'boolean' },
    } });
    expect(plain).toEqual({ type: 'object', properties: { nested } });
    expect(schema).toEqual(before);
});

it.each(all)('%s: sends no top-level combinator for the tools a model turn really holds', protocol => {
    const binding = createOmCommandBinding({ catalog: async () => ({ ok: true, value: [] }), dispatch: async () => ({ ok: true, value: { status: 'completed', output: {} } }) });
    const tools = binding.tools.map(tool => ({ name: tool.name, description: tool.description, schema: tool.inputSchema as Schema }));
    expect(tools.map(tool => tool.name)).toContain('describe_tool');
    const sent = upstreamSchemas({ protocol, tools });
    expect(sent).toHaveLength(tools.length);
    for (const schema of sent) {
        expect(schema.type).toBe('object');
        expect(combinators.filter(key => key in schema)).toEqual([]);
    }
    const described = sent[tools.findIndex(tool => tool.name === 'describe_tool')];
    expect(Object.keys(described.properties as Schema)).toEqual(['id', 'toolId', 'tool_id', 'name']);
});

it.each(all)('%s: keeps unconditional requirements and resolves root references', protocol => {
    const schema = {
        $defs: { base: { type: 'object', properties: { account: { type: 'string' } }, required: ['account'] } },
        allOf: [{ $ref: '#/$defs/base' }],
        oneOf: ['email', 'phone'].map(name => ({
            properties: { channel: { const: name }, [name]: { type: 'string' } }, required: ['channel', name],
        })),
    };
    const [sent] = upstreamSchemas({ protocol, tools: [{ name: 'contact', schema }] });
    expect(sent.required).toEqual(['account', 'channel']);
    expect(sent.properties).toMatchObject({ account: { type: 'string' }, email: {}, phone: {} });
});
