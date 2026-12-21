<script lang="ts" setup>
/**
 * 查询结果虚拟表：只渲染可视区附近的行，格子是普通 div（不是 Vue 组件）。
 * ElTable 会对每个格子挂 TableCell 组件 + 滚动层，1000×40 列就会把页面打到 GB 级。
 *
 * @author yanch
 */
import type { ComponentPublicInstance } from 'vue';

import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';

import { plainTextFromResultSelection } from '../../utils/resultClipboard';
import type { ResultColumnFilter, ResultSort } from '../../utils/resultGridView';
import {
  recallResultScroll,
  rememberResultScroll,
} from '../../utils/resultScrollMemory';

defineOptions({ name: 'VirtualResultTable' });

const ROW_HEIGHT = 32;
const CHECK_WIDTH = 42;
/** 行号列宽（1-based，最多约 7 位数字） */
const ROW_NUM_WIDTH = 56;
const COL_MIN_WIDTH = 64;
const COL_DEFAULT_WIDTH = 120;
/**
 * 筛选框在列头里：下拉约 52px，输入框还要能看见刚输入的字。
 * 低于这个宽度时输入框会被列宽裁成 0，条件看起来像没填上。
 */
const COL_FILTER_MIN_WIDTH = 148;
/** 内容超过该字符数时列宽固定为 COL_OVERFLOW_WIDTH，并省略号截断 */
const COL_CONTENT_CHAR_LIMIT = 200;
const COL_OVERFLOW_WIDTH = 150;
/** 12px 字体下单字符近似宽度（中英混排取折中） */
const CHAR_PX = 7.2;
const CELL_PAD_PX = 20;
/** 估算列宽时最多扫描的行数（虚拟表全量量 DOM 不可行） */
const WIDTH_SAMPLE_ROWS = 200;
const OVERSCAN = 8;

const props = defineProps<{
  rows: Record<string, any>[];
  columns: string[];
  emptyText?: string;
  editMode?: boolean;
  editingCell?: { row: number; col: string } | null;
  editDraft?: string;
  dirtyIndexes?: Set<number>;
  /** 底部追加、尚未落库的新行，用来画绿色左边线 */
  newIndexes?: Set<number>;
  formatCell: (value: unknown) => string;
  isNullCell: (value: unknown) => boolean;
  /** Ctrl+F 命中的单元格，key = `${rowIndex}\0${col}` */
  findMatchKeys?: Set<string>;
  /** 当前定位到的命中单元格 */
  findActiveKey?: null | string;
  /** 当前单击选中的单元格（行高亮之外再描边） */
  activeCellKey?: null | string;
  /**
   * 与 rows 对齐的源行下标。
   * 筛选、排序之后，可视行的位置不再等于编辑用的行号，事件必须带回源下标。
   */
  sourceIndexes?: number[];
  /** 为 true 时表头提供排序。多结果里未聚焦的表保持紧凑表头。 */
  gridTools?: boolean;
  /**
   * 为 false 时只保留排序，不显示筛选框和冻结按钮。
   * 未传时和 gridTools 一致。偏好设置用来收起筛选和冻结。
   */
  showFilterTools?: boolean;
  /**
   * 用来估算列宽和判断「是不是一份新结果」的原始行。
   * 筛选、排序后的 rows 不能拿来重算列宽，否则列会按剩下的几行缩得很窄。
   */
  measureRows?: Record<string, any>[];
  sort?: ResultSort | null;
  filters?: Record<string, ResultColumnFilter | undefined>;
  frozenColumns?: string[];
  /**
   * 用来记住滚动位置的结果对象。切查询页、进出编辑时对象不变，
   * 重新执行得到新结果后换成新对象，滚动才回到左上角。
   */
  persistKey?: object | null;
  /** 多结果堆叠时区分第几条；单结果固定为 0。 */
  persistSlot?: number;
}>();

const emit = defineEmits<{
  'current-change': (row: Record<string, any> | undefined, index: number) => void;
  'selection-change': (rows: Record<string, any>[]) => void;
  /** 右键：带上列名（点在单元格上时）；点在行号/勾选列时 col 为空 */
  'row-contextmenu': (row: Record<string, any>, event: MouseEvent, col: string | null) => void;
  /** 激活单元格（单击）；col 为空表示只选中行 */
  'cell-activate': (rowIndex: number, col: string | null) => void;
  'cell-click': (rowIndex: number, col: string) => void;
  'update:editDraft': (value: string) => void;
  'cell-blur': (rowIndex: number, col: string) => void;
  'cell-keydown': (event: KeyboardEvent) => void;
  /** 正在编辑的行滚出可视区时，通知父级提交 */
  'edit-offscreen': () => void;
  /** 点击列名：父级按升序、降序、取消循环 */
  'sort-column': (column: string) => void;
  'set-filter': (column: string, filter: ResultColumnFilter) => void;
  'toggle-freeze': (column: string) => void;
}>();

