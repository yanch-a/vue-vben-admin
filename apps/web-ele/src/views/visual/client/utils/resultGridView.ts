/**
 * 查询结果的客户端视图：按列筛选、排序，以及把列冻结到左侧。
 *
 * 这里只决定「屏幕上按什么顺序看哪些行」，不改源行对象，也不改源行下标。
 * 编辑、删除、查找继续使用源下标。筛选之后如果把下标当成数组位置，
 * 会把修改写到另一行上。
 *
 * @author yanch
 */

export type ResultFilterOp = 'contains' | 'equals' | 'empty' | 'notEmpty';

/** 一列的筛选条件。empty / notEmpty 不看 text。 */
export interface ResultColumnFilter {
  op: ResultFilterOp;
  text: string;
}

export interface ResultSort {
  column: string;
  direction: 'asc' | 'desc';
}

export interface ResultGridView {
  columns: string[];
  rows: Record<string, any>[];
  /** 与 rows 一一对应的源行下标，供编辑和查找回写。 */
  sourceIndexes: number[];
}

/** 点同一列：升序 → 降序 → 取消。点另一列从升序开始。 */
export function cycleResultSort(
  current: ResultSort | null,
  column: string,
): ResultSort | null {
  if (!column) return current;
  if (current?.column !== column) return { column, direction: 'asc' };
  if (current.direction === 'asc') return { column, direction: 'desc' };
  return null;
}

/** 包含/等于必须有文本才生效，避免空输入把整表滤成 0 行。 */
export function isActiveColumnFilter(
  filter: ResultColumnFilter | undefined,
): boolean {
  if (!filter) return false;
  if (filter.op === 'empty' || filter.op === 'notEmpty') return true;
  return filter.text.trim().length > 0;
}

/**
 * 冻结列保持用户点选的先后，排到最左；其余列维持查询结果原来的顺序。
 * 已经不在结果里的列名直接丢掉。
 */
/** 空数组表示「可视下标就是源下标」。不要为未筛选的大结果集再分配一份行号。 */
export const IDENTITY_SOURCE_INDEXES: number[] = [];

export function orderResultColumns(
  columns: string[],
  frozenColumns: string[],
): string[] {
  if (!frozenColumns.length) return columns;
  const present = new Set(columns);
  const head: string[] = [];
  const seen = new Set<string>();
  for (const name of frozenColumns) {
    if (!present.has(name) || seen.has(name)) continue;
    seen.add(name);
    head.push(name);
  }
  return [...head, ...columns.filter((name) => !seen.has(name))];
}

function formatted(value: unknown, formatCell: (value: unknown) => string): string {
  try {
    return formatCell(value);
  } catch {
    if (value == null) return '';
    return String(value);
  }
}

/** null / undefined 算空。编辑态把 NULL 显示成文字时，仍按原始空值判断。 */
function isEmptyCell(value: unknown, formatCell: (value: unknown) => string): boolean {
  if (value == null) return true;
  return formatted(value, formatCell).trim() === '';
}

export function cellMatchesFilter(
  value: unknown,
  filter: ResultColumnFilter | undefined,
  formatCell: (value: unknown) => string,
): boolean {
  if (!isActiveColumnFilter(filter) || !filter) return true;
  if (filter.op === 'empty') return isEmptyCell(value, formatCell);
  if (filter.op === 'notEmpty') return !isEmptyCell(value, formatCell);
  const left = formatted(value, formatCell).trim().toLowerCase();
  const right = filter.text.trim().toLowerCase();
  if (filter.op === 'equals') return left === right;
  return left.includes(right);
}

/**
 * 两边都能当成完整数字时按数值比，避免 "10" 排在 "2" 前面。
 * 否则按展示文本比较，并让数字片段按数值而不是字典序。
 */
function compareCellText(
  left: unknown,
  right: unknown,
  formatCell: (value: unknown) => string,
): number {
  const leftNumber = asFiniteNumber(left, formatCell);
  const rightNumber = asFiniteNumber(right, formatCell);
  if (leftNumber != null && rightNumber != null) return leftNumber - rightNumber;
  return formatted(left, formatCell).localeCompare(formatted(right, formatCell), undefined, {
    numeric: true,
    sensitivity: 'accent',
  });
}

function asFiniteNumber(
  value: unknown,
  formatCell: (value: unknown) => string,
): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? asNumber : null;
  }
  const text = formatted(value, formatCell).trim().replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 空值始终排在最后，升序和降序都一样，方便把有内容的行看完。
 * 比较结果相同则保持源行顺序。
 */
function compareForSort(
  left: unknown,
  right: unknown,
  direction: 'asc' | 'desc',
  formatCell: (value: unknown) => string,
): number {
  const leftEmpty = left == null;
  const rightEmpty = right == null;
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty) return 1;
  if (rightEmpty) return -1;
  const compared = compareCellText(left, right, formatCell);
  return direction === 'asc' ? compared : -compared;
}

export function applyResultGridView(input: {
  columns: string[];
  rows: Record<string, any>[];
  filters?: Record<string, ResultColumnFilter | undefined>;
  sort?: ResultSort | null;
  frozenColumns?: string[];
  /**
   * 这些源下标即使不符合筛选也留在视图里。
   * 新增行和未保存修改不能因为筛选从眼前消失，否则用户无法继续填写或保存。
   */
  pinnedSourceIndexes?: Set<number>;
  formatCell: (value: unknown) => string;
}): ResultGridView {
  const sourceColumns = input.columns || [];
  const sourceRows = input.rows || [];
  const frozenColumns = input.frozenColumns || [];
  const filters = input.filters || {};
  const activeFilters = Object.entries(filters).filter(
    ([column, filter]) => sourceColumns.includes(column) && isActiveColumnFilter(filter),
  );
  const sort = input.sort && sourceColumns.includes(input.sort.column) ? input.sort : null;
  // 没筛选、没排序、没冻结时，表格继续用原来的行数组。复制几十万行的引用没有展示上的差别，只会增加停顿。
  if (!activeFilters.length && !sort && !frozenColumns.length) {
    return {
      columns: sourceColumns,
      rows: sourceRows,
      sourceIndexes: IDENTITY_SOURCE_INDEXES,
    };
  }
  const columns = orderResultColumns(sourceColumns, frozenColumns);
  const pinned = input.pinnedSourceIndexes;
  const entries: { row: Record<string, any>; sourceIndex: number }[] = [];

  (input.rows || []).forEach((row, sourceIndex) => {
    if (!row) return;
    const matched =
      pinned?.has(sourceIndex) ||
      activeFilters.every(([column, filter]) =>
        cellMatchesFilter(row[column], filter, input.formatCell),
      );
    if (matched) entries.push({ row, sourceIndex });
  });

  if (sort) {
    entries.sort((left, right) => {
      const compared = compareForSort(
        left.row[sort.column],
        right.row[sort.column],
        sort.direction,
        input.formatCell,
      );
      return compared || left.sourceIndex - right.sourceIndex;
    });
  }

  return {
    columns,
    rows: entries.map((entry) => entry.row),
    sourceIndexes: entries.map((entry) => entry.sourceIndex),
  };
}
