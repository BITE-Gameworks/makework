// The browser's Cache API as far as code/docsBuffer.ts uses it: entries in the order they were last put.
export function fakeCaches() {
  const stores = new Map<string, Map<string, { body: string; headers: Headers }>>();
  const cacheOf = (name: string) => {
    const store = stores.get(name) ?? new Map<string, { body: string; headers: Headers }>();
    stores.set(name, store);
    const response = ({ body, headers }: { body: string; headers: Headers }) => new Response(body, { headers });
    return {
      put: async (url: string, given: Response) => {
        const entry = { body: await given.text(), headers: given.headers };
        store.delete(url);
        store.set(url, entry);
      },
      match: async (url: string) => (store.has(url) ? response(store.get(url)!) : undefined),
      matchAll: async () => [...store.values()].map(response),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (at: { url: string }) => store.delete(at.url),
    };
  };
  return { open: async (name: string) => cacheOf(name), delete: async (name: string) => stores.delete(name) };
}