const scrollRef = ref<HTMLDivElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const viewportHeight = ref(320);
const viewportWidth = ref(640);
const scrollTop = ref(0);
const currentIndex = ref(-1);
const selected = ref<Set<number>>(new Set());

const rowCount = computed(() => props.rows?.length || 0);
const colCount = computed(() => props.columns?.length || 0);

/**
 * 每列宽度。拖动只改这一份数字，虚拟表只重绘可视行，
 * 和结果总行数无关，所以不按 1000 行关掉调列宽。
 */
/**
 * 每列宽度：按内容智能估算（采样前 WIDTH_SAMPLE_ROWS 行）。
 * - 列内最长展示文本 ≤ 200 字：按内容撑开，完整显示（不出现 ...）
 * - 超过 200 字：固定 150px，CSS 省略号
 * - 内容很少：按内容自适应（不低于 COL_MIN_WIDTH）
 * 用户拖拽改宽后不再自动重算。
 */
/**
 * 列宽按列名保存。冻结会把列换到最左，如果仍按下标保存，
 * 用户拖过的宽度会套到另一列上。
 */
const widthByName = ref<Record<string, number>>({});
/** 用户手改列宽后不再自动按内容重算 */
const userResized = ref(false);
const resizingName = ref('');

function cellTextLen(value: unknown): number {
  try {
    return props.formatCell(value).length;
  } catch {
    if (value == null) return 0;
    return String(value).length;
  }
}

/** 打开筛选框时列不能窄于输入框，否则刚输入的条件会被裁掉。 */
const filterToolsVisible = computed(
  () => !!props.gridTools && props.showFilterTools !== false,
);

function columnMinWidth() {
  return filterToolsVisible.value ? COL_FILTER_MIN_WIDTH : COL_MIN_WIDTH;
}

function widthFromMaxChars(maxChars: number): number {
  const min = columnMinWidth();
  if (maxChars > COL_CONTENT_CHAR_LIMIT) return Math.max(min, COL_OVERFLOW_WIDTH);
  const px = Math.ceil(maxChars * CHAR_PX + CELL_PAD_PX);
  return Math.max(min, px);
}

/** 列宽按原始结果估算。没传 measureRows 时才退回当前可视行。 */
function rowsForMeasure() {
  return props.measureRows ?? props.rows ?? [];
}

function estimateColWidths(): Record<string, number> {
  const cols = props.columns || [];
  const widths: Record<string, number> = {};
  if (!cols.length) return widths;

  const rows = rowsForMeasure();
  const sample = Math.min(rows.length, WIDTH_SAMPLE_ROWS);
  const maxLens: Record<string, number> = {};
  for (const col of cols) maxLens[col] = String(col || '').length;

  for (let r = 0; r < sample; r++) {
    const row = rows[r];
    if (!row) continue;
    for (const col of cols) {
      const len = cellTextLen(row[col]);
      if (len > (maxLens[col] || 0)) maxLens[col] = len;
    }
  }

  for (const col of cols) widths[col] = widthFromMaxChars(maxLens[col] || 0);
  return widths;
}

function initColWidths() {
  if (colCount.value <= 0) {
    widthByName.value = {};
    return;
  }
  const estimated = estimateColWidths();
  if (!userResized.value) {
    widthByName.value = estimated;
    return;
  }
  // 只给新出现的列补宽度，已经拖过的列保持用户的宽度。
  const next = { ...widthByName.value };
  for (const col of props.columns || []) {
    if (next[col] == null) next[col] = estimated[col] || COL_DEFAULT_WIDTH;
  }
  widthByName.value = next;
}

function widthOf(name: string) {
  return widthByName.value[name] || COL_DEFAULT_WIDTH;
}

/** 可视下标对应的源行号。没有映射时，两者相同。 */
function sourceIndex(visual: number) {
  const mapped = props.sourceIndexes?.[visual];
  return mapped == null ? visual : mapped;
}

/**
 * 源行号到可视位置。滚动时每个像素都可能进来一次，不能对整表做 indexOf。
 * 映射数组换了才重建；空映射表示没筛选，直接用原行号。
 */
let visualLookupSource: number[] | null = null;
let visualLookup: Map<number, number> | null = null;

function visualIndexOf(index: number) {
  const list = props.sourceIndexes;
  if (!list?.length) return index;
  if (visualLookupSource !== list) {
    const lookup = new Map<number, number>();
    for (let i = 0; i < list.length; i++) lookup.set(list[i]!, i);
    visualLookup = lookup;
    visualLookupSource = list;
  }
  const found = visualLookup!.get(index);
  return found == null ? -1 : found;
}

