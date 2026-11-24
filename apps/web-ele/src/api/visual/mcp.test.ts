import { describe, expect, it } from 'vitest';

import { buildMcpEndpoint } from './mcp';

describe('buildMcpEndpoint', () => {
  it('joins the page origin with the context path', () => {
    expect(buildMcpEndpoint('http://localhost:5555', '/lmdb')).toBe(
      'http://localhost:5555/lmdb/mcp',
    );
  });

  it('keeps an absolute api base', () => {
    expect(buildMcpEndpoint('http://localhost:5555', 'http://10.0.0.8:7806/lmdb/')).toBe(
      'http://10.0.0.8:7806/lmdb/mcp',
    );
  });
});
