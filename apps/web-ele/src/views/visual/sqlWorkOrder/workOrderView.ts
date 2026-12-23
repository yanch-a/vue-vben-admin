/**
 * SQL 工单页面的纯函数：操作按钮可见性与逐条执行明细归一化，便于单测覆盖。
 */

export type WorkOrderScope = 'mine' | 'review';

export interface WorkOrderActionContext {
  dba: boolean;
  scope: WorkOrderScope;
  /** 当前登录用户 ID；未知时为 undefined，此时退化为按 scope 判断 */
  currentUserId?: number | string | null;
}

export interface WorkOrderActionRow {
  status?: string;
  submitterId?: number | string | null;
}

/** 判断工单是否由当前用户提交；无法判断时返回 undefined。 */
export function isOwnWorkOrder(
  row: WorkOrderActionRow | undefined,
  currentUserId?: number | string | null,
): boolean | undefined {
  const submitter = row?.submitterId;
  if (submitter == null || submitter === '' || currentUserId == null || currentUserId === '') {
    return undefined;
  }
  return String(submitter) === String(currentUserId);
}

/**
 * 是否处于「本人提单」视角：
 * 普通提交人始终是；DBA 在「我的工单」是；在「审批台」仅当该行确认为本人提交时是。
 */
export function isSubmitterView(
  ctx: WorkOrderActionContext,
  row?: WorkOrderActionRow,
): boolean {
  if (!ctx.dba || ctx.scope === 'mine') return true;
  return isOwnWorkOrder(row, ctx.currentUserId) === true;
}

const EDITABLE_STATUSES = ['DRAFT', 'REJECTED'];

/** 编辑 / 规则预检 / 提交：本人草稿或已驳回工单 */
export function canEditWorkOrder(ctx: WorkOrderActionContext, row: WorkOrderActionRow) {
  return isSubmitterView(ctx, row)
    && EDITABLE_STATUSES.includes(String(row?.status || ''))
    && isOwnWorkOrder(row, ctx.currentUserId) !== false;
}

export const canPrecheckWorkOrder = canEditWorkOrder;
export const canSubmitWorkOrder = canEditWorkOrder;

/** 删除草稿：仅本人 DRAFT */
export function canDeleteWorkOrderDraft(ctx: WorkOrderActionContext, row: WorkOrderActionRow) {
  return isSubmitterView(ctx, row)
    && row?.status === 'DRAFT'
    && isOwnWorkOrder(row, ctx.currentUserId) !== false;
}

/** 撤回：仅本人 PENDING（DBA 在审批台看到自己提交的待审工单时也可撤回） */
export function canWithdrawWorkOrder(ctx: WorkOrderActionContext, row: WorkOrderActionRow) {
  if (row?.status !== 'PENDING') return false;
  const own = isOwnWorkOrder(row, ctx.currentUserId);
  if (own !== undefined) return own;
  return !ctx.dba || ctx.scope === 'mine';
}

/** 逐条执行明细（后端 detail.executionResults） */
export interface WorkOrderExecutionResult {
  /** 1 起的序号，用于展示 */
  seq: number;
  sqlPreview: string;
  status: string;
  affectedRows: number | null;
  durationMs: number | null;
  errorMessage: string;
}

function toFiniteNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * 归一化逐条执行明细。
 * 后端 index 从 0 开始；旧工单没有明细时返回空数组，由页面展示「暂无逐条执行明细」。
 */
export function normalizeExecutionResults(input: unknown): WorkOrderExecutionResult[] {
  let list: unknown = input;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item: any, position: number) => {
      const index = toFiniteNumber(item.index);
      const affected = toFiniteNumber(item.affectedRows);
      return {
        seq: index == null ? position + 1 : index + 1,
        sqlPreview: String(item.sqlPreview ?? item.sql ?? ''),
        status: String(item.status ?? '').toUpperCase(),
        // 失败语句后端记 -1，展示为 -
        affectedRows: affected == null || affected < 0 ? null : affected,
        durationMs: toFiniteNumber(item.durationMs),
        errorMessage: String(item.errorMessage ?? item.error ?? ''),
      };
    });
}

export function executionResultStatusType(status?: string) {
  if (status === 'SUCCESS') return 'success';
  if (status === 'FAILED') return 'danger';
  if (status === 'SKIPPED') return 'info';
  return 'info';
}

/** 返回中文状态文案（由调用方再经 $tr 翻译） */
export function executionResultStatusLabel(status?: string) {
  if (status === 'SUCCESS') return '成功';
  if (status === 'FAILED') return '失败';
  if (status === 'SKIPPED') return '跳过';
  return status || '-';
}

/** 是否展示「逐条执行明细」区块：已进入执行流程或已有明细 */
export function shouldShowExecutionResults(status?: string, results?: unknown[]) {
  if (Array.isArray(results) && results.length > 0) return true;
  return ['PREPARING', 'EXECUTING', 'SUCCESS', 'FAILED'].includes(String(status || ''));
}