/**
 * 冻结列的 left。勾选列和行号列已经占住最左侧，数据列从它们右边开始粘住。
 * 只累加排在前面的冻结列，避免把普通列的宽度算进去。
 */
function frozenLeft(index: number): number | null {
  const name = props.columns[index];
  if (!name || !props.frozenColumns?.includes(name)) return null;
  let left = CHECK_WIDTH + ROW_NUM_WIDTH;
  for (let i = 0; i < index; i++) {
    const prev = props.columns[i];
    if (prev && props.frozenColumns.includes(prev)) left += widthOf(prev);
  }
  return left;
}

function colStyle(index: number) {
  const name = props.columns[index] || '';
  const left = frozenLeft(index);
  return {
    width: `${widthOf(name)}px`,
    left: left == null ? undefined : `${left}px`,
  };
}

function filterOf(column: string): ResultColumnFilter {
  return props.filters?.[column] || { op: 'contains', text: '' };
}

function onFilterOp(column: string, op: string) {
  const current = filterOf(column);
  const nextOp: ResultColumnFilter['op'] =
    op === 'equals' || op === 'empty' || op === 'notEmpty' ? op : 'contains';
  emit('set-filter', column, { op: nextOp, text: current.text });
}

function onFilterText(column: string, text: string) {
  const current = filterOf(column);
  emit('set-filter', column, { op: current.op, text });
}

const tableWidth = computed(() => {
  const sum = (props.columns || []).reduce((total, name) => total + widthOf(name), 0);
  return (
    CHECK_WIDTH +
    ROW_NUM_WIDTH +
    (sum || colCount.value * COL_DEFAULT_WIDTH)
  );
});

function findKey(visual: number, col: string) {
  return `${sourceIndex(visual)}\0${col}`;
}

function isFindMatch(visual: number, col: string) {
  return !!props.findMatchKeys?.has(findKey(visual, col));
}

function isFindActive(visual: number, col: string) {
  return props.findActiveKey === findKey(visual, col);
}

const bodyHeight = computed(() => rowCount.value * ROW_HEIGHT);

const startIndex = computed(() => {
  const i = Math.floor(scrollTop.value / ROW_HEIGHT) - OVERSCAN;
  return Math.max(0, i);
});

const endIndex = computed(() => {
  const visible = Math.ceil(viewportHeight.value / ROW_HEIGHT) + OVERSCAN * 2;
  return Math.min(rowCount.value, startIndex.value + visible);
});

const padTop = computed(() => startIndex.value * ROW_HEIGHT);

const visibleRows = computed(() => {
  const list = props.rows || [];
  const start = startIndex.value;
  const end = endIndex.value;
  const out: { row: Record<string, any>; index: number }[] = [];
  for (let i = start; i < end; i++) {
    const row = list[i];
    if (row) out.push({ row, index: i });
  }
  return out;
});

const selectedCount = computed(() => selected.value.size);
const allSelected = computed(
  () => rowCount.value > 0 && selectedCount.value === rowCount.value,
);
const partialSelected = computed(
  () => selectedCount.value > 0 && selectedCount.value < rowCount.value,
);

function isSelected(index: number) {
  return selected.value.has(index);
}

function emitSelection() {
  const rows = props.rows || [];
  const picked: Record<string, any>[] = [];
  selected.value.forEach((i) => {
    const row = rows[i];
    if (row) picked.push(row);
  });
  emit('selection-change', picked);
}

function toggleAll() {
  if (allSelected.value) {
    selected.value = new Set();
  } else {
    selected.value = new Set(props.rows.map((_, i) => i));
  }
  emitSelection();
}

function toggleRow(index: number, checked: boolean) {
  const next = new Set(selected.value);
  if (checked) next.add(index);
  else next.delete(index);
  selected.value = next;
  emitSelection();
}

function onRowClick(visual: number) {
  currentIndex.value = visual;
  // 父级用源下标定位编辑副本，不能把筛选后的可视位置传出去。
  emit('current-change', props.rows[visual], sourceIndex(visual));
  emit('cell-activate', sourceIndex(visual), null);
}

function onRowContextMenu(visual: number, event: MouseEvent, col: string | null = null) {
  event.preventDefault();
  event.stopPropagation();
  currentIndex.value = visual;
  const row = props.rows[visual];
  if (!row) return;
  emit('current-change', row, sourceIndex(visual));
  emit('cell-activate', sourceIndex(visual), col);
  emit('row-contextmenu', row, event, col);
}

