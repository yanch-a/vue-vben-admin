/**
 * 结果视图：筛选和排序不能改掉源行下标，冻结列只调整展示顺序。
 *
 * @author yanch
 */
import { describe, expect, it } from 'vitest';

import {
  applyResultGridView,
  cycleResultSort,
  isActiveColumnFilter,
  orderResultColumns,
} from './resultGridView';

const formatCell = (value: unknown) => (value == null ? '' : String(value));

const rows = [
  { id: 2, name: 'Bob', note: null },
  { id: 10, name: 'alice', note: '  ' },
  { id: 3, name: 'Ann', note: 'VIP' },
];

describe('结果筛选、排序和冻结列', () => {
  it('包含不区分大小写，等于要求整格一致，空文本不算筛选', () => {
    expect(isActiveColumnFilter({ op: 'contains', text: '  ' })).toBe(false);
    expect(isActiveColumnFilter({ op: 'empty', text: '' })).toBe(true);

    const contains = applyResultGridView({
      columns: ['id', 'name', 'note'],
      rows,
      filters: { name: { op: 'contains', text: 'AN' } },
      formatCell,
    });
    expect(contains.rows.map((row) => row.name)).toEqual(['Ann']);
    expect(contains.sourceIndexes).toEqual([2]);

    const equals = applyResultGridView({
      columns: ['id', 'name'],
      rows,
      filters: { name: { op: 'equals', text: 'alice' } },
      formatCell,
    });
    expect(equals.sourceIndexes).toEqual([1]);
  });

  it('为空包含 null 和只剩空白的文本，非空只留下有内容的格子', () => {
    const empty = applyResultGridView({
      columns: ['note'],
      rows,
      filters: { note: { op: 'empty', text: '' } },
      formatCell,
    });
    expect(empty.sourceIndexes).toEqual([0, 1]);

    const filled = applyResultGridView({
      columns: ['note'],
      rows,
      filters: { note: { op: 'notEmpty', text: '' } },
      formatCell,
    });
    expect(filled.sourceIndexes).toEqual([2]);
  });

  it('数字按数值排序，空值在升序和降序都留在最后', () => {
    const asc = applyResultGridView({
      columns: ['id', 'name'],
      rows,
      sort: { column: 'id', direction: 'asc' },
      formatCell,
    });
    expect(asc.rows.map((row) => row.id)).toEqual([2, 3, 10]);
    expect(asc.sourceIndexes).toEqual([0, 2, 1]);

    const desc = applyResultGridView({
      columns: ['id', 'note'],
      rows,
      sort: { column: 'note', direction: 'desc' },
      formatCell,
    });
    expect(desc.sourceIndexes[desc.sourceIndexes.length - 1]).toBe(0);
    expect(desc.rows[0]?.note).toBe('VIP');
  });

  it('新增或未保存的行即使不符合筛选也留在视图里', () => {
    const view = applyResultGridView({
      columns: ['name'],
      rows,
      filters: { name: { op: 'equals', text: 'nobody' } },
      pinnedSourceIndexes: new Set([1]),
      formatCell,
    });
    expect(view.sourceIndexes).toEqual([1]);
    expect(view.rows[0]).toBe(rows[1]);
  });

  it('没有筛选、排序、冻结时不复制行，源下标保持为空映射', () => {
    const view = applyResultGridView({
      columns: ['id', 'name', 'note'],
      rows,
      formatCell,
    });
    expect(view.rows).toBe(rows);
    expect(view.columns).toEqual(['id', 'name', 'note']);
    expect(view.sourceIndexes).toEqual([]);
  });

  it('冻结列排到最左，其余列顺序不变，失效列名被忽略', () => {
    expect(orderResultColumns(['id', 'name', 'note'], ['note', 'missing', 'note'])).toEqual([
      'note',
      'id',
      'name',
    ]);
    const view = applyResultGridView({
      columns: ['id', 'name', 'note'],
      rows,
      frozenColumns: ['name'],
      formatCell,
    });
    expect(view.columns).toEqual(['name', 'id', 'note']);
    expect(view.sourceIndexes).toEqual([0, 1, 2]);
  });

  it('同一列点击三次后取消排序', () => {
    expect(cycleResultSort(null, 'id')).toEqual({ column: 'id', direction: 'asc' });
    expect(cycleResultSort({ column: 'id', direction: 'asc' }, 'id')).toEqual({
      column: 'id',
      direction: 'desc',
    });
    expect(cycleResultSort({ column: 'id', direction: 'desc' }, 'id')).toBeNull();
    expect(cycleResultSort({ column: 'id', direction: 'desc' }, 'name')).toEqual({
      column: 'name',
      direction: 'asc',
    });
  });
});
