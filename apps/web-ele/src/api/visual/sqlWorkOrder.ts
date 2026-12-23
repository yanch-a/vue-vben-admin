import { adminUrl } from '#/config';
import request from '#/utils/request';

const url = adminUrl + '/sqlWorkOrder/';

export interface SqlAuditHit {
  ruleCode?: string;
  severity?: string;
  message?: string;
}

export interface StatementAuditFinding {
  statementIndex: number;
  sqlPreview?: string;
  statementKind?: string;
  hits?: SqlAuditHit[];
  estimatedRows?: number | null;
  estimatedRowsStatus?: string;
  estimatedRowsNote?: string;
  status?: string;
}

/** 审计流水线单步 */
export interface SqlAuditStep {
  code?: string;
  title?: string;
  status?: string;
  detail?: string;
  durationMs?: number;
}

/** 规则覆盖统计 */
export interface SqlAuditCoverage {
  totalRules?: number;
  activeRules?: number;
  hitRules?: number;
  cleanRules?: number;
  skippedByDialect?: number;
  disabledRules?: number;
  hitRuleCodes?: string[];
  skippedRuleCodes?: string[];
}

/** AI 审计接口完整返回 */
export interface SqlAuditResult {
  order?: SqlWorkOrder;
  steps?: SqlAuditStep[];
  coverage?: SqlAuditCoverage;
  ruleReportMarkdown?: string;
  aiAdviceMarkdown?: string;
  question?: string;
  modelId?: number | string;
  modelName?: string;
  durationMs?: number;
  errorCount?: number;
  warningCount?: number;
  statementFindings?: StatementAuditFinding[];
  ruleHits?: SqlAuditHit[];
  /** RULES | AI_AUDIT */
  phase?: string;
  /** success | failed | skipped | pending */
  aiStatus?: string;
  aiError?: string;
}

export interface SqlWorkOrder {
  id: number | string;
  submitterId?: number | string;
  title: string;
  dbConfigId: number | string;
  instanceName: string;
  dbType: string;
  scriptText?: string;
  scriptHash?: string;
  status: string;
  currentVersion: number;
  riskLevel?: string;
  riskScore?: number;
  aiModelId?: number | string;
  aiAuditReport?: string;
  ruleHitsJson?: string;
  statementFindingsJson?: string;
  auditDetail?: string;
  forceSubmitted?: number;
  ignoreWarnings?: number;
  failFast?: number;
  scheduledExecuteAt?: string;
  submitterName?: string;
  reviewerName?: string;
  reviewComment?: string;
  rollbackComplete?: number;
  executionMessage?: string;
  createTime?: string;
  updateTime?: string;
}

export function workOrderCapabilities() {
  return request({ url: url + 'capabilities', method: 'get' });
}

export function workOrderPage(
  params: Record<string, any>,
  showErrorMessage = true,
) {
  return request({
    url: url + 'page',
    method: 'get',
    params,
    showErrorMessage,
  });
}

export function workOrderDetail(
  id: number | string,
  showErrorMessage = true,
) {
  return request({
    url: url + id,
    method: 'get',
    showErrorMessage,
  });
}

export function saveWorkOrder(data: Record<string, any>) {
  return request({ url: url + 'save', method: 'post', data });
}

export function submitWorkOrder(
  id: number | string,
  data?: { forceSubmit?: boolean; forceReason?: string },
) {
  return request({ url: url + id + '/submit', method: 'post', data: data || {} });
}

/** 逐条执行明细（detail.executionResults），旧工单为空列表 */
export interface SqlWorkOrderExecutionResult {
  /** 后端从 0 开始计数 */
  index?: number;
  sqlPreview?: string;
  status?: string;
  affectedRows?: number | null;
  durationMs?: number | null;
  errorMessage?: string;
}

/** 提交人草稿/已驳回工单规则预检：只跑内置规则，不调大模型，不改变工单状态 */
export function precheckWorkOrder(id: number | string) {
  return request({ url: url + id + '/precheck', method: 'post', timeout: 0 });
}

/** 提交人撤回本人待审批工单，撤回后回到草稿 */
export function withdrawWorkOrder(id: number | string) {
  return request({ url: url + id + '/withdraw', method: 'post' });
}

/** 提交人删除本人草稿工单 */
export function deleteWorkOrderDraft(id: number | string) {
  return request({ url: url + id, method: 'delete' });
}

/** 规则预审（快路径）：立即返回规则步骤与报告，不调大模型 */
export function auditWorkOrderRules(id: number | string) {
  return request({ url: url + id + '/audit/rules', method: 'post', timeout: 0 });
}

export function auditWorkOrder(id: number | string, data: Record<string, any>) {
  return request({ url: url + id + '/audit', method: 'post', data, timeout: 0 });
}

export function reviewWorkOrder(id: number | string, data: Record<string, any>) {
  return request({ url: url + id + '/review', method: 'post', data });
}

export function executeWorkOrder(
  id: number | string,
  allowIncompleteRollback: boolean,
  extra?: { ignoreWarnings?: boolean; failFast?: boolean },
) {
  return request({
    url: url + id + '/execute',
    method: 'post',
    data: { allowIncompleteRollback, ...(extra || {}) },
    timeout: 0,
  });
}

/** 变更窗口外强制执行（需要 SqlWorkOrder:windowOverride 权限，原因写入工单审计） */
export function executeWorkOrderOverride(
  id: number | string,
  overrideReason: string,
  allowIncompleteRollback: boolean,
  extra?: { ignoreWarnings?: boolean; failFast?: boolean },
) {
  return request({
    url: url + id + '/executeOverride',
    method: 'post',
    data: { allowIncompleteRollback, overrideReason, ...(extra || {}) },
    timeout: 0,
  });
}

export function downloadWorkOrderRollback(id: number | string) {
  return request({ url: url + id + '/rollback', method: 'get', responseType: 'blob', timeout: 0 });
}