function onCellClick(visual: number, col: string) {
  currentIndex.value = visual;
  emit('current-change', props.rows[visual], sourceIndex(visual));
  emit('cell-activate', sourceIndex(visual), col);
  if (props.editMode) {
    emit('cell-click', sourceIndex(visual), col);
  }
}

function rowClass(visual: number) {
  const source = sourceIndex(visual);
  const cls: string[] = [];
  if (visual % 2 === 1) cls.push('is-stripe');
  if (visual === currentIndex.value) cls.push('is-current');
  if (props.editMode && props.newIndexes?.has(source)) cls.push('is-new-row');
  if (props.editMode && props.dirtyIndexes?.has(source)) cls.push('is-dirty-row');
  return cls.join(' ');
}

function isEditing(visual: number, col: string) {
  const source = sourceIndex(visual);
  return (
    !!props.editMode &&
    props.editingCell?.row === source &&
    props.editingCell?.col === col
  );
}

function isActiveCell(visual: number, col: string) {
  return props.activeCellKey === `${sourceIndex(visual)}\0${col}`;
}

/** 还原滚动时浏览器可能再抛一次 scroll，这时不能把记忆覆盖成中间值。 */
let restoringScroll = false;

function persistSlot() {
  return props.persistSlot ?? 0;
}

function readScroll() {
  const el = scrollRef.value;
  return {
    left: el?.scrollLeft ?? 0,
    top: el?.scrollTop ?? 0,
  };
}

/** 把当前位置写进这份结果的记忆，切走再回来时才能还原。 */
function rememberCurrentScroll() {
  const key = props.persistKey;
  if (!key || restoringScroll) return;
  rememberResultScroll(key, persistSlot(), readScroll());
}

function applyScroll(left: number, top: number) {
  const el = scrollRef.value;
  scrollTop.value = top;
  if (!el) return;
  el.scrollTop = top;
  el.scrollLeft = left;
  // 内容变矮或变窄时浏览器会夹紧，虚拟行窗口要跟真实位置走。
  scrollTop.value = el.scrollTop;
}

/** 有记忆就回到上次位置，否则回到左上角。 */
function restorePersistedScroll() {
  restoringScroll = true;
  const key = props.persistKey;
  if (!key) {
    resetResultScroll();
  } else {
    const saved = recallResultScroll(key, persistSlot());
    applyScroll(saved?.left ?? 0, saved?.top ?? 0);
  }
  void nextTick(() => {
    restoringScroll = false;
  });
}

function onScroll() {
  const el = scrollRef.value;
  if (!el) return;
  scrollTop.value = el.scrollTop;
  rememberCurrentScroll();
  const cell = props.editingCell;
  if (!cell) return;
  // editingCell.row 是源下标。筛选后要先换成可视位置，再和滚动窗口比较。
  const visual = visualIndexOf(cell.row);
  if (visual < startIndex.value || visual >= endIndex.value) {
    emit('edit-offscreen');
  }
}

function measure() {
  const el = scrollRef.value;
  if (!el) return;
  viewportHeight.value = el.clientHeight || 320;
  viewportWidth.value = el.clientWidth || 640;
}

function getSelectionRows() {
  const rows = props.rows || [];
  const picked: Record<string, any>[] = [];
  selected.value.forEach((i) => {
    const row = rows[i];
    if (row) picked.push(row);
  });
  return picked;
}

function clearSelection() {
  selected.value = new Set();
  currentIndex.value = -1;
  emit('selection-change', []);
}

/**
 * 滚动到指定行（尽量置于可视区中部），供 Ctrl+F 和新行定位。
 * resetX 为 true 时回到最左列，避免第一列编辑框被横向滚动挡住。
 */
function scrollToRow(index: number, resetX = false) {
  const el = scrollRef.value;
  if (!el || index < 0) return;
  const max = Math.max(0, rowCount.value - 1);
  // 调用方传入源行号。视图重排后，源行号可能已经不在原来的可视位置。
  const visual = visualIndexOf(index);
  if (visual < 0) return;
  const i = Math.min(max, visual);
  const target = Math.max(
    0,
    i * ROW_HEIGHT - Math.max(0, (viewportHeight.value - ROW_HEIGHT) / 2),
  );
  // 用真实滚动高度封顶，避免新行落在表头或底部外面
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  const top = Math.min(target, maxScroll);
  el.scrollTop = top;
  scrollTop.value = top;
  if (resetX) el.scrollLeft = 0;
  currentIndex.value = i;
  rememberCurrentScroll();
}

/** 接收 Vue 模板 ref 的完整联合类型，仅保留原生输入框实例。 */
function setInputRef(el: ComponentPublicInstance | Element | null) {
  inputRef.value = el instanceof HTMLInputElement ? el : null;
}

let resizeStartX = 0;
let resizeStartW = 0;
let resizeRaf = 0;

