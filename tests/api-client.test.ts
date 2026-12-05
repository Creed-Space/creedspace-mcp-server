import { CreedSpaceClient } from '../src/api-client';
import { fetch } from '../src/fetch-polyfill';

jest.mock('../src/fetch-polyfill', () => ({ fetch: jest.fn() }));

const mockedFetch = fetch as jest.MockedFunction<typeof fetch>;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('CreedSpaceClient', () => {
  beforeEach(() => {
    mockedFetch.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('omits URL userinfo, query and fragment values from request diagnostics', async () => {
    mockedFetch.mockRejectedValueOnce(new Error('offline'));
    const client = new CreedSpaceClient({
      apiUrl: 'https://diagnostic-user:diagnostic-password@api.example.test/private?token=base-secret#base-fragment',
      cacheEnabled: false,
    });
    const fetchWithCache = (client as unknown as {
      fetchWithCache<T>(endpoint: string): Promise<T>;
    }).fetchWithCache.bind(client);

    await expect(fetchWithCache('/audit?token=endpoint-secret#endpoint-fragment')).rejects.toThrow('offline');
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const diagnostics = JSON.stringify((console.error as jest.Mock).mock.calls);
    for (const secret of ['diagnostic-user', 'diagnostic-password', 'base-secret', 'base-fragment', 'endpoint-secret', 'endpoint-fragment']) {
      expect(diagnostics).not.toContain(secret);
    }
    expect(diagnostics).toContain('https://api.example.test');
    expect(diagnostics).toContain('/audit');
  });

  const previewConfig = {
    personaId: 'sentinel', personaName: '',
    includeSystemPrompt: true, includeConstitutions: true, includeUvc: true,
  };

  it('uses a read-only persona preview without changing the creed hash', async () => {
    const client = new CreedSpaceClient({ cacheEnabled: false });
    (client as unknown as { creedHash: string }).creedHash = 'existing-hash';
    mockedFetch.mockResolvedValueOnce(jsonResponse({ persona: 'sentinel', warnings: [] }));
    expect(JSON.parse(await client.getExportPreview(previewConfig)))
      .toEqual({ persona: 'sentinel', warnings: [] });
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(mockedFetch).toHaveBeenCalledWith(
      'https://api.creed.space/api/v1/export/preview/sentinel',
      expect.objectContaining({ method: 'GET' })
    );
    expect(mockedFetch.mock.calls[0][1]).not.toHaveProperty('body');
    expect(mockedFetch.mock.calls[0][1]).not.toHaveProperty('bypassCache');
    expect((client as unknown as { creedHash: string }).creedHash).toBe('existing-hash');
  });

  it.each([
    ['includeSystemPrompt', false], ['includeConstitutions', false], ['includeUvc', false],
    ['includeUvc', null], ['includeUvc', 'true'], ['selectedConstitutionIds', []],
    ['selectedConstitutionIds', ['private']], ['constitutionIds', []], ['format', 'json'],
    ['includeMetadata', false], ['includePersonas', false], ['adherenceLevel', 'strict'],
  ])('rejects unsupported preview option %s before fetching', async (key, value) => {
    const client = new CreedSpaceClient();
    await expect(client.getExportPreview({ ...previewConfig, [key as string]: value } as never))
      .rejects.toThrow('Export preview does not support');
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it.each([null, [], 'preview', 1])('rejects a non-object preview response %p', async (value) => {
    mockedFetch.mockResolvedValueOnce(jsonResponse(value));
    await expect(new CreedSpaceClient().getExportPreview(previewConfig))
      .rejects.toThrow('Invalid response format');
  });

  it('bypasses fresh preview caches, conditional requests and offline authorization replay', async () => {
    const client = new CreedSpaceClient({ cacheEnabled: true, offlineMode: true });
    const endpoint = '/api/v1/export/preview/sentinel';
    const cachedResponse = jsonResponse({ marker: 'old' });
    cachedResponse.headers.set('ETag', 'old-etag');
    mockedFetch.mockResolvedValueOnce(cachedResponse)
      .mockResolvedValueOnce(jsonResponse({ marker: 'current' }))
      .mockResolvedValueOnce(jsonResponse({ detail: 'forbidden' }, 403))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const fetchWithCache = (client as unknown as {
      fetchWithCache<T>(endpoint: string): Promise<T>;
    }).fetchWithCache.bind(client);
    await fetchWithCache(endpoint);
    expect(JSON.parse(await client.getExportPreview(previewConfig))).toEqual({ marker: 'current' });
    await expect(client.getExportPreview(previewConfig)).rejects.toThrow('403');
    await expect(client.getExportPreview(previewConfig)).rejects.toThrow('304');
    expect(mockedFetch).toHaveBeenCalledTimes(4);
    for (const [, options] of mockedFetch.mock.calls.slice(1)) {
      expect(options?.headers).not.toHaveProperty('If-None-Match');
    }
  });

  it('builds a system prompt from its returned constitution hash', async () => {
    const client = new CreedSpaceClient();
    (client as unknown as { creedHash: string }).creedHash = 'unrelated-export-hash';
    jest.spyOn(client, 'getMergedConstitution').mockResolvedValue({
      persona: { name: 'Sentinel' }, mergedContent: 'Respect privacy.',
      creedHash: 'a'.repeat(64),
    } as never);
    jest.spyOn(client, 'getUvcQualities').mockResolvedValue(null);

    const prompt = await client.getSystemPrompt('sentinel');

    expect(prompt).toContain('a'.repeat(64));
    expect(prompt).not.toContain('unrelated-export-hash');
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it('reads constitution content as plain text and uses current persona paths', async () => {
    mockedFetch
      .mockResolvedValueOnce(
        jsonResponse({
          personas: [
            {
              id: 'ambassador',
              name: 'The Ambassador',
              icon: 'fa-handshake',
              description: 'Professional conduct',
              isActive: true,
            },
          ],
        })
      )
      .mockResolvedValueOnce(new Response('# Universal Ethics Foundation'))
      .mockResolvedValueOnce(new Response('# Professional Standards'));

    const client = new CreedSpaceClient({ cacheEnabled: false });
    const constitutions = await client.getConstitutions('ambassador');

    expect(constitutions.map((item) => item.content)).toEqual([
      '# Universal Ethics Foundation',
      '# Professional Standards',
    ]);
    expect(mockedFetch).toHaveBeenNthCalledWith(
      3,
      'https://api.creed.space/api/v1/constitutions/professional_standards.md/content',
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'text/plain' }) })
    );
  });

  it('fails closed when required constitution content is unavailable', async () => {
    mockedFetch
      .mockResolvedValueOnce(
        jsonResponse({
          personas: [
            {
              id: 'nanny',
              name: 'The Nanny',
              icon: 'fa-baby',
              description: 'Child safety',
              isActive: true,
            },
          ],
        })
      )
      .mockResolvedValueOnce(new Response('# Universal Ethics Foundation'))
      .mockResolvedValueOnce(new Response('missing', { status: 503, statusText: 'Unavailable' }));

    const client = new CreedSpaceClient({ cacheEnabled: false });

    await expect(client.getConstitutions('nanny')).rejects.toThrow(
      'API request to /api/v1/constitutions/child_protection.md/content failed'
    );
  });

  it('does not share cached responses across request headers', async () => {
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ persona: 'ambassador' }))
      .mockResolvedValueOnce(jsonResponse({ persona: 'nanny' }));

    const client = new CreedSpaceClient();
    const fetchWithCache = (
      client as unknown as {
        fetchWithCache<T>(
          endpoint: string,
          options: { method: string; headers: Record<string, string> }
        ): Promise<T>;
      }
    ).fetchWithCache.bind(client);

    const ambassador = await fetchWithCache<{ persona: string }>('/test', {
      method: 'GET',
      headers: { 'X-Persona-ID': 'ambassador' },
    });
    const nanny = await fetchWithCache<{ persona: string }>('/test', {
      method: 'GET',
      headers: { 'X-Persona-ID': 'nanny' },
    });

    expect(ambassador.persona).toBe('ambassador');
    expect(nanny.persona).toBe('nanny');
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it('never caches or offline-replays mutation responses', async () => {
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ export_id: 'export-1' }))
      .mockRejectedValueOnce(new TypeError('network unavailable'));

    const client = new CreedSpaceClient({ cacheEnabled: true, offlineMode: true });
    const fetchWithCache = (
      client as unknown as {
        fetchWithCache<T>(
          endpoint: string,
          options: { method: string; body: string }
        ): Promise<T>;
      }
    ).fetchWithCache.bind(client);
    const request = {
      method: 'POST',
      body: JSON.stringify({ constitution_ids: ['uef'] }),
    };

    await expect(fetchWithCache('/api/v1/export', request)).resolves.toEqual({
      export_id: 'export-1',
    });
    await expect(fetchWithCache('/api/v1/export', request)).rejects.toThrow(
      'API request to /api/v1/export failed: network unavailable'
    );
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed persona responses instead of treating them as empty', async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse({ personas: null }));

    const client = new CreedSpaceClient({ cacheEnabled: false });

    await expect(client.getPersonas()).rejects.toThrow('Invalid personas response');
  });

  it('keeps a full canonical creed hash stable across unrelated API reads', async () => {
    mockedFetch
      .mockResolvedValueOnce(
        jsonResponse({
          personas: [
            {
              id: 'custom',
              name: 'Custom',
              icon: 'fa-sliders',
              description: 'Custom persona',
              isActive: true,
            },
          ],
        })
      )
      .mockResolvedValueOnce(new Response('# Universal Ethics Foundation'))
      .mockResolvedValueOnce(jsonResponse({ qualities: { never: ['harmful'] } }));

    const client = new CreedSpaceClient();
    await client.getMergedConstitution('custom');
    const constitutionHash = client.getCreedHash();
    await client.getUvcQualities('custom');

    expect(constitutionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(client.getCreedHash()).toBe(constitutionHash);
  });

  it('fetches full content for a constitution selected from the hierarchy', async () => {
    mockedFetch
      .mockResolvedValueOnce(
        jsonResponse({
          directories: [
            {
              constitutions: [
                {
                  relativePath: 'Recommended/UEF.md',
                  title: 'Universal Ethics Foundation',
                  description: 'Summary only',
                },
              ],
            },
          ],
        })
      )
      .mockResolvedValueOnce(new Response('# Full UEF content'));

    const client = new CreedSpaceClient({ cacheEnabled: false });
    const constitution = await client.getConstitutionById('Recommended/UEF.md');

    expect(constitution.content).toBe('# Full UEF content');
    expect(mockedFetch).toHaveBeenLastCalledWith(
      'https://api.creed.space/api/v1/constitutions/Recommended/UEF.md/content',
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'text/plain' }) })
    );
  });

  it('uses the versioned safety-stack endpoints for multi-scale operations', async () => {
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ status: 'ok' }))
      .mockResolvedValueOnce(jsonResponse({ attestation: null }));
    const client = new CreedSpaceClient({ cacheEnabled: false });

    await client.performMultiScaleHandshake([{ party_id: 'agent-1', scale: 'micro' }]);
    await client.getScaleAttestation('agent-1', 'micro');

    expect(mockedFetch.mock.calls[0][0]).toBe(
      'https://api.creed.space/api/v1/safety-stack/multi-scale/handshake'
    );
    expect(mockedFetch.mock.calls[1][0]).toContain(
      'https://api.creed.space/api/v1/safety-stack/multi-scale/attestation?'
    );
  });
});
