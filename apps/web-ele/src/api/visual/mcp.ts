import { adminUrl, baseURL } from '#/config';
import request from '#/utils/request';

const mcpUrl = `${adminUrl}/mcp`;

/** 拼出模型工具要填写的 MCP 地址。apiBase 已是绝对地址时不再加页面来源。 */
export function buildMcpEndpoint(pageOrigin: string, apiBase: string = baseURL) {
  const base = String(apiBase || '').replace(/\/+$/, '');
  if (/^https?:\/\//i.test(base)) {
    return `${base}/mcp`;
  }
  const origin = String(pageOrigin || '').replace(/\/+$/, '');
  const path = base.startsWith('/') ? base : `/${base}`;
  return `${origin}${path}/mcp`;
}

export function listMcpAppKeys() {
  return request({ url: `${mcpUrl}/appKey/list`, method: 'get' });
}

export function applyMcpAppKey(data: { name: string; expireDays?: number | null }) {
  return request({ url: `${mcpUrl}/appKey/apply`, method: 'post', data });
}

export function revokeMcpAppKey(id: number | string) {
  return request({ url: `${mcpUrl}/appKey/revoke/${id}`, method: 'post' });
}

export function getMcpPolicy() {
  return request({ url: `${mcpUrl}/policy`, method: 'get' });
}

export function saveMcpPolicy(data: {
  enabled: boolean;
  allowInsert: boolean;
  allowUpdateDelete: boolean;
  allowDdl: boolean;
  maxRows: number;
}) {
  return request({ url: `${mcpUrl}/policy`, method: 'post', data });
}