function onResizeStart(name: string, event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  resizingName.value = name;
  resizeStartX = event.clientX;
  resizeStartW = widthOf(name);
  document.body.classList.add('vrt-col-resizing');
  window.addEventListener('mousemove', onResizeMove);
  window.addEventListener('mouseup', onResizeEnd);
}

function onResizeMove(event: MouseEvent) {
  if (!resizingName.value) return;
  const name = resizingName.value;
  const next = Math.max(
    columnMinWidth(),
    resizeStartW + (event.clientX - resizeStartX),
  );
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    widthByName.value = { ...widthByName.value, [name]: next };
    userResized.value = true;
  });
}

function onResizeEnd() {
  resizingName.value = '';
  document.body.classList.remove('vrt-col-resizing');
  window.removeEventListener('mousemove', onResizeMove);
  window.removeEventListener('mouseup', onResizeEnd);
  if (resizeRaf) {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;
  }
}

let ro: ResizeObserver | null = null;

/**
 * 格子是块级 div。Chrome / Electron 复制这种选区时，会在纯文本末尾多写一个换行，
 * 贴进 SQL 编辑器就会多出一行。这里改写成格子里的原文。
 * 输入框内的复制不拦截，避免编辑单元格时把用户选中的片段换成整格。
 */
function onDocumentCopy(event: ClipboardEvent) {
  const root = scrollRef.value;
  const selection = window.getSelection();
  if (!root || !selection || !event.clipboardData) return;
  const plain = plainTextFromResultSelection(root, selection);
  if (plain == null) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', plain);
}

onMounted(() => {
  document.addEventListener('copy', onDocumentCopy);
  measure();
  initColWidths();
  if (scrollRef.value && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      measure();
      // 列宽按内容估算，视口变化不强制重均分（避免把长列又压成一样宽）
    });
    ro.observe(scrollRef.value);
  }
  // 切走再回来时表格会重新挂上，挂载后立刻回到这份结果上次的位置。
  restorePersistedScroll();
  void nextTick(restorePersistedScroll);
});

onBeforeUnmount(() => {
  rememberCurrentScroll();
  document.removeEventListener('copy', onDocumentCopy);
  onResizeEnd();
  ro?.disconnect();
  ro = null;
});

/** 新结果到来时把横向、纵向滚动都回到起点，避免沿用上一条 SQL 的滚动位置 */
function resetResultScroll() {
  scrollTop.value = 0;
  const el = scrollRef.value;
  if (!el) return;
  el.scrollTop = 0;
  el.scrollLeft = 0;
}

watch(
  () => {
    // 用原始行而不是筛选后的行。筛选把行数变少时不能把列宽重算窄。
    const rows = rowsForMeasure();
    const columns = [...(props.columns || [])].sort();
    return [
      // 用排序后的列名。冻结只改变顺序，不应把用户拖好的列宽重算掉。
      columns.join('\0'),
      rows.length,
      rows[0]
        ? columns.map((c) => String(rows[0]?.[c] ?? '')).join('\0')
        : '',
    ];
  },
  (curr, prev) => {
    if (prev) {
      const colsSame = curr[0] === prev[0];
      const grew = Number(curr[1]) > Number(prev[1]);
      // 编辑时往底部加行，不要把用户拖好的列宽重算掉
      if (
        props.editMode &&
        colsSame &&
        grew &&
        (userResized.value || Number(prev[1]) > 0)
      ) {
        return;
      }
    }
    userResized.value = false;
    initColWidths();
  },
);

watch(
  () => !!props.gridTools && props.showFilterTools !== false,
  (tools, prev) => {
    if (prev == null || tools === prev) return;
    if (userResized.value) {
      const min = columnMinWidth();
      const next = { ...widthByName.value };
      let changed = false;
      for (const col of props.columns || []) {
        if ((next[col] ?? 0) < min) {
          next[col] = min;
          changed = true;
        }
      }
      if (changed) widthByName.value = next;
      return;
    }
    // 打开或关掉筛选框时按新的最小宽度重算，已经手拖过的列上面已经保住了。
    initColWidths();
  },
);

/**
 * 换了一份结果（或切到另一条分步结果）时，先记下旧位置，再回到这份结果上次浏览处。
 * 同一份结果进出编辑、筛选、排序、冻结都不走这里。
 */
watch(
  () => [props.persistKey, persistSlot()] as const,
  (curr, prev) => {
    if (prev?.[0]) {
      rememberResultScroll(prev[0], prev[1], readScroll());
    }
    const key = curr[0];
    const slot = curr[1];
    const restore = () => {
      if (props.persistKey !== key || persistSlot() !== slot) return;
      restorePersistedScroll();
    };
    restore();
    void nextTick(restore);
  },
);

