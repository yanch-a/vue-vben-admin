import { describe, expect, it } from 'vitest';

import type { EtlWorkspaceDocument } from '#/api/visual/etl';

import { buildEtlValidateDocument } from './etlValidatePayload';

function sampleDocument(): EtlWorkspaceDocument {
  return {
    formatVersion: '1.0',
    workspace: { id: '1', name: 'ws' },
    resources: {
      src: { kind: 'database', bindingRef: 'b1', displayName: 'src' },
    },
    variables: { limit: 10 },
    pipelines: [
      {
        id: 'current',
        name: '当前',
        enabled: true,
        dependsOn: [],
        nodes: [
          {
            id: 'read',
            name: 'read',
            type: 'database.query',
            typeVersion: 1,
            resourceRef: 'src',
            config: { sql: 'select 1' },
          },
        ],
        edges: [],
      },
      {
        id: 'other',
        name: '其它',
        enabled: true,
        dependsOn: [],
        nodes: [
          {
            id: 'draft',
            name: 'draft',
            type: 'database.query',
            typeVersion: 1,
            config: { sql: 1 as any },
          },
        ],
        edges: [],
      },
    ],
  };
}

describe('buildEtlValidateDocument', () => {
  it('keeps the full workspace when pipelineId is omitted', () => {
    const document = sampleDocument();
    expect(buildEtlValidateDocument(document)).toBe(document);
  });

  it('drops other pipelines for scoped validation', () => {
    const slim = buildEtlValidateDocument(sampleDocument(), 'current');
    expect(slim.pipelines.map((item) => item.id)).toEqual(['current']);
    expect(slim.resources.src?.bindingRef).toBe('b1');
    expect(slim.variables.limit).toBe(10);
  });
});
