/**
 * 发布按钮门禁：普通用户没有发布权限时保持可见，但不可点。
 * @author yanch
 */
import { describe, expect, it } from 'vitest';

import { etlPublishBlock } from './etlPublishAccess';

describe('etlPublishBlock', () => {
  it('allows the workspace owner who has the publish operation', () => {
    expect(
      etlPublishBlock({
        hasWorkspace: true,
        isOwner: true,
        hasPublishPermission: true,
      }),
    ).toBe('');
  });

  it('blocks a regular user who can see the button but has no publish permission', () => {
    expect(
      etlPublishBlock({
        hasWorkspace: true,
        isOwner: true,
        hasPublishPermission: false,
      }),
    ).toBe('no-permission');
  });

  it('blocks a shared editor even when the role includes publish', () => {
    expect(
      etlPublishBlock({
        hasWorkspace: true,
        isOwner: false,
        hasPublishPermission: true,
      }),
    ).toBe('not-owner');
  });

  it('prefers the missing permission when the user is also not the owner', () => {
    expect(
      etlPublishBlock({
        hasWorkspace: true,
        isOwner: false,
        hasPublishPermission: false,
      }),
    ).toBe('no-permission');
  });

  it('blocks when no workspace is open', () => {
    expect(
      etlPublishBlock({
        hasWorkspace: false,
        isOwner: true,
        hasPublishPermission: true,
      }),
    ).toBe('no-workspace');
  });
});