watch(
  () => [props.measureRows ?? props.rows, props.columns] as const,
  (curr, prev) => {
    // 有结果身份时，行数组换成编辑副本、筛选或冻结都不算新查询。
    if (props.persistKey) return;
    const prevRows = prev?.[0];
    const nextRows = curr[0];
    const sameCols = curr[1] === prev?.[1];
    // 编辑中只是在末尾追加行：留在原地，由外部 scrollToRow 滚到新行
    const appended =
      !!props.editMode &&
      sameCols &&
      !!prevRows &&
      !!nextRows &&
      nextRows.length > prevRows.length &&
      (prevRows.length === 0 || nextRows[0] === prevRows[0]);
    if (appended) return;
    resetResultScroll();
    void nextTick(resetResultScroll);
  },
);

/**
 * 进入/退出编辑会换成另一份行对象，勾选下标不变。
 * 立刻按新数组把勾选行交回父级，避免父级还拿着已经不在表格里的副本。
 */
watch(
  () => props.sourceIndexes,
  (curr, prev) => {
    // 只在映射数组换成另一份时清空。未筛选时一直是同一个空数组，添加行不会清掉勾选。
    if (prev != null && curr !== prev && ((curr?.length || 0) > 0 || (prev?.length || 0) > 0)) {
      selected.value = new Set();
      currentIndex.value = -1;
      emit('selection-change', []);
    }
  },
);

watch(
  () => props.rows,
  (rows) => {
    const count = rows?.length || 0;
    let dropped = false;
    const next = new Set<number>();
    selected.value.forEach((index) => {
      if (index >= 0 && index < count) next.add(index);
      else dropped = true;
    });
    if (dropped) selected.value = next;
    emitSelection();
  },
);

watch(
  () => props.editingCell,
  async (cell) => {
    if (!cell) return;
    await nextTick();
    inputRef.value?.focus();
    inputRef.value?.select();
  },
);

defineExpose({
  getSelectionRows,
  clearSelection,
  scrollToRow,
});
</script>

