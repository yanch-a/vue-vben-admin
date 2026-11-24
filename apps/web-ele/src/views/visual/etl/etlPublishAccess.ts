/**
 * 发布按钮是否可点。
 * 菜单操作权限（EtlWorkspace:publish）和工作区所有者必须同时满足。
 * 不满足时按钮仍显示，由页面把悬停画成不可点击。
 * @author yanch
 */
export type EtlPublishBlock = '' | 'no-permission' | 'no-workspace' | 'not-owner';

export function etlPublishBlock(input: {
  hasPublishPermission: boolean;
  hasWorkspace: boolean;
  isOwner: boolean;
}): EtlPublishBlock {
  if (!input.hasWorkspace) return 'no-workspace';
  // 角色没勾选发布时，优先说明没有权限，避免误以为只是共享身份问题。
  if (!input.hasPublishPermission) return 'no-permission';
  if (!input.isOwner) return 'not-owner';
  return '';
}
