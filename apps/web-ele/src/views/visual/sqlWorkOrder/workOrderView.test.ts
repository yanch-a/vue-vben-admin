import { describe, expect, it } from 'vitest';

import {
  canDeleteWorkOrderDraft,
  canEditWorkOrder,
  canWithdrawWorkOrder,
  executionResultStatusLabel,
  normalizeExecutionResults,
  shouldShowExecutionResults,
} from './workOrderView';

describe('SQL 工单操作按钮可见性', () => {
  const dbaMine = { dba: true, scope: 'mine' as const, currentUserId: 20 };
  const dbaReview = { dba: true, scope: 'review' as const, currentUserId: 20 };
  const submitter = { dba: false, scope: 'mine' as const, currentUserId: 20 };

  it('DBA 在「我的工单」可编辑、预检、提交、删除自己的草稿', () => {
    const draft = { status: 'DRAFT', submitterId: 20 };
    expect(canEditWorkOrder(dbaMine, draft)).toBe(true);
    expect(canDeleteWorkOrderDraft(dbaMine, draft)).toBe(true);
  });

  it('普通提交人可操作自己的草稿与已驳回工单', () => {
    expect(canEditWorkOrder(submitter, { status: 'REJECTED', submitterId: '20' })).toBe(true);
    expect(canDeleteWorkOrderDraft(submitter, { status: 'REJECTED', submitterId: 20 })).toBe(false);
  });

  it('审批台不展示他人草稿操作，本人待审工单可撤回', () => {
    expect(canEditWorkOrder(dbaReview, { status: 'DRAFT', submitterId: 20 })).toBe(true);
    expect(canWithdrawWorkOrder(dbaReview, { status: 'PENDING', submitterId: 20 })).toBe(true);
    expect(canWithdrawWorkOrder(dbaReview, { status: 'PENDING', submitterId: 99 })).toBe(false);
    expect(canWithdrawWorkOrder(dbaMine, { status: 'APPROVED', submitterId: 20 })).toBe(false);
  });

  it('提交人 ID 未知时按 scope 退化判断', () => {
    expect(canWithdrawWorkOrder({ dba: true, scope: 'review' }, { status: 'PENDING' })).toBe(false);
    expect(canWithdrawWorkOrder({ dba: true, scope: 'mine' }, { status: 'PENDING' })).toBe(true);
    expect(canDeleteWorkOrderDraft({ dba: false, scope: 'mine' }, { status: 'DRAFT' })).toBe(true);
  });
});

describe('SQL 工单逐条执行明细', () => {
  it('旧工单没有明细时返回空数组', () => {
    expect(normalizeExecutionResults(undefined)).toEqual([]);
    expect(normalizeExecutionResults(null)).toEqual([]);
    expect(normalizeExecutionResults('not json')).toEqual([]);
    expect(normalizeExecutionResults({})).toEqual([]);
  });

  it('序号从 1 开始，失败语句影响行数显示为空，保留错误信息', () => {
    const rows = normalizeExecutionResults([
      { index: 0, sqlPreview: 'CREATE TABLE t (id INT)', status: 'SUCCESS', affectedRows: 0, durationMs: 12 },
      { index: 1, sqlPreview: 'INSERT INTO t VALUES (1)', status: 'failed', affectedRows: -1, durationMs: 3, errorMessage: 'duplicate key' },
    ]);
    expect(rows).toEqual([
      { seq: 1, sqlPreview: 'CREATE TABLE t (id INT)', status: 'SUCCESS', affectedRows: 0, durationMs: 12, errorMessage: '' },
      { seq: 2, sqlPreview: 'INSERT INTO t VALUES (1)', status: 'FAILED', affectedRows: null, durationMs: 3, errorMessage: 'duplicate key' },
    ]);
    expect(executionResultStatusLabel('FAILED')).toBe('失败');
  });

  it('兼容 JSON 字符串与缺失 index 的明细', () => {
    const rows = normalizeExecutionResults(JSON.stringify([{ sql: 'SELECT 1', status: 'SUCCESS' }]));
    expect(rows[0]?.seq).toBe(1);
    expect(rows[0]?.sqlPreview).toBe('SELECT 1');
  });

  it('执行流程中的工单即使没有明细也展示区块', () => {
    expect(shouldShowExecutionResults('SUCCESS', [])).toBe(true);
    expect(shouldShowExecutionResults('DRAFT', [])).toBe(false);
    expect(shouldShowExecutionResults('DRAFT', [{}])).toBe(true);
  });
});