<template>
  <div
    ref="scrollRef"
    class="vrt-scroll"
    @scroll="onScroll"
  >
    <div
      v-if="!columns.length"
      class="vrt-empty"
    >
      {{ $tr(emptyText || '暂无结果') }}
    </div>
    <template v-else>
      <div class="vrt-header" :style="{ width: tableWidth + 'px' }">
        <div class="vrt-th vrt-check" :style="{ width: CHECK_WIDTH + 'px' }">
          <input
            type="checkbox"
            :checked="allSelected"
            :indeterminate="partialSelected"
            @change="toggleAll"
          />
        </div>
        <div
          class="vrt-th vrt-rownum"
          :style="{ width: ROW_NUM_WIDTH + 'px' }"
          :title="$tr('行号')"
        >
          #
        </div>
        <div
          v-for="(col, i) in columns"
          :key="col"
          class="vrt-th"
          :class="{
            'is-resizing': resizingName === col,
            'is-tools': filterToolsVisible,
            'is-frozen': frozenLeft(i) != null,
            'is-sorted': sort?.column === col,
          }"
          :style="colStyle(i)"
          :title="col"
        >
          <div class="vrt-th-top">
            <button
              v-if="gridTools"
              type="button"
              class="vrt-sort"
              :title="$tr('点击切换升序、降序或取消排序')"
              @click="emit('sort-column', col)"
            >
              <span class="vrt-col-name">{{ col }}</span>
              <span v-if="sort?.column === col" class="vrt-sort-mark">
                {{ sort.direction === 'asc' ? '↑' : '↓' }}
              </span>
            </button>
            <span v-else class="vrt-col-name">{{ col }}</span>
            <button
              v-if="filterToolsVisible"
              type="button"
              class="vrt-freeze"
              :class="{ 'is-on': frozenColumns?.includes(col) }"
              :title="frozenColumns?.includes(col) ? $tr('取消冻结') : $tr('冻结到左侧')"
              @click="emit('toggle-freeze', col)"
            >
              {{ $tr('冻') }}
            </button>
          </div>
          <div v-if="filterToolsVisible" class="vrt-th-filter" @mousedown.stop>
            <select
              class="vrt-filter-op"
              :value="filterOf(col).op"
              :aria-label="`${col} ${$tr('筛选方式')}`"
              @change="onFilterOp(col, ($event.target as HTMLSelectElement).value)"
            >
              <option value="contains">{{ $tr('包含') }}</option>
              <option value="equals">{{ $tr('等于') }}</option>
              <option value="empty">{{ $tr('为空') }}</option>
              <option value="notEmpty">{{ $tr('非空') }}</option>
            </select>
            <input
              v-if="filterOf(col).op === 'contains' || filterOf(col).op === 'equals'"
              class="vrt-filter-text"
              type="text"
              :value="filterOf(col).text"
              :placeholder="filterOf(col).op === 'equals' ? $tr('等于') : $tr('包含')"
              :aria-label="`${col} ${$tr('筛选')}`"
              @input="onFilterText(col, ($event.target as HTMLInputElement).value)"
            />
          </div>
          <span
            class="vrt-resizer"
            :title="$tr('拖动调整列宽')"
            @mousedown="onResizeStart(col, $event)"
          />
        </div>
      </div>
      <div
        class="vrt-space"
        :style="{ height: bodyHeight + 'px', width: tableWidth + 'px' }"
      >
        <div
          v-if="rowCount === 0"
          class="vrt-empty"
        >
          {{ $tr(emptyText || '查询成功，无数据') }}
        </div>
        <div
          v-else
          class="vrt-body"
          :style="{ top: padTop + 'px', width: tableWidth + 'px' }"
        >
          <div
            v-for="item in visibleRows"
            :key="item.index"
            class="vrt-tr"
            :class="rowClass(item.index)"
            :style="{ height: ROW_HEIGHT + 'px' }"
            @click="onRowClick(item.index)"
            @contextmenu="onRowContextMenu(item.index, $event, null)"
          >
            <div
              class="vrt-td vrt-check"
              :style="{ width: CHECK_WIDTH + 'px' }"
              @click.stop
              @contextmenu.stop="onRowContextMenu(item.index, $event, null)"
            >
              <input
                type="checkbox"
                :checked="isSelected(item.index)"
                @change="
                  toggleRow(
                    item.index,
                    ($event.target as HTMLInputElement).checked,
                  )
                "
              />
            </div>
            <div
              class="vrt-td vrt-rownum"
              :style="{ width: ROW_NUM_WIDTH + 'px' }"
            >
              {{ item.index + 1 }}
            </div>
            <div
              v-for="(col, i) in columns"
              :key="col"
              class="vrt-td"
              :class="{
                'is-null': isNullCell(item.row[col]),
                'is-editable': editMode,
                'is-editing': isEditing(item.index, col),
                'is-find-match': isFindMatch(item.index, col),
                'is-find-active': isFindActive(item.index, col),
                'is-active-cell': isActiveCell(item.index, col),
                'is-frozen': frozenLeft(i) != null,
              }"
              :style="colStyle(i)"
              :title="formatCell(item.row[col])"
              @click.stop="onCellClick(item.index, col)"
              @contextmenu.stop="onRowContextMenu(item.index, $event, col)"
            >
              <input
                v-if="isEditing(item.index, col)"
                :ref="setInputRef"
                class="vrt-editor"
                :value="editDraft"
                @click.stop
                @input="
                  emit(
                    'update:editDraft',
                    ($event.target as HTMLInputElement).value,
                  )
                "
                @blur="emit('cell-blur', sourceIndex(item.index), col)"
                @keydown="emit('cell-keydown', $event)"
              />
              <!-- 行内 span：选区落在文本上，而不是块级 div 的末尾，避免复制多一个换行 -->
              <span v-else class="vrt-cell-text">{{ formatCell(item.row[col]) }}</span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.vrt-scroll {
  box-sizing: border-box;
  height: 100%;
  min-height: 0;
  overflow: auto;
  background: var(--el-bg-color);
  scrollbar-width: auto;
  scrollbar-color: var(--el-text-color-regular) var(--el-fill-color-dark);
}
.vrt-scroll::-webkit-scrollbar {
  width: 12px;
  height: 14px;
}
.vrt-scroll::-webkit-scrollbar-track {
  background: var(--el-fill-color-dark);
}
.vrt-scroll::-webkit-scrollbar-thumb {
  background: var(--el-text-color-regular);
  border-radius: 8px;
  border: 2px solid var(--el-fill-color-dark);
}
.vrt-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--el-color-primary);
}
.vrt-header {
  position: sticky;
  top: 0;
  z-index: 4;
  display: flex;
  flex-shrink: 0;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color);
}
.vrt-th,
.vrt-td {
  box-sizing: border-box;
  flex: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-right: 1px solid var(--el-border-color-lighter);
  font-size: 12px;
  line-height: 30px;
  padding: 0 8px;
}
.vrt-th {
  position: relative;
  font-weight: 600;
  color: var(--el-text-color-primary);
  height: 32px;
  line-height: 32px;
}
.vrt-th.is-tools {
  height: auto;
  line-height: 18px;
  padding: 2px 8px 4px;
}
.vrt-th-top {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.vrt-col-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vrt-sort {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.vrt-sort-mark {
  flex: none;
  color: var(--el-color-primary);
}
.vrt-freeze {
  flex: none;
  height: 18px;
  padding: 0 4px;
  border: 1px solid var(--el-border-color);
  border-radius: 3px;
  background: var(--el-bg-color);
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
.vrt-freeze.is-on {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}
.vrt-th-filter {
  display: flex;
  gap: 4px;
  margin-top: 2px;
}
.vrt-filter-op,
.vrt-filter-text {
  box-sizing: border-box;
  height: 20px;
  border: 1px solid var(--el-border-color);
  border-radius: 3px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font-size: 11px;
  font-weight: 400;
}
.vrt-filter-op {
  width: 52px;
  flex: none;
}
.vrt-filter-text {
  width: 0;
  flex: 1;
  /* 至少露出几个字。列宽本身也不低于筛选框所需宽度。 */
  min-width: 48px;
  padding: 0 4px;
}
.vrt-th.is-resizing {
  background: var(--el-color-primary-light-9);
}
.vrt-resizer {
  position: absolute;
  top: 0;
  right: -4px;
  z-index: 3;
  width: 8px;
  height: 100%;
  cursor: col-resize;
}
.vrt-resizer:hover,
.vrt-th.is-resizing .vrt-resizer {
  background: var(--el-color-primary);
}
.vrt-check {
  position: sticky;
  left: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: inherit;
  border-right: 1px solid var(--el-border-color);
}
.vrt-rownum {
  position: sticky;
  left: 42px;
  z-index: 2;
  flex: none;
  padding: 0 4px;
  text-align: right;
  color: var(--el-text-color-secondary);
  background: inherit;
  border-right: 1px solid var(--el-border-color);
  user-select: none;
}
.vrt-header .vrt-check,
.vrt-header .vrt-rownum {
  z-index: 5;
  background: var(--el-fill-color-light);
}
.vrt-th.is-frozen,
.vrt-td.is-frozen {
  position: sticky;
  z-index: 3;
}
.vrt-header .vrt-th.is-frozen {
  z-index: 4;
  background: var(--el-fill-color-light);
}
.vrt-tr .vrt-td.is-frozen {
  z-index: 2;
  background: inherit;
}
.vrt-header .vrt-rownum {
  text-align: center;
  color: var(--el-text-color-regular);
}
.vrt-td.is-find-match {
  background: color-mix(in srgb, #ffe566 70%, transparent);
}
.vrt-td.is-find-active {
  background: color-mix(in srgb, #ff9632 75%, transparent);
  outline: 1px solid var(--el-color-warning);
  outline-offset: -1px;
}
.vrt-td.is-active-cell {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
  z-index: 1;
}
.vrt-space {
  position: relative;
}
.vrt-body {
  position: absolute;
  left: 0;
}
.vrt-tr {
  display: flex;
  background: var(--el-bg-color);
  border-bottom: 1px solid var(--el-border-color-lighter);
  cursor: default;
}
.vrt-tr.is-stripe {
  background: var(--el-fill-color-lighter);
}
.vrt-tr.is-current {
  background: var(--el-color-primary-light-9);
}
.vrt-tr.is-dirty-row {
  background: color-mix(in srgb, var(--el-color-warning) 28%, transparent);
}
.vrt-tr.is-new-row .vrt-rownum {
  box-shadow: inset 3px 0 0 var(--el-color-success);
}
.vrt-tr.is-new-row:not(.is-dirty-row) {
  background: color-mix(in srgb, var(--el-color-success) 18%, var(--el-bg-color));
}
.vrt-tr .vrt-check,
.vrt-tr .vrt-rownum {
  background: inherit;
}
.vrt-cell-text {
  /* 继承格子的省略号；本身保持行内，复制时才不会带上块末尾换行 */
  user-select: text;
}
.vrt-td.is-null {
  font-style: italic;
  color: var(--el-text-color-secondary);
}
.vrt-td.is-editable {
  cursor: text;
}
.vrt-td.is-editing {
  position: relative;
  z-index: 3;
  overflow: visible;
  padding: 0;
}
.vrt-editor {
  position: absolute;
  inset: -1px;
  box-sizing: border-box;
  width: auto;
  height: auto;
  margin: 0;
  padding: 0 8px;
  font: inherit;
  line-height: inherit;
  color: var(--el-text-color-primary);
  background: var(--el-bg-color);
  border: 1px solid var(--el-color-primary);
  border-radius: 0;
  outline: none;
}
.vrt-empty {
  padding: 16px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>

<style>
/* 拖列宽时全局改光标，避免滑出表头后变成文本选择 */
body.vrt-col-resizing {
  cursor: col-resize !important;
  user-select: none !important;
}
body.vrt-col-resizing * {
  cursor: col-resize !important;
  user-select: none !important;
}
</style>
