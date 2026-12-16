export declare const fakeHubspotToken: string;
export declare function createHubspotFake(optional?: { token?: string }): {
  fetch: typeof fetch;
  state: { contacts: Map<string, { id: string; properties: Record<string, string> }>; deals: Map<string, { id: string; properties: Record<string, string> }>;
    notes: { id: string; properties: Record<string, string>; associations: unknown }[];
    calls: { method: string; path: string; body: unknown; authorized: boolean }[]; nextId: number };
};
