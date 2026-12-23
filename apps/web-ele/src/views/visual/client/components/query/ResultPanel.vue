<script lang="ts" setup>
/**
 * 查询结果面板
 * - 工具栏：表格编辑、添加行、导出 Excel/SQL、复制全部/选定行（TSV 可粘贴 Excel）
 * - 选中行/单元格右键：修改 / 复制单元格 / 格式化显示 / 拷贝 INSERT·UPDATE / 复制行 / 删除
 * - 格式化抽屉可把当前单元格压成一行后写回；定位规则与右键修改相同
 * - 添加行：进入编辑，在最底部追加空行；填过的字段保存时 INSERT，留空字段不写入
 * - 添加行后，光标不在输入框时按 Ctrl+V：把 Excel 复制的多行多列按字段顺序填入新增行，不覆盖已有数据行；点保存后走 INSERT
 * - 复制行：把当前行字段复制成底部新行，改完后同样按 INSERT 保存
 * - 单击单元格：选中行 + 单元格边框高亮；Ctrl+C 复制当前单元格
 * - 表格编辑：同一张结果表点单元格改，脏行底色，保存时按原值 WHERE 逐行 UPDATE（主键可改）
 * - 单表没有可用主键：按本次查询里可回写的全部字段旧值定位；保存前先数每一行匹配条数，多条则整批不改
 * - 联表：改哪张表就必须带上该表主键，只按主键 UPDATE，不按全列定位
 * - 结果表用虚拟滚动（非 ElTable）：避免 1000 行 × N 列挂上万个单元格组件把页面打到 GB 级
 * - 列头可筛选、排序、冻结。视图只改展示，编辑和查找仍用源行下标
 * - 偏好里可隐藏筛选和冻结。列宽按原始结果估算，筛选不会把列挤窄
 *
 * @author yanch
 */
import { getResultDraft, putResultDraft, setResultSaving, syncBatchResult } from '../../composables/resultDraftStore';
import type { QueryResultState } from '../../composables/useQueryTabs';
import type { ExplainPlanState } from '../../utils/explainPlan';
import type { TableRef } from '../../utils/resultRowSql';
import type { ResultTableMeta } from '../../utils/resultJoinUpdate';
import type { ResultEditParameter } from '../../utils/resultComparison';
import type { DirtyRowEdit } from '../../utils/resultSheetValue';

import {
  computed,
  markRaw,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from 'vue';

import { ElMessage, ElMessageBox } from 'element-plus';

import {
  buildResultTsv,
  mapGridToColumnRecords,
  parseExcelClipboard,
  shouldInterceptNewRowPaste,
} from '../../utils/resultClipboard';
import {
  planDeleteTargets,
  sameDeletePlan,
} from '../../utils/resultDeleteTargets';
import {
  buildDeleteSql,
  buildInsertSql,
  buildUpdateSql,
  parseQueryTables,
  resultProjectionHints,
  physicalColumnEquals,
} from '../../utils/resultRowSql';
import {
  buildMongoDeleteCommand,
  buildMongoInsertCommand,
  buildMongoUpdateCommand,
  isMongoDbType,
  isMongoEditableQuery,
} from '../../utils/mongoCommand';
import {
  buildJoinCopyUpdateSqls,
  compileJoinUpdatePlan,
} from '../../utils/resultJoinUpdate';
import {
  coerceSheetValue,
  collectDirtyFromRows,
  sameDbValue,
  toSheetText,
} from '../../utils/resultSheetValue';
import { useClientPreferences } from '../../composables/useClientPreferences';
import { isClientPolicyError } from '../../utils/sqlWriteGuard';
import {
  applyResultGridView,
  cycleResultSort,
  isActiveColumnFilter,
  type ResultColumnFilter,
  type ResultSort,
} from '../../utils/resultGridView';
import VirtualResultTable from './VirtualResultTable.vue';
import CellContentDrawer from './CellContentDrawer.vue';
import ExplainPlanPanel from './ExplainPlanPanel.vue';

defineOptions({ name: 'ResultPanel' });

const props = defineProps<{
  visible: boolean;
  activeTab: 'messages' | 'plan' | 'result';
  result: QueryResultState | null;
  /** 执行计划页签状态；为空时不显示「执行计划」页签 */
  plan?: ExplainPlanState | null;
  /** 当前库是否支持 EXPLAIN ANALYZE */
  canAnalyze?: boolean;
  /** 当前连接是否生产环境 */
  prod?: boolean;
  /** AI 助手可用（显示「让 AI 优化」） */
  aiEnabled?: boolean;
  executing?: boolean;
  exporting?: boolean;
  /** 解析出的目标表；为空时改删仅提示，拷贝仍尽量生成 */
  tableRef?: TableRef | null;
  /** 联表时每张 FROM/JOIN 表的列与主键 */
  tableMetas?: ResultTableMeta[];
  dbType?: string;
  /** 表主键列（已从元数据解析；空数组表示确认无主键） */
  primaryKeys?: string[];
  /** 主键元数据是否已拉取完 */
  primaryKeysReady?: boolean;
  /** 进入编辑前再拉一次主键，避免空缓存误报无主键 */
  ensurePrimaryKeys?: () => Promise<string[]>;
  /**
   * 静默执行单条 DML（不刷新结果）。
   * 表格编辑按行保存，中途失败时要保住未提交的脏行。
   */
  executeRowDml?: (sql: string) => Promise<unknown>;
  /** 同一行涉及多表时，在后端同一事务中提交。 */
  executeRowDmlBatch?: (sqls: string[], parameters?: ResultEditParameter[][]) => Promise<unknown>;
}>();

const emit = defineEmits<{
  'update:visible': (arg0: boolean) => void;
  'update:activeTab': (arg0: 'messages' | 'plan' | 'result') => void;
  /** 执行计划页签里「重新分析」 */
  'explain-rerun': (arg0: { analyze: boolean }) => void;
  /** 执行计划页签里「让 AI 优化」 */
  'ask-ai-optimize': () => void;
  /** 执行 DML 后由父级刷新结果 */
  'run-dml': (sql: string) => void;
  /** 批量保存成功后，按原 SELECT 重查 */
  'refresh-result': () => void;
  /** 请求后台重查并导出 xlsx */
  'export-excel': () => void;
  /** 请求后台重查并按方言导出 INSERT .sql */
  'export-sql': () => void;
  /** Messages 报错：把 SQL + 错误交给 AI 修复 */
  askAiFix: (arg0: { sql: string; error: string }) => void;
  /** 多条结果里点某一条，父级把它设为导出 / 编辑目标 */
  'focus-result-set': (index: number) => void;
  /** 当前结果能识别成单表时，打开表设计器做加列、改类型、索引和备注 */
  'alter-table': () => void;
}>();

const canExport = computed(
  () => !!(props.result?.sourceSql && String(props.result.sourceSql).trim()),
);

const canCopyRows = computed(
  () => !!(props.result?.columns?.length && props.result?.rows?.length),
);

const selectedRow = ref<Record<string, any> | null>(null);
const selectedIndex = ref(-1);
/** 当前高亮单元格列名（与 selectedIndex 组成单元格焦点） */
const selectedCol = ref<string | null>(null);
/** 多选行（用于「复制选定行」） */
const selectedRows = ref<Record<string, any>[]>([]);
const tableElRef = ref<{
  getSelectionRows?: () => Record<string, any>[];
  clearSelection?: () => void;
  scrollToRow?: (index: number, resetX?: boolean) => void;
} | null>(null);
/** 结果面板根节点：用于判断 Ctrl+F 是否落在结果区 */
const panelRef = ref<HTMLElement | null>(null);
const findInputRef = ref<HTMLInputElement | null>(null);
/** 右键菜单 DOM，点击菜单内部不关闭 */
const ctxMenuRef = ref<HTMLElement | null>(null);
/** 最近一次点击落在结果面板内（避免抢走 SQL 编辑器的 Ctrl+F） */
const resultFocused = ref(false);

const findVisible = ref(false);
const findQuery = ref('');
const findMatchIndex = ref(0);
type FindHit = { col: string; row: number };
const findHits = shallowRef<FindHit[]>([]);

const ctxMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
});

/** 单元格格式化 / JSON 编辑抽屉。originalRow 是打开时的旧值，更新 WHERE 用它。 */
const formatDrawer = reactive({
  visible: false,
  col: '',
  rawText: '',
  originalRow: null as Record<string, any> | null,
  rowIndex: -1,
  result: null as QueryResultState | null,
});
const formatSaving = ref(false);

const editVisible = ref(false);
const editForm = ref<Record<string, any>>({});
const editOriginal = ref<Record<string, any> | null>(null);
/** 保留非法 JSON 文本，并在提交前明确阻止保存。@author yanch */
const editInvalidFields = ref(new Set<string>());
/** 弹窗发起行下标独立于后续表格选中行，异步回调不得覆盖另一行。 */
const editRowIndex = ref(-1);

/** 是否处于单元格编辑 */
const editMode = ref(false);
const sheetSaving = ref(false);
const dirtyCount = ref(0);
const dirtyIndexSet = shallowRef(new Set<number>());
/**
 * 本次编辑在结果底部追加的行。
 * 这些行不在原查询结果里，保存时走 INSERT；下标只往末尾加，不插到中间。
 */
const newRowIndexes = shallowRef(new Set<number>());
/** 编辑副本（浅拷贝，不包深层响应式） */
const editRows = shallowRef<Record<string, any>[]>([]);
/** 进入编辑时的原值快照，WHERE / 对比用 */
let originalRows: Record<string, unknown>[] = [];
const editingCell = ref<{ row: number; col: string } | null>(null);
const editDraft = ref('');
/** 保存成功后父级会换新 result，此时不要提示「修改已丢弃」 */
const expectResultRefresh = ref(false);

const columns = computed(() => props.result?.columns || []);
/** 行数据不做深层响应式；表格仅展示 */
const tableRows = computed(() => props.result?.rows || []);
const displayRows = computed(() =>
  editMode.value ? editRows.value : tableRows.value,
);
/**
 * 筛选、排序、冻结只影响当前这份结果。换一次查询就清空，
 * 避免上一张表的列名把新结果滤成空表。
 */
const gridFilters = ref<Record<string, ResultColumnFilter>>({});
const gridSort = ref<ResultSort | null>(null);
const frozenColumns = ref<string[]>([]);
const gridView = computed(() => {
  const filtering = Object.values(gridFilters.value).some((filter) => isActiveColumnFilter(filter));
  let pinned: Set<number> | undefined;
  // 只有真的在筛行时才钉住未保存行。平时不要读取脏行集合，否则每改一个单元格都会重算整表。
  if (filtering && editMode.value) {
    pinned = new Set<number>();
    newRowIndexes.value.forEach((index) => pinned!.add(index));
    dirtyIndexSet.value.forEach((index) => pinned!.add(index));
  }
  return applyResultGridView({
    columns: columns.value,
    rows: displayRows.value,
    filters: gridFilters.value,
    sort: gridSort.value,
    frozenColumns: frozenColumns.value,
    pinnedSourceIndexes: pinned,
    formatCell: displayCell,
  });
});
const hasColumnFilter = computed(() =>
  Object.values(gridFilters.value).some((filter) => isActiveColumnFilter(filter)),
);
const { preferences } = useClientPreferences();
/** 偏好关掉后不渲染筛选框和冻结按钮。排序仍可点列名。 */
const showResultFilterTools = computed(() => !preferences.hideResultFilterAndFreeze);
/** 联表没有唯一的一张表可以改，单表结果才提供「改变表」。 */
const canAlterTable = computed(
  () => !isJoinQuery.value && !!props.tableRef?.table && !editMode.value,
);
const dbType = computed(() => props.dbType || 'MY_SQL');
const isMongo = computed(() => isMongoDbType(dbType.value));

/** 每个结果只编译一次显示列到物理列/类型的映射，批量保存所有行复用。 */
const columnBindings = computed(() => {
  const hints = new Map(resultProjectionHints(props.result?.sourceSql || '', columns.value, props.result?.columnMetadata).map((hint) => [hint.resultName, hint]));
  const metadata = new Map((props.result?.columnMetadata || []).map((column) => [column.label, column]));
  return new Map(columns.value.map((name) => {
    const hint = hints.get(name); const column = metadata.get(name);
    return [name, { physical: column?.name || hint?.column || name, writable: hint?.writable !== false, metadata: column }];
  }));
});

function physicalColumn(resultName: string): string {
  const binding = columnBindings.value.get(resultName);
  if (!binding?.writable) throw new Error(`表达式列 ${resultName} 不支持回写`);
  return binding.physical;
}

function typedSqlValue(name: string, value: unknown) {
  const metadata = columnBindings.value.get(name)?.metadata;
  if (!metadata || value == null) return value;
  return { __lemonTypedValue: { value, jdbcType: metadata.jdbcType, typeName: metadata.typeName } };
}

function mapPhysicalRow(row: Record<string, any>, selectedColumns = columns.value) {
  const mapped: Record<string, any> = {};
  for (const name of selectedColumns) {
    const binding = columnBindings.value.get(name);
    if (!binding?.writable) continue;
    const value = typedSqlValue(name, row[name]);
    if (Object.prototype.hasOwnProperty.call(mapped, binding.physical) && JSON.stringify(mapped[binding.physical]) !== JSON.stringify(value)) {
      throw new Error(`字段 ${binding.physical} 的多个显示别名值不一致，请只保留一个别名`);
    }
    mapped[binding.physical] = value;
  }
  return mapped;
}

function mapTypedResultRow(row: Record<string, any>) {
  return Object.fromEntries(columns.value.map((name) => [name, typedSqlValue(name, row[name])]));
}

const pkInResult = computed(() =>
  (props.primaryKeys || [])
    .map((k) => columns.value.find((col) => { try { return physicalColumnEquals(physicalColumn(col), k, (props.tableMetas || []).flatMap((table) => table.columns)); } catch { return false; } }))
    .filter((k): k is string => !!k),
);
const tableHasPk = computed(() => (props.primaryKeys || []).length > 0);
/**
 * 结果里带齐主键，才按主键定位。
 * 表没有主键，或主键列没出现在本次 SELECT 里，都改按查出来的可回写字段定位。
 */
const pkLocated = computed(
  () => tableHasPk.value && pkInResult.value.length === (props.primaryKeys || []).length,
);
/**
 * 有完整主键时 WHERE 至少带上主键，生成 SQL 时再并入全部可写列的原值。
 * 否则定位条件就是本次查询里可回写的全部字段旧值。
 */
const whereCols = computed(() =>
  pkLocated.value
    ? pkInResult.value
    : columns.value.filter((name) => columnBindings.value.get(name)?.writable),
);

const isJoinQuery = computed(() => {
  if (isMongo.value) {
    return !isMongoEditableQuery(props.result?.sourceSql || '');
  }
  if ((props.tableMetas?.length || 0) > 1) return true;
  const sql = props.result?.sourceSql || '';
  return parseQueryTables(sql, props.dbType).length > 1;
});

/**
 * 表格编辑操作说明。
 * 原先铺在结果表下方，现改到「表格编辑」旁的 i 图标上悬停展示，避免占掉表格高度。
 * 联表和单表的保存规则不同，提示文案也分开。
 */
const sheetEditHint = computed(() =>
  isJoinQuery.value
    ? '联表只能按各表主键 UPDATE。改某表字段时，SELECT 必须带上该表主键；两表都有 id 时请写成 别名.id 或 id AS user_id。'
    : '单击单元格编辑，改过的行会整行标黄。主键也可以改，保存时按修改前的原值定位。NULL 显示为 NULL，空着保存仍是 NULL。底部新增行左侧有绿线，只保存填写过的字段。添加行后，光标不在输入框时按 Ctrl+V，可将 Excel 复制的多行数据按列顺序填入新增行，不会覆盖已有数据行；检查后点保存才会写入数据库。右键可删除：未保存的新行只从表格去掉，已有行立即删除，其它未保存修改会保留。',
);

const tableHintText = computed(() => {
  const metas = props.tableMetas || [];
  if (metas.length > 1) {
    const names = metas.map((m) => {
      const n = m.ref.schema ? `${m.ref.schema}.${m.ref.table}` : m.ref.table;
      return m.alias && m.alias !== m.ref.table ? `${n} ${m.alias}` : n;
    });
    return `联表：${names.join(', ')}（按各表主键更新）`;
  }
  const t = props.tableRef;
  if (!t?.table) return '';
  return `表：${t.schema ? `${t.schema}.` : ''}${t.table}`;
});

const canMutate = computed(
  () =>
    (!!props.tableRef?.table || (props.tableMetas?.length || 0) > 0) &&
    !!selectedRow.value,
);
const canDeleteRow = computed(() => canMutate.value && !isJoinQuery.value && !sheetSaving.value && !props.executing);
/** 有勾选时菜单写明将删的行数，避免用户以为只删右键那一行 */
const deleteMenuLabel = computed(() => {
  const count = selectedRows.value.length;
  return count > 0 ? `删除已勾选的 ${count} 行` : '删除';
});
const canCopyInsert = computed(() => canMutate.value && !isJoinQuery.value);

/**
 * 单表且能识别目标表时才允许新增。
 * 联表一行可能跨多张表，没有唯一的 INSERT 目标。
 */
const canAddRow = computed(
  () =>
    !isJoinQuery.value &&
    !!props.tableRef?.table &&
    columns.value.length > 0 &&
    !props.executing &&
    !sheetSaving.value,
);
/** 右键「复制行」：当前有行，且这张结果允许新增 */
const canDuplicateRow = computed(
  () => canAddRow.value && !!selectedRow.value,
);
const addRowTitle = computed(() => {
  if (isJoinQuery.value) return '联表结果不能新增行，请对单表查询';
  if (!props.tableRef?.table) return '无法识别结果对应的表，不能新增行';
  if (!columns.value.length) return '当前没有结果列，不能新增行';
  return '在表格底部添加一行，填写或按 Ctrl+V 粘贴 Excel 数据后保存';
});
/**
 * 保存按钮要在失焦前提前可点。
 * 新增行还没改过时 dirtyCount 仍是 0，若这时按钮是禁用的，点保存会先失焦写回、点击却落空。
 */
const pendingSaveCount = computed(() => {
  const seen = new Set<number>();
  let count = 0;
  dirtyIndexSet.value.forEach((i) => {
    seen.add(i);
    count += 1;
  });
  newRowIndexes.value.forEach((i) => {
    if (!seen.has(i)) count += 1;
  });
  return count;
});

/** 进入表格编辑不依赖当前选中行；单表或联表均可（联表按各表主键保存） */
const canEnterSheet = computed(
  () =>
    (!!props.tableRef?.table || (props.tableMetas?.length || 0) > 0) &&
    columns.value.length > 0 &&
    tableRows.value.length > 0 &&
    !props.executing &&
    !sheetSaving.value,
);

/**
 * 修改/删除前确认能定位到原行。
 * 结果里带齐主键时按主键定位；主键缺失时按本次查询的可回写字段旧值定位，不再拦住编辑。
 * 真正有没有主键、一行会不会匹配到多条，由保存时的数据库核对决定，匹配多条则整批不改。
 * 联表仍不走全列 WHERE，改哪张表就要求该表主键出现在结果中（保存时再校验）。
 * 进入编辑前会再拉一次主键，避免空缓存把有主键的表当成无主键。
 */
async function confirmRowMutation(action: '修改' | '删除'): Promise<boolean> {
  const origin = props.result;
  if (origin?.readOnlyReason) { ElMessage.warning(origin.readOnlyReason); return false; }
  if (props.ensurePrimaryKeys) {
    await props.ensurePrimaryKeys();
    await nextTick();
  }
  if (props.result !== origin || sheetSaving.value || props.executing) {
    ElMessage.warning('结果已切换或正在执行，已取消本次操作'); return false;
  }
  if (props.primaryKeysReady === false) {
    ElMessage.warning('正在读取表主键，请稍后再试');
    return false;
  }
  if (isJoinQuery.value) {
    if (action === '删除') {
      ElMessage.warning('联表结果不支持删除，请对单表查询后再删');
      return false;
    }
    return true;
  }
  if (!pkLocated.value && !isMongo.value && !whereCols.value.length) {
    ElMessage.warning('当前结果没有可回写的字段，无法按查询列定位原行');
    return false;
  }
  return true;
}

/** 分步执行的全部结果；只有一条时不走堆叠布局 */
const resultSets = computed(() =>
  (props.result?.sets?.length || 0) > 1 ? props.result!.sets! : [],
);
const focusedSet = ref(0);

/** 把一条语句收成单行，放在结果块标题上 */
function previewSql(sql: string): string {
  return String(sql || '').replace(/\s+/g, ' ').trim();
}

function focusResultSet(index: number) {
  if (index === focusedSet.value) return;
  if (
    editMode.value &&
    (dirtyCount.value > 0 || newRowIndexes.value.size > 0)
  ) {
    ElMessage.warning('请先保存或退出当前结果集的表格编辑');
    return;
  }
  // 切到另一条结果时退出编辑，避免把上一条的改动套到新表上
  editMode.value = false;
  editingCell.value = null;
  dirtyCount.value = 0;
  newRowIndexes.value = new Set();
  selectedRow.value = null;
  selectedIndex.value = -1;
  selectedCol.value = null;
  selectedRows.value = [];
  focusedSet.value = index;
  emit('focus-result-set', index);
}

function bindFocusedTable(el: unknown) {
  tableElRef.value = (el || null) as typeof tableElRef.value;
}

/** Messages 区文案：多条时逐条列出，单条时附带耗时 */
const messagesText = computed(() => {
  const r = props.result;
  if (!r) return 'Ready';
  if (resultSets.value.length > 1) {
    const lines = resultSets.value.map((set, index) => {
      const head = `[${set.index || index + 1}] ${set.success ? 'OK' : 'FAIL'}`;
      const time = set.elapsedMs != null ? `  ${set.elapsedMs} ms` : '';
      const detail = set.error || set.message || (set.columns.length ? `返回 ${set.rowCount ?? 0} 行` : '');
      return `${head}${time}\n${previewSql(set.sql)}\n${detail}`;
    });
    if (r.message) lines.unshift(String(r.message));
    if (r.clientElapsedMs != null && !Number.isNaN(r.clientElapsedMs)) {
      lines.push(`响应到前台耗时: ${r.clientElapsedMs} ms`);
    }
    return lines.join('\n\n');
  }
  const lines: string[] = [];
  const base =
    r.error ||
    r.message ||
    `查询完成，返回 ${r.rowCount ?? 0} 行`;
  lines.push(String(base));
  if (r.elapsedMs != null && !Number.isNaN(r.elapsedMs)) {
    lines.push(`服务端查询耗时: ${r.elapsedMs} ms`);
  }
  if (r.clientElapsedMs != null && !Number.isNaN(r.clientElapsedMs)) {
    lines.push(`响应到前台耗时: ${r.clientElapsedMs} ms`);
  }
  return lines.join('\n');
});

const failedResultSet = computed(
  () => resultSets.value.find((set) => !set.success && set.error) || null,
);

const policyError = computed(() =>
  isClientPolicyError(failedResultSet.value?.error || props.result?.error || ''),
);

/** 多条时标签显示语句数；单条查询仍显示行数 */
const resultTabLabel = computed(() => {
  if (resultSets.value.length > 1) return `结果 (${resultSets.value.length})`;
  const r = props.result;
  if (!r?.columns?.length) return 'Result';
  const extra = editMode.value ? newRowIndexes.value.size : 0;
  const n = (r.rowCount ?? r.rows?.length ?? 0) + extra;
  return `Result (${n})`;
});

/** 状态栏行数：服务端行数，再加上本次编辑底部尚未落库的新行 */
const statusRowCount = computed(() => {
  const r = props.result;
  const extra = editMode.value ? newRowIndexes.value.size : 0;
  if (!r?.columns?.length) return extra;
  return (r.rowCount ?? r.rows?.length ?? 0) + extra;
});

/** 修改弹窗 label 按最长列名自适应，避免截断 */
const editLabelWidth = computed(() => {
  let max = 0;
  for (const c of columns.value) {
    max = Math.max(max, String(c || '').length);
  }
  return `${Math.min(320, Math.max(140, max * 13 + 20))}px`;
});

const findMatchKeys = computed(() => {
  const set = new Set<string>();
  for (const h of findHits.value) {
    set.add(`${h.row}\0${h.col}`);
  }
  return set;
});

const findActiveKey = computed(() => {
  const hit = findHits.value[findMatchIndex.value];
  return hit ? `${hit.row}\0${hit.col}` : null;
});

/** 传给虚拟表的当前单元格高亮 key */
const activeCellKey = computed(() => {
  if (selectedIndex.value < 0 || !selectedCol.value) return null;
  return `${selectedIndex.value}\0${selectedCol.value}`;
});

const canCopyCell = computed(
  () =>
    selectedIndex.value >= 0 &&
    !!selectedCol.value &&
    !!selectedRow.value,
);

const findStatusText = computed(() => {
  const n = findHits.value.length;
  if (!findQuery.value.trim()) return '';
  if (!n) return '无结果';
  return `${findMatchIndex.value + 1}/${n}`;
});

function closeCtxMenu() {
  ctxMenu.visible = false;
}

function onCellActivate(_rowIndex: number, col: string | null) {
  selectedCol.value = col;
  resultFocused.value = true;
}

function onRowContextMenu(
  row: Record<string, any>,
  event: MouseEvent,
  col: string | null = null,
) {
  event.preventDefault();
  selectedRow.value = row;
  selectedCol.value = col;
  resultFocused.value = true;
  const pad = 8;
  const menuW = 220;
  const menuH = 380;
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuW > window.innerWidth - pad) x = window.innerWidth - menuW - pad;
  if (y + menuH > window.innerHeight - pad) y = window.innerHeight - menuH - pad;
  ctxMenu.x = x;
  ctxMenu.y = y;
  ctxMenu.visible = true;
}

function onCurrentChange(
  row: Record<string, any> | undefined,
  index?: number,
) {
  selectedRow.value = row || null;
  selectedIndex.value =
    index != null && index >= 0
      ? index
      : row && props.result?.rows
        ? props.result.rows.indexOf(row)
        : -1;
}

function onSelectionChange(rows: Record<string, any>[]) {
  selectedRows.value = rows || [];
}

async function copyText(text: string, tip?: string) {
  try {
    await navigator.clipboard.writeText(text);
    if (tip) ElMessage.success(tip);
  } catch {
    // 降级
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    if (tip) ElMessage.success(tip);
  }
}

function requireTable(): TableRef {
  if (props.result?.readOnlyReason) throw new Error(props.result.readOnlyReason);
  if (!props.tableRef?.table) {
    throw new Error('无法识别结果对应的表，请使用单表 SELECT（如 SELECT * FROM db.table）');
  }
  return props.tableRef;
}

function joinUpdateContext() {
  const tables = props.tableMetas || [];
  if (!tables.length) {
    throw new Error('无法识别联表，请检查 FROM / JOIN');
  }
  return {
    tables,
    resultCols: columns.value,
    sourceSql: props.result?.sourceSql || '',
    dbType: dbType.value,
    columnTables: props.result?.columnTables,
  };
}

/**
 * 新增行走 INSERT。只带用户填过的列，留空列不写，好让自增和默认值生效。
 */
function buildInsertedRowSql(item: DirtyRowEdit, parameters?: ResultEditParameter[]): string {
  if (isJoinQuery.value) {
    throw new Error('联表结果不支持新增行，请对单表查询后再添加');
  }
  const table = requireTable();
  const cols = item.changedColumns.filter(
    (col) => item.edited[col] !== null && item.edited[col] !== undefined,
  );
  if (!cols.length) {
    throw new Error('新增行没有可写入的字段');
  }
  if (isMongo.value) {
    if (!isMongoEditableQuery(props.result?.sourceSql || '')) {
      throw new Error('MongoDB 聚合/命令结果不支持直接新增，请对单集合执行 find/findOne');
    }
    return buildMongoInsertCommand(
      table,
      item.edited as Record<string, any>,
      cols,
    );
  }
  return buildInsertSql(
    table,
    mapPhysicalRow(item.edited, cols),
    cols.map(physicalColumn),
    dbType.value,
    parameters,
  );
}

/** 联表来源/主键计划只在结果或元数据改变时编译，所有编辑行复用。 */
const joinWritePlan = computed(() => {
  if (!isJoinQuery.value || (props.tableMetas?.length || 0) < 2) return null;
  const context = joinUpdateContext();
  return compileJoinUpdatePlan(context.tables, context.resultCols, context.sourceSql, context.dbType, context.columnTables);
});

function buildEditsSqls(item: DirtyRowEdit, parameters?: ResultEditParameter[][]): string[] {
  const bound: ResultEditParameter[] = [];
  if (item.inserted) {
    parameters?.push(bound);
    return [buildInsertedRowSql(item, parameters ? bound : undefined)];
  }
  if (isMongo.value) {
    if (!isMongoEditableQuery(props.result?.sourceSql || '')) {
      throw new Error('MongoDB 聚合/命令结果不支持直接编辑，请对单集合执行 find/findOne');
    }
    const table = requireTable();
    return [
      buildMongoUpdateCommand(
        table,
        item.original as Record<string, any>,
        item.edited as Record<string, any>,
        item.changedColumns,
        whereCols.value,
      ),
    ];
  }
  if (isJoinQuery.value) {
    if ((props.tableMetas?.length || 0) < 2) {
      throw new Error('正在读取联表信息，请稍后再保存');
    }
    return joinWritePlan.value!({ ...item, original: mapTypedResultRow(item.original), edited: mapTypedResultRow(item.edited) }, parameters);
  }
  const table = requireTable();
  parameters?.push(bound);
  return [
    buildUpdateSql(
      table,
      mapPhysicalRow(item.original),
      mapPhysicalRow(item.edited, item.changedColumns),
      item.changedColumns.map(physicalColumn),
      whereCols.value.map(physicalColumn),
      dbType.value,
      parameters ? bound : undefined,
    ),
  ];
}

/**
 * 复制结果行到剪切板（TSV + 表头，可粘贴 Excel）
 * @author yanch
 */
function copyRowsToClipboard(rows: Record<string, any>[], tip: string) {
  if (!columns.value.length) {
    ElMessage.warning('暂无结果列');
    return;
  }
  if (!rows.length) {
    ElMessage.warning('没有可复制的行');
    return;
  }
  const tsv = buildResultTsv(columns.value, rows);
  copyText(tsv, tip);
}

function onCopyAllRows() {
  closeCtxMenu();
  const rows = props.result?.rows || [];
  copyRowsToClipboard(rows, `已复制全部 ${rows.length} 行（含表头）`);
}

function onCopySelectedRows() {
  closeCtxMenu();
  // 优先用多选；若无多选但有当前高亮行，则复制该行
  let rows = selectedRows.value.length
    ? selectedRows.value
    : tableElRef.value?.getSelectionRows?.() || [];
  if (!rows.length && selectedRow.value) {
    rows = [selectedRow.value];
  }
  if (!rows.length) {
    ElMessage.warning('请先勾选或点击选中要复制的行');
    return;
  }
  copyRowsToClipboard(rows, `已复制选定 ${rows.length} 行（含表头）`);
}

/** 取当前高亮单元格的原始展示文本 */
function getSelectedCellRawText(): string | null {
  if (!canCopyCell.value || !selectedRow.value || !selectedCol.value) {
    return null;
  }
  const value = selectedRow.value[selectedCol.value];
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

async function onCopyCell() {
  closeCtxMenu();
  const text = getSelectedCellRawText();
  if (text == null) return;
  // 复制单元格：静默写入剪贴板，不弹成功提示
  await copyText(text);
}

function onFormatDisplay() {
  closeCtxMenu();
  const text = getSelectedCellRawText();
  if (text == null) {
    ElMessage.warning('请先单击选中要查看的单元格');
    return;
  }
  formatDrawer.col = selectedCol.value || '';
  formatDrawer.rawText = text;
  formatDrawer.originalRow = selectedRow.value ? { ...selectedRow.value } : null;
  formatDrawer.rowIndex = selectedIndex.value;
  formatDrawer.result = props.result;
  formatDrawer.visible = true;
}

/**
 * 格式化抽屉点「保存/更新到数据库」。
 * 入参已经是压缩后的一行，不能再取编辑器里的缩进文本。
 * 写入走和右键修改相同的更新：有主键按主键定位，没有主键按本次查出的可回写字段旧值定位。
 */
async function onSaveFormattedCell(compactText: string) {
  if (formatSaving.value || sheetSaving.value || props.executing) return;
  const original = formatDrawer.originalRow;
  const col = formatDrawer.col;
  if (!original || !col) {
    ElMessage.warning('请先选中要更新的单元格');
    return;
  }
  if (editMode.value && (dirtyCount.value > 0 || newRowIndexes.value.size > 0 || editingCell.value)) {
    ElMessage.warning('请先保存或退出表格编辑，再从格式化视图更新');
    return;
  }
  if (!props.tableRef?.table && !(props.tableMetas?.length || 0)) {
    ElMessage.warning('无法识别结果对应的表，请先执行带 FROM 的查询后再修改');
    return;
  }
  formatSaving.value = true;
  try {
    const origin = props.result;
    const allowed = await confirmRowMutation('修改');
    if (props.result !== origin || formatDrawer.result !== origin) {
      if (allowed) ElMessage.warning('结果已切换，已取消更新');
      return;
    }
    if (!allowed) return;
    let nextValue: unknown;
    try {
      nextValue = coerceSheetValue(original[col], compactText);
    } catch (error: any) {
      ElMessage.warning(error?.message || '字段值格式无效');
      return;
    }
    if (sameDbValue(original[col], nextValue)) {
      ElMessage.info('没有需要保存的修改');
      return;
    }
    await commitRowUpdate({
      original,
      edited: { ...original, [col]: nextValue },
      changedColumns: [col],
      rowIndex: formatDrawer.rowIndex,
      onSuccess: () => {
        formatDrawer.visible = false;
        formatDrawer.originalRow = null;
      },
    });
  } finally {
    formatSaving.value = false;
  }
}

/**
 * 导出 SQL：交由父级走后台方言生成（多库兼容）
 * @author yanch
 */
function onExportSql() {
  if (!props.result?.sourceSql?.trim()) {
    ElMessage.warning('没有可导出的查询 SQL，请先执行查询');
    return;
  }
  try {
    requireTable();
  } catch (e: any) {
    ElMessage.warning(e?.message || '无法识别结果对应的表');
    return;
  }
  emit('export-sql');
}

function onExportCommand(cmd: string) {
  if (cmd === 'excel') {
    emit('export-excel');
  } else if (cmd === 'sql') {
    onExportSql();
  }
}

function onCopyCommand(cmd: string) {
  if (cmd === 'all') {
    onCopyAllRows();
  } else if (cmd === 'selected') {
    onCopySelectedRows();
  }
}

function onCopyInsert() {
  closeCtxMenu();
  if (!selectedRow.value) return;
  if (isJoinQuery.value) {
    ElMessage.warning('联表结果不支持拷贝 INSERT，请对单表查询后再拷贝');
    return;
  }
  try {
    const ref = requireTable();
    if (isMongo.value) {
      const command = buildMongoInsertCommand(ref, selectedRow.value, columns.value);
      copyText(command, '已复制 MongoDB insertOne 命令');
      return;
    }
    const sql = buildInsertSql(ref, selectedRow.value, columns.value, dbType.value);
    copyText(sql, '已复制 INSERT 语句');
  } catch (e: any) {
    ElMessage.warning(e?.message || '生成失败');
  }
}

function onCopyUpdate() {
  closeCtxMenu();
  if (!selectedRow.value) return;
  try {
    if (isMongo.value) {
      const ref = requireTable();
      const command = buildMongoUpdateCommand(
        ref,
        selectedRow.value,
        selectedRow.value,
        columns.value,
        whereCols.value,
      );
      copyText(command, '已复制 MongoDB updateOne 命令');
      return;
    }
    if (isJoinQuery.value) {
      const ctx = joinUpdateContext();
      const sqls = buildJoinCopyUpdateSqls(
        selectedRow.value,
        ctx.tables,
        ctx.resultCols,
        ctx.sourceSql,
        ctx.dbType,
        ctx.columnTables,
      );
      copyText(sqls.join('\n'), '已复制联表 UPDATE（按各表主键）');
      return;
    }
    const ref = requireTable();
    const sql = buildUpdateSql(
      ref,
      selectedRow.value,
      selectedRow.value,
      columns.value,
      whereCols.value,
      dbType.value,
    );
    copyText(
      sql,
      pkLocated.value
        ? '已复制 UPDATE 语句（按主键）'
        : '已复制 UPDATE 语句（按查询字段旧值定位）',
    );
  } catch (e: any) {
    ElMessage.warning(e?.message || '生成失败');
  }
}

async function onEdit() {
  closeCtxMenu();
  if (!selectedRow.value) return;
  if (!canMutate.value) {
    ElMessage.warning('无法识别结果对应的表，请先执行带 FROM 的查询后再修改');
    return;
  }
  const origin = props.result; const row = selectedRow.value;
  if (!(await confirmRowMutation('修改')) || props.result !== origin || selectedRow.value !== row) return;
  editRowIndex.value = displayRows.value.indexOf(row!);
  editOriginal.value = { ...row };
  editForm.value = { ...row };
  editInvalidFields.value.clear();
  editVisible.value = true;
}

/**
 * 编辑框保留原值类型；复合字段要求合法 JSON，错误输入留在弹窗中等待修正。
 */
function onEditField(col: string, v: string) {
  editInvalidFields.value.delete(col);
  const original = editOriginal.value?.[col];
  if (
    (original === null || original === undefined) &&
    (v === '' || v == null)
  ) {
    editForm.value[col] = null;
    return;
  }
  if (original && typeof original === 'object' && !('__lemonBinary' in original)) {
    try {
      editForm.value[col] = JSON.parse(v);
      return;
    } catch {
      editForm.value[col] = v;
      editInvalidFields.value.add(col);
      return;
    }
  }
  editForm.value[col] = isMongo.value
    ? coerceSheetValue(original, v)
    : v;
}

/**
 * 只为已经定格的行生成删除语句。
 * 关系型按 SQL 和绑定值一起去重；MongoDB deleteOne 按行生成。
 */
function buildDeleteStatements(rows: Record<string, any>[]):
  | { ok: true; sqls: string[]; parameters?: ResultEditParameter[][] }
  | { ok: false; message: string } {
  try {
    const ref = requireTable(); const sqls: string[] = []; const parameters: ResultEditParameter[][] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const bound: ResultEditParameter[] = [];
      const physical = isMongo.value ? row : mapPhysicalRow(row);
      const sql = isMongo.value ? buildMongoDeleteCommand(ref, row, columns.value, whereCols.value)
        : buildDeleteSql(ref, physical, Object.keys(physical), whereCols.value.map(physicalColumn), dbType.value, bound);
      const key = JSON.stringify([sql, bound]);
      if (!isMongo.value && seen.has(key)) continue;
      seen.add(key); sqls.push(sql); parameters.push(bound);
    }
    if (!sqls.length) return { ok: false, message: '没有可执行的删除语句' };
    return { ok: true, sqls, parameters: isMongo.value ? undefined : parameters };
  } catch (error: any) { return { ok: false, message: error?.message || '生成 DELETE 失败' }; }
}

/** 勾选以表格里的当前行对象为准。退出编辑后不能再用编辑副本。 */
function liveCheckedRows(): Record<string, any>[] {
  return tableElRef.value?.getSelectionRows?.() || selectedRows.value;
}

/**
 * 编辑中的删除：未保存新行只从表格去掉。
 * 已经在库里的行用进入编辑时的原值生成 DELETE，避免把没保存的修改写进定位条件。
 */
function sheetDeleteSources(rows: Record<string, any>[]): { local: Record<string, any>[]; stored: Record<string, any>[]; storedRows: Record<string, any>[] } {
  const local: Record<string, any>[] = [];
  const stored: Record<string, any>[] = [];
  const storedRows: Record<string, any>[] = [];
  for (const row of rows) {
    const index = editRows.value.indexOf(row);
    if (index >= 0 && newRowIndexes.value.has(index)) local.push(row);
    else {
      storedRows.push(row);
      stored.push(index >= 0 ? originalRows[index] || row : row);
    }
  }
  return { local, stored, storedRows };
}

/** 从编辑副本和查询结果里同时拿走这些行，其它未保存修改按新下标保留。 */
function dropSheetRows(rows: Record<string, any>[]) {
  const indexes = rows.map((row) => editRows.value.indexOf(row)).filter((index) => index >= 0);
  if (!indexes.length) return;
  const drop = new Set(indexes);
  const result = props.result;
  if (result?.rows) {
    indexes.filter((index) => !newRowIndexes.value.has(index) && index < result.rows.length)
      .sort((left, right) => right - left)
      .forEach((index) => result.rows.splice(index, 1));
    result.rowCount = result.rows.length;
    syncBatchResult(result);
  }
  let removed = 0;
  const nextNew = new Set<number>();
  for (let index = 0; index < editRows.value.length; index++) {
    if (drop.has(index)) { removed += 1; continue; }
    if (newRowIndexes.value.has(index)) nextNew.add(index - removed);
  }
  originalRows = originalRows.filter((_, index) => !drop.has(index));
  editRows.value = markRaw(editRows.value.filter((_, index) => !drop.has(index)));
  newRowIndexes.value = nextNew;
  refreshDirtySet();
  selectedRows.value = [];
  selectedRow.value = null;
  selectedIndex.value = -1;
  selectedCol.value = null;
  tableElRef.value?.clearSelection?.();
}

async function onDelete() {
  if (sheetSaving.value || props.executing) return;
  closeCtxMenu();
  if (editMode.value && !(await commitEditingCell())) return;
  // 先定格勾选和右键行。后面的确认框是异步的，不能再读实时勾选，否则会删错行。
  const resultAtClick = props.result;
  const checkedSnapshot = liveCheckedRows().slice();
  const contextSnapshot = selectedRow.value;
  const plan = planDeleteTargets(checkedSnapshot, contextSnapshot, displayRows.value);
  if (!plan.ok) {
    ElMessage.warning(
      plan.reason === 'stale'
        ? '勾选行已不在当前结果中，已取消删除'
        : '请先勾选要删除的行，或在某一行上右键删除',
    );
    return;
  }
  if (!canDeleteRow.value) {
    ElMessage.warning(
      isJoinQuery.value
        ? '联表结果不支持删除，请对单表查询后再删'
        : '无法识别结果对应的表，请使用单表查询后再删除',
    );
    return;
  }
  const sources = editMode.value ? sheetDeleteSources(plan.rows) : { local: [], stored: plan.rows, storedRows: plan.rows };
  if (sources.stored.length && !(await confirmRowMutation('删除'))) {
    return;
  }
  if (props.result !== resultAtClick) {
    ElMessage.warning('结果已更新，已取消删除');
    return;
  }
  const prepared = sources.stored.length
    ? buildDeleteStatements(sources.stored)
    : { ok: true as const, sqls: [] as string[], parameters: [] as ResultEditParameter[][] };
  if (!prepared.ok) {
    ElMessage.warning(prepared.message);
    return;
  }
  const count = plan.rows.length;
  const contextChecked =
    plan.mode === 'checked' &&
    contextSnapshot != null &&
    plan.rows.includes(contextSnapshot);
  const scopeText =
    plan.mode === 'checked'
      ? contextChecked
        ? `将删除已勾选的 ${count} 行，未勾选的行不会删除。`
        : `将删除已勾选的 ${count} 行。右键所在行没有勾选，不会删除。`
      : '当前没有勾选，将只删除右键所在的这一行。';
  const noPkLocate =
    sources.stored.length > 0 && !isJoinQuery.value && !isMongo.value && !pkLocated.value
      ? '按本次查询的全部字段旧值定位。保存前会核对匹配条数，匹配到多条则不会删除。'
      : '';
  const locateText = sources.stored.length === 0
    ? '这些行还没写入数据库，只会从表格里去掉。'
    : `${noPkLocate}${sources.local.length ? `其中 ${sources.local.length} 行还没保存，只从表格去掉。` : ''}${editMode.value ? '其它未保存修改会保留。' : ''}${isMongo.value ? 'MongoDB 按行删除，失败时已成功的删除会保留。' : '校验原值，每条必须准确定位一行；定位冲突则整批回滚。成功提交后不可恢复。'}`;
  try {
    await ElMessageBox.confirm(`${scopeText}${locateText}`, '删除确认', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  // 确认期间结果被换掉，或勾选集合变了，就整批取消，不按旧快照硬删。
  if (props.result !== resultAtClick) {
    ElMessage.warning('结果已更新，已取消删除');
    return;
  }
  const latest = planDeleteTargets(
    liveCheckedRows(),
    selectedRow.value,
    displayRows.value,
  );
  if (!sameDeletePlan(plan, latest)) {
    ElMessage.warning('勾选已变化，已取消删除');
    return;
  }
  const again = sources.stored.length
    ? buildDeleteStatements(sources.stored)
    : { ok: true as const, sqls: [] as string[], parameters: [] as ResultEditParameter[][] };
  if (!again.ok || JSON.stringify([again.sqls, again.parameters]) !== JSON.stringify([prepared.sqls, prepared.parameters])) {
    ElMessage.warning(again.ok ? '删除条件已变化，已取消删除' : again.message);
    return;
  }
  if (sheetSaving.value || props.executing) return;
  if (!prepared.sqls.length) {
    dropSheetRows(plan.rows);
    ElMessage.success(`已从表格移除 ${plan.rows.length} 行未保存的新行`);
    return;
  }
  const sqls = prepared.sqls;
  if (isMongo.value) {
    const run = props.executeRowDml;
    if (!run) {
      ElMessage.error('当前页未提供删除接口，已取消，未删除任何数据');
      return;
    }
    let done = 0;
    sheetSaving.value = true; setResultSaving(resultAtClick, true);
    try {
      for (const command of sqls) {
        await run(command);
        done += 1;
      }
    } catch (e: any) {
      ElMessage.error(pickErrorText(e, '删除中断'));
      if (done > 0) {
        if (props.result !== resultAtClick) {
          if (resultAtClick) { resultAtClick.rows = resultAtClick.rows.filter((row) => !sources.storedRows.slice(0, done).includes(row)); resultAtClick.rowCount = resultAtClick.rows.length; syncBatchResult(resultAtClick); }
        } else if (editMode.value) dropSheetRows(sources.storedRows.slice(0, done));
        else { expectResultRefresh.value = true; emit('refresh-result'); }
      }
      return;
    } finally {
      sheetSaving.value = false; setResultSaving(resultAtClick, false);
    }
    if (props.result !== resultAtClick) {
      if (resultAtClick) { resultAtClick.rows = resultAtClick.rows.filter((row) => !plan.rows.includes(row)); resultAtClick.rowCount = resultAtClick.rows.length; syncBatchResult(resultAtClick); }
      ElMessage.success(`原标签已删除 ${done} 行`); return;
    }
    if (editMode.value) dropSheetRows(plan.rows);
    else { expectResultRefresh.value = true; emit('refresh-result'); }
    ElMessage.success(`已删除勾选的 ${count} 行`);
    return;
  }
  if (!props.executeRowDmlBatch) {
    ElMessage.error('当前页未提供批量删除接口，已取消，未删除任何数据');
    return;
  }
  sheetSaving.value = true; setResultSaving(resultAtClick, true);
  try {
    await props.executeRowDmlBatch(sqls, prepared.parameters);
  } catch (e: any) {
    ElMessage.error(pickErrorText(e, '删除失败，请核对错误详情和数据库当前状态'));
    return;
  } finally {
    sheetSaving.value = false; setResultSaving(resultAtClick, false);
  }
  if (props.result !== resultAtClick) {
    if (resultAtClick) { resultAtClick.rows = resultAtClick.rows.filter((row) => !plan.rows.includes(row)); resultAtClick.rowCount = resultAtClick.rows.length; syncBatchResult(resultAtClick); }
    ElMessage.success(`原标签已删除 ${count} 行`);
    return;
  }
  if (editMode.value) dropSheetRows(plan.rows);
  else { expectResultRefresh.value = true; emit('refresh-result'); }
  ElMessage.success(`已删除勾选的 ${count} 行`);
}

/**
 * 右键修改和格式化抽屉共用这一次写入。
 * SQL、参数和定位条件都由 buildEditsSqls 生成：结果里带齐主键就按主键，否则按查出的可回写字段。
 * JSON、XML 以及其他字段值都作为绑定参数提交，不拼进 SQL 文本。
 */
async function commitRowUpdate(input: {
  original: Record<string, any>;
  edited: Record<string, any>;
  changedColumns: string[];
  rowIndex: number;
  onSuccess?: () => void;
}) {
  const origin = props.result;
  const index = input.rowIndex;
  const edited = { ...input.edited };
  try {
    const parameters: ResultEditParameter[][] = [];
    const sqls = buildEditsSqls({
      rowIndex: input.rowIndex,
      original: input.original,
      edited: input.edited,
      changedColumns: input.changedColumns,
    }, isMongo.value ? undefined : parameters);
    if (!isMongo.value) {
      if (!props.executeRowDmlBatch) {
        ElMessage.error('当前页未提供事务更新接口，无法安全保存联表修改');
        return;
      }
      sheetSaving.value = true;
      setResultSaving(origin, true);
      const saved = await props.executeRowDmlBatch(sqls, parameters) as { affectedRows?: number; data?: { affectedRows?: number } } | null;
      const affected = Number(saved?.affectedRows ?? saved?.data?.affectedRows);
      const doneText = Number.isFinite(affected) ? `已保存，影响 ${affected} 行` : '已保存';
      if (origin !== props.result) {
        if (origin && index >= 0) origin.rows[index] = edited;
        ElMessage.success(doneText);
        input.onSuccess?.();
        return;
      }
      input.onSuccess?.();
      expectResultRefresh.value = true;
      emit('refresh-result');
      ElMessage.success(doneText);
      return;
    }
    if (!props.executeRowDml) throw new Error('当前页未提供文档更新接口，已禁止写入');
    const run = props.executeRowDml;
    sheetSaving.value = true; setResultSaving(origin, true);
    await run(sqls[0]!);
    if (origin !== props.result) {
      if (origin && index >= 0) origin.rows[index] = edited;
      ElMessage.success('已保存');
      input.onSuccess?.();
      return;
    }
    input.onSuccess?.();
    expectResultRefresh.value = true;
    emit('refresh-result');
    ElMessage.success('已保存');
  } catch (e: any) {
    ElMessage.warning(e?.message || '生成 UPDATE 失败');
  } finally {
    syncBatchResult(origin);
    setResultSaving(origin, false);
    sheetSaving.value = false;
  }
}

async function onSaveEdit() {
  if (sheetSaving.value || props.executing) return;
  if (!editOriginal.value) return;
  if (editInvalidFields.value.size) {
    ElMessage.warning(`请先修正字段的 JSON：${[...editInvalidFields.value].join(', ')}`);
    return;
  }
  const changedColumns = columns.value.filter(
    (c) => !sameDbValue(editOriginal.value![c], editForm.value[c]),
  );
  if (!changedColumns.length) {
    ElMessage.info('没有需要保存的修改');
    editVisible.value = false;
    return;
  }
  await commitRowUpdate({
    original: editOriginal.value,
    edited: editForm.value,
    changedColumns,
    rowIndex: editRowIndex.value,
    onSuccess: () => {
      editVisible.value = false;
    },
  });
}

function cloneRows(rows: Record<string, any>[]): Record<string, any>[] {
  return (rows || []).map((r) => ({ ...r }));
}

function resetEditCopies() {
  putResultDraft(props.result, null);
  originalRows = cloneRows(tableRows.value);
  editRows.value = markRaw(cloneRows(tableRows.value));
  dirtyIndexSet.value = new Set();
  dirtyCount.value = 0;
  newRowIndexes.value = new Set();
  editingCell.value = null;
  editDraft.value = '';
}

/** 单元格值拷到新行上，避免和原行共享对象引用 */
function cloneCellValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

/** 新增行的原值快照：全是 NULL，这样只有用户填过的列会算作改动 */
function blankRow(): Record<string, any> {
  const row: Record<string, any> = {};
  for (const col of columns.value) row[col] = null;
  return row;
}

/**
 * 在编辑副本最底部追加一行。
 * source 有值时按列复制（复制行）；没有则是空行（添加行）。
 * 原值保持全 NULL，保存时只 INSERT 填过的列。
 */
function appendEditableRow(source?: Record<string, any> | null): number {
  const row = blankRow();
  if (source) {
    for (const col of columns.value) {
      if (!Object.prototype.hasOwnProperty.call(source, col)) continue;
      row[col] = cloneCellValue(source[col]);
    }
  }
  const nextRows = editRows.value.slice();
  nextRows.push(row);
  const index = nextRows.length - 1;
  editRows.value = markRaw(nextRows);
  originalRows = originalRows.concat([blankRow()]);
  const indexes = new Set(newRowIndexes.value);
  indexes.add(index);
  newRowIndexes.value = indexes;
  refreshDirtySet();
  return index;
}

/**
 * 一次追加多行空记录，避免逐行拷贝编辑副本。
 * 粘贴几百行 Excel 数据时走这条路径。
 */
function appendEditableRows(count: number): number[] {
  if (count <= 0) return [];
  const nextRows = editRows.value.slice();
  const snapshots: Record<string, any>[] = [];
  const indexes: number[] = [];
  for (let i = 0; i < count; i++) {
    nextRows.push(blankRow());
    snapshots.push(blankRow());
    indexes.push(nextRows.length - 1);
  }
  editRows.value = markRaw(nextRows);
  originalRows = originalRows.concat(snapshots);
  const set = new Set(newRowIndexes.value);
  indexes.forEach((index) => set.add(index));
  newRowIndexes.value = set;
  return indexes;
}

function nonWritableColumns(): Set<string> {
  const skip = new Set<string>();
  for (const name of columns.value) {
    if (columnBindings.value.get(name)?.writable === false) skip.add(name);
  }
  return skip;
}

/**
 * 把已解析的剪贴板行写入新增行区域：先填已添加的新行（按行号从小到大），不够再补行。
 * 不会改已有的数据库行。空单元格保持 NULL，保存时不写入，交给默认值或自增。
 */
function applyClipboardRecordsToNewRows(
  records: Record<string, string | null>[],
): number {
  if (!records.length) return 0;
  const existing = [...newRowIndexes.value].sort((a, b) => a - b);
  const created = appendEditableRows(Math.max(0, records.length - existing.length));
  const targets = existing.concat(created);
  const rows = editRows.value;
  for (let i = 0; i < records.length; i++) {
    const index = targets[i]!;
    const row = rows[index];
    const record = records[i]!;
    if (!row) continue;
    const original = originalRows[index] || {};
    for (const col of columns.value) {
      if (!Object.prototype.hasOwnProperty.call(record, col)) continue;
      const raw = record[col];
      try {
        row[col] = coerceSheetValue(original[col], raw);
      } catch {
        row[col] = raw;
      }
    }
  }
  editRows.value = markRaw(rows.slice());
  refreshDirtySet();
  return records.length;
}

async function onDocumentPaste(event: ClipboardEvent) {
  if (
    !shouldInterceptNewRowPaste({
      visible: props.visible,
      editMode: editMode.value,
      hasNewRows: newRowIndexes.value.size > 0,
      resultFocused: resultFocused.value,
      activeTab: props.activeTab,
      saving: sheetSaving.value,
      target: event.target,
      activeElement: document.activeElement,
    })
  ) {
    return;
  }
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  const html = event.clipboardData?.getData('text/html') ?? '';
  const grid = parseExcelClipboard(plain, html);
  event.preventDefault();
  event.stopPropagation();
  if (!grid.length) {
    ElMessage.warning('剪贴板没有可粘贴的表格数据');
    return;
  }
  if (!(await commitEditingCell())) return;
  const records = mapGridToColumnRecords(
    grid,
    columns.value,
    nonWritableColumns(),
  );
  if (!records.length) {
    ElMessage.warning('剪贴板没有可粘贴的表格数据');
    return;
  }
  const count = applyClipboardRecordsToNewRows(records);
  const firstIndex = [...newRowIndexes.value].sort((a, b) => a - b)[0];
  if (firstIndex != null) {
    selectedIndex.value = firstIndex;
    selectedRow.value = editRows.value[firstIndex] || null;
    selectedCol.value = columns.value[0] ?? null;
    await nextTick();
    tableElRef.value?.scrollToRow?.(firstIndex);
  }
  ElMessage.success(`已粘贴 ${count} 行到新增区域，请检查后点保存`);
}

function refreshDirtySet() {
  const edits = collectEdits();
  dirtyIndexSet.value = new Set(edits.map((e) => e.rowIndex));
  dirtyCount.value = edits.length;
}

function displayCell(value: unknown): string {
  if (value && typeof value === 'object' && '__lemonBinary' in value) return toSheetText(value);
  if (value === null || value === undefined) {
    return editMode.value ? 'NULL' : '';
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function editFieldText(value: unknown): string {
  if (value && typeof value === 'object' && '__lemonBinary' in value) return toSheetText(value);
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function isNullCell(value: unknown): boolean {
  return value === null || value === undefined;
}

async function startEditCell(rowIndex: number, col: string) {
  if (!editMode.value || sheetSaving.value) return;
  if (!(await commitEditingCell())) return;
  const row = editRows.value[rowIndex];
  if (!row) return;
  editingCell.value = { row: rowIndex, col };
  editDraft.value =
    isMongo.value && row[col] && typeof row[col] === 'object'
      ? JSON.stringify(row[col])
      : toSheetText(row[col]);
}

async function commitEditingCell(): Promise<boolean> {
  const cell = editingCell.value;
  if (!cell) return true;
  const row = editRows.value[cell.row];
  const orig = originalRows[cell.row];
  if (row && orig) {
    try { row[cell.col] = coerceSheetValue(orig[cell.col], editDraft.value); }
    catch (error:any) { ElMessage.warning(error?.message || '字段值格式无效'); return false; }
    refreshDirtySet();
  }
  editingCell.value = null;
  return true;
}

function cancelEditingCell() {
  editingCell.value = null;
  editDraft.value = '';
}

/** 避免 Tab/Enter 切格时，旧 input 的 blur 把新格子的草稿提交掉 */
function onCellBlur(rowIndex: number, col: string) {
  if (
    editingCell.value &&
    editingCell.value.row === rowIndex &&
    editingCell.value.col === col
  ) {
    void commitEditingCell();
  }
}

async function onCellEditorKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    cancelEditingCell();
    return;
  }
  if (e.key !== 'Enter' && e.key !== 'Tab') return;
  e.preventDefault();
  const cell = editingCell.value;
  if (!(await commitEditingCell())) return;
  if (!cell) return;
  const cols = columns.value;
  const colIdx = cols.indexOf(cell.col);
  if (e.key === 'Tab' && colIdx >= 0) {
    const nextCol = e.shiftKey ? colIdx - 1 : colIdx + 1;
    if (nextCol >= 0 && nextCol < cols.length) {
      await startEditCell(cell.row, cols[nextCol]!);
      return;
    }
    const nextRow = e.shiftKey ? cell.row - 1 : cell.row + 1;
    if (nextRow >= 0 && nextRow < editRows.value.length) {
      const wrapCol = e.shiftKey ? cols[cols.length - 1] : cols[0];
      if (wrapCol) await startEditCell(nextRow, wrapCol);
    }
    return;
  }
  if (e.key === 'Enter') {
    const nextRow = cell.row + 1;
    if (nextRow < editRows.value.length) {
      await startEditCell(nextRow, cell.col);
    }
  }
}

function collectEdits(): DirtyRowEdit[] {
  const fresh = newRowIndexes.value;
  const updates = collectDirtyFromRows(
    originalRows,
    editRows.value,
    columns.value,
  ).filter((item) => !fresh.has(item.rowIndex));
  const inserts: DirtyRowEdit[] = [];
  const cols = columns.value;
  fresh.forEach((rowIndex) => {
    const edited = editRows.value[rowIndex];
    const original = originalRows[rowIndex] || {};
    if (!edited) return;
    const changedColumns = cols.filter(
      (col) => !sameDbValue(original[col], edited[col]),
    );
    if (!changedColumns.length) return;
    inserts.push({
      rowIndex,
      original,
      edited: { ...edited },
      changedColumns,
      inserted: true,
    });
  });
  return [...updates, ...inserts].sort((a, b) => a.rowIndex - b.rowIndex);
}

function markRowsSaved(rowIndexes: number[]) {
  const left = new Set(newRowIndexes.value);
  rowIndexes.forEach((i) => {
    const edited = editRows.value[i];
    if (edited) originalRows[i] = { ...edited };
    left.delete(i);
  });
  newRowIndexes.value = left;
  refreshDirtySet();
}

async function confirmLeaveSheet(action: string): Promise<boolean> {
  // 保存成功后马上刷新结果，这次刷新不属于「中途离开」。
  if (sheetSaving.value && !expectResultRefresh.value) {
    ElMessage.warning('结果正在保存，请等待完成');
    return false;
  }
  const resultAtConfirm = props.result;
  if (!(await commitEditingCell())) return false;
  if (!editMode.value || dirtyCount.value <= 0) return true;
  try {
    await ElMessageBox.confirm(
      `还有 ${dirtyCount.value} 行未保存，${action}将丢弃这些修改。是否继续？`,
      '未保存的修改',
      {
        type: 'warning',
        confirmButtonText: '丢弃并继续',
        cancelButtonText: '取消',
      },
    );
    if (props.result !== resultAtConfirm) return false;
    putResultDraft(props.result, null);
    resetEditCopies();
    return true;
  } catch {
    return false;
  }
}

/**
 * 进入单元格编辑。主键列可以改，保存时 WHERE 用进入编辑时的原值。
 */
async function onEnterSheet() {
  if (!canEnterSheet.value) {
    ElMessage.warning('请先执行查询得到结果，再进入表格编辑');
    return;
  }
  if (!(await confirmRowMutation('修改'))) {
    return;
  }
  resetEditCopies();
  editMode.value = true;
}

async function onExitSheet() {
  if (!(await confirmLeaveSheet('退出编辑'))) return;
  editMode.value = false;
  editingCell.value = null;
  dirtyCount.value = 0;
  dirtyIndexSet.value = new Set();
  newRowIndexes.value = new Set();
}

/**
 * 添加行 / 复制行共用：不在编辑模式时先进入。
 * 结果里已经有行时，编辑模式也能改旧行，所以仍确认能否定位；空结果只插入。
 */
let sheetEntering = false;
async function enterEditForInsert(): Promise<boolean> {
  const origin = props.result;
  if (origin?.readOnlyReason) { ElMessage.warning(origin.readOnlyReason); return false; }
  if (isJoinQuery.value || !props.tableRef?.table) {
    ElMessage.warning('联表结果不支持新增行，请对单表查询后再添加');
    return false;
  }
  if (!columns.value.length) {
    ElMessage.warning('当前没有结果列，无法新增行');
    return false;
  }
  if (props.executing || sheetSaving.value) return false;
  if (editMode.value) return true;
  if (sheetEntering) return false;
  sheetEntering = true;
  try {
    if (tableRows.value.length > 0 && !(await confirmRowMutation('修改'))) {
      return false;
    }
    if (props.result !== origin || props.executing || sheetSaving.value) return false;
    resetEditCopies();
    editMode.value = true;
    return true;
  } finally {
    sheetEntering = false;
  }
}

/**
 * 滚到新行。startEdit 为 true 时直接打开第一列。
 * 添加行默认不打开输入框，方便马上 Ctrl+V 粘贴 Excel；单击单元格仍可直接填写。
 * 连等两次 nextTick，等虚拟表完成行副本切换后再定位到新行。
 */
async function focusAppendedRow(index: number, startEdit: boolean) {
  const row = editRows.value[index] || null;
  selectedIndex.value = index;
  selectedRow.value = row;
  const firstCol = columns.value[0] ?? null;
  selectedCol.value = firstCol;
  await nextTick();
  await nextTick();
  tableElRef.value?.scrollToRow?.(index, startEdit);
  await nextTick();
  if (startEdit && firstCol) await startEditCell(index, firstCol);
}

/** 进入编辑，并在最底部加一条可填写的空行（不自动打开输入框，便于 Ctrl+V） */
async function onAddRow() {
  if (props.activeTab !== 'result') {
    emit('update:activeTab', 'result');
    await nextTick();
  }
  if (!(await enterEditForInsert())) return;
  resultFocused.value = true;
  const index = appendEditableRow(null);
  await focusAppendedRow(index, false);
}

/**
 * 右键复制行：把当前行的字段复制成底部新行，用户改完再保存为 INSERT。
 * 主键、唯一列会原样带上，重复时需要先改掉再保存。
 */
async function onDuplicateRow() {
  const origin=props.result;
  closeCtxMenu();
  if (!(await commitEditingCell()) || props.result!==origin) return;
  const source =
    selectedIndex.value >= 0
      ? displayRows.value[selectedIndex.value] || selectedRow.value
      : selectedRow.value;
  if (!source) return;
  if (props.activeTab !== 'result') {
    emit('update:activeTab', 'result');
    await nextTick();
  }
  if (!(await enterEditForInsert())) return;
  const index = appendEditableRow(source);
  await focusAppendedRow(index, false);
  ElMessage.success('已在底部复制一行，修改后点保存');
}

function describeSave(edits: DirtyRowEdit[]): { title: string; message: string } {
  if (isJoinQuery.value) {
    return {
      title: '保存联表修改（按各表主键定位）',
      message: `将更新共 ${edits.length} 行，本次全部修改在一个事务中提交。必须包含完整主键，并校验原值；发生冲突时整批回滚，事务状态未知时必须重新查询核对。是否继续？`,
    };
  }
  const insertCount = edits.filter((item) => item.inserted).length;
  const updateCount = edits.length - insertCount;
  const bits: string[] = [];
  if (insertCount) bits.push(`新增 ${insertCount} 行`);
  if (updateCount) bits.push(`更新 ${updateCount} 行`);
  const detail: string[] = [];
  if (insertCount) {
    detail.push(
      '新增行只写入已填写的字段，留空的字段不出现在 INSERT 里，交给数据库默认值或自增。',
    );
  }
  if (updateCount) {
    detail.push(
      pkLocated.value
        ? '更新按修改前的主键定位。'
        : '更新按本次查询的全部字段旧值定位。保存前会先数每一行匹配到几条，匹配到多条就取消保存，不会修改数据。',
    );
  }
  detail.push(isMongo.value ? 'MongoDB 按行提交，中途失败时已成功行保留，未提交行保留草稿。' : '本次全部修改在一个事务中提交，发生冲突时整批回滚；提交或回滚状态未知时必须重新查询核对。');
  const title =
    insertCount > 0 && updateCount === 0
      ? '保存新增行'
      : pkLocated.value
        ? '保存表格修改（按主键定位）'
        : '保存表格修改（按查询字段定位）';
  return {
    title,
    message: `将${bits.join('、')}。${detail.join('')}是否继续？`,
  };
}

async function onHidePanel() {
  if (!(await confirmLeaveSheet('隐藏结果区'))) return;
  editMode.value = false;
  dirtyCount.value = 0;
  newRowIndexes.value = new Set();
  closeFind();
  emit('update:visible', false);
}

async function onSwitchResultTab(v: any) {
  if (v !== 'result') closeFind();
  emit('update:activeTab', v);
}

function pickErrorText(e: any, fallback: string) {
  return e?.msg || e?.message || fallback;
}

async function onSaveSheet() {
  if (sheetSaving.value) return;
  const resultAtSave = props.result;
  if (!(await commitEditingCell())) return;
  const runDml = props.executeRowDml;
  const runBatch = props.executeRowDmlBatch;
  if (isJoinQuery.value ? !props.executeRowDmlBatch : !runDml) {
    ElMessage.error(
      isJoinQuery.value
        ? '当前页未提供事务更新接口，无法安全保存联表修改'
        : '当前页未提供行更新接口，无法保存',
    );
    return;
  }
  const edits = collectEdits();
  if (!edits.length) {
    ElMessage.info(
      newRowIndexes.value.size
        ? '新增行还没有填写内容，未写入数据库'
        : '没有需要保存的修改',
    );
    return;
  }
  const hasUpdate = edits.some((item) => !item.inserted);
  if (hasUpdate && !(await confirmRowMutation('修改'))) {
    return;
  }
  const dialog = describeSave(edits);
  try {
    await ElMessageBox.confirm(dialog.message, dialog.title, {
      type: 'warning',
      confirmButtonText: '保存',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }

  if (!isJoinQuery.value) {
    try {
      requireTable();
    } catch (e: any) {
      ElMessage.warning(e?.message || '无法识别结果对应的表');
      return;
    }
  }

  if (props.result !== resultAtSave || sheetSaving.value || props.executing) { ElMessage.warning('结果已切换或正在保存，请稍后重试'); return; }
  sheetSaving.value = true;
  setResultSaving(resultAtSave, true);
  const saved: number[] = [];
  try {
    const mongoAtSave = isMongo.value;
    const parameters: ResultEditParameter[][] = [];
    const plan = edits.map((item) => ({ item, sqls: buildEditsSqls(item, mongoAtSave ? undefined : parameters) }));
    if (!mongoAtSave) {
      if (!runBatch) throw new Error('当前页未提供事务更新接口，无法安全保存');
      await runBatch(plan.flatMap((entry) => entry.sqls), parameters);
      saved.push(...edits.map((item) => item.rowIndex));
      putResultDraft(resultAtSave, null);
      if (props.result !== resultAtSave) {
        if (resultAtSave) for (const edit of edits) resultAtSave.rows[edit.rowIndex] = { ...edit.edited };
        ElMessage.success(`原标签已保存 ${saved.length} 行`);
        return;
      }
      markRowsSaved(saved);
    } else for (const entry of plan) {
      for (const sql of entry.sqls) await runDml!(sql);
      const item = entry.item;
      saved.push(item.rowIndex);
      if (props.result === resultAtSave) markRowsSaved([item.rowIndex]);
      else {
        if (resultAtSave) resultAtSave.rows[item.rowIndex] = { ...item.edited };
        // 原标签的草稿也消除已成功行，失败重试不能再次执行已成功 INSERT。
        const draft = getResultDraft(resultAtSave);
        if (draft) {
          draft.original[item.rowIndex] = { ...item.edited };
          draft.added.delete(item.rowIndex); draft.dirty.delete(item.rowIndex);
        }
      }
    }
    putResultDraft(resultAtSave, null);
    ElMessage.success(`已保存 ${saved.length} 行`);
    if (props.result !== resultAtSave) return;
    expectResultRefresh.value = true;
    emit('refresh-result');
  } catch (e: any) {
    ElMessage.error(
      saved.length
        ? `已保存 ${saved.length} 行，第 ${saved.length + 1} 条失败：${pickErrorText(e, '保存失败')}`
        : pickErrorText(e, '保存失败'),
    );
  } finally {
    if (resultAtSave && props.result !== resultAtSave) {
      resultAtSave.rowCount = resultAtSave.rows.length;
      syncBatchResult(resultAtSave);
    }
    setResultSaving(resultAtSave, false);
    sheetSaving.value = false;
  }
}

function onGlobalClick() {
  if (ctxMenu.visible) closeCtxMenu();
}

/**
 * 用捕获阶段 mousedown 关闭菜单：点到其它输入框/Monaco 时 click 可能被吞，
 * mousedown 更可靠；点在菜单自身上不关。
 */
function onGlobalMouseDownCloseMenu(e: MouseEvent) {
  if (!ctxMenu.visible) return;
  const t = e.target as Node | null;
  if (ctxMenuRef.value && t && ctxMenuRef.value.contains(t)) return;
  closeCtxMenu();
}

function onPanelMouseDown() {
  resultFocused.value = true;
}

function onDocumentMouseDown(e: MouseEvent) {
  const t = e.target as Node | null;
  if (!panelRef.value || !t || !panelRef.value.contains(t)) {
    resultFocused.value = false;
  }
  onGlobalMouseDownCloseMenu(e);
}

function onSortColumn(column: string) {
  gridSort.value = cycleResultSort(gridSort.value, column);
}

function onSetColumnFilter(column: string, filter: ResultColumnFilter) {
  const next = { ...gridFilters.value };
  // 为空 / 非空立即生效。包含和等于要等用户输入文本，空文本等于取消这一列。
  if (filter.op === 'empty' || filter.op === 'notEmpty' || filter.text.trim()) {
    next[column] = filter;
  } else {
    delete next[column];
  }
  gridFilters.value = next;
}

function onToggleFreeze(column: string) {
  const current = frozenColumns.value;
  frozenColumns.value = current.includes(column)
    ? current.filter((name) => name !== column)
    : [...current, column];
}

function clearColumnFilters() {
  gridFilters.value = {};
}

function clearGridView() {
  gridFilters.value = {};
  gridSort.value = null;
  frozenColumns.value = [];
}

watch(
  () => preferences.hideResultFilterAndFreeze,
  (hidden) => {
    if (!hidden) return;
    // 筛选框和冻结按钮收起来之后，留着的条件没法再改，直接回到完整结果。
    clearColumnFilters();
    frozenColumns.value = [];
  },
);

/** 在当前视图里重建 Ctrl+F 命中。row 保存源下标，滚动时再换回可视位置。 */
function rebuildFindHits() {
  const q = findQuery.value.trim().toLowerCase();
  if (!q) {
    findHits.value = [];
    findMatchIndex.value = 0;
    return;
  }
  const view = gridView.value;
  const hits: FindHit[] = [];
  for (let i = 0; i < view.rows.length; i++) {
    const row = view.rows[i];
    // 空映射表示没有筛选，可视行号就是源行号。
    const source = view.sourceIndexes.length ? view.sourceIndexes[i] : i;
    if (!row || source == null) continue;
    for (const col of view.columns) {
      if (displayCell(row[col]).toLowerCase().includes(q)) {
        hits.push({ row: source, col });
      }
    }
  }
  findHits.value = hits;
  if (!hits.length) {
    findMatchIndex.value = 0;
    return;
  }
  if (findMatchIndex.value >= hits.length) {
    findMatchIndex.value = 0;
  }
}

function revealFindHit(index: number) {
  const hit = findHits.value[index];
  if (!hit) return;
  findMatchIndex.value = index;
  tableElRef.value?.scrollToRow?.(hit.row);
  onCurrentChange(displayRows.value[hit.row], hit.row);
  selectedCol.value = hit.col;
  resultFocused.value = true;
}

function goFind(delta: number) {
  const n = findHits.value.length;
  if (!n) return;
  const next = (findMatchIndex.value + delta + n) % n;
  revealFindHit(next);
}

function openFind() {
  findVisible.value = true;
  resultFocused.value = true;
  nextTick(() => {
    findInputRef.value?.focus();
    findInputRef.value?.select();
  });
  rebuildFindHits();
  if (findHits.value.length) {
    revealFindHit(findMatchIndex.value);
  }
}

function closeFind() {
  findVisible.value = false;
  findQuery.value = '';
  findHits.value = [];
  findMatchIndex.value = 0;
}

function onFindQueryInput() {
  findMatchIndex.value = 0;
  rebuildFindHits();
  if (findHits.value.length) {
    revealFindHit(0);
  }
}

function onFindInputKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault();
    goFind(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
}

function onDocumentKeydown(e: KeyboardEvent) {
  if (!props.visible) return;

  const isFindShortcut =
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    (e.key === 'f' || e.key === 'F');

  if (isFindShortcut) {
    if (props.activeTab !== 'result') return;
    // SQL 编辑器内的 Ctrl+F 交给 Monaco
    if ((document.activeElement as HTMLElement | null)?.closest?.('.monaco-editor')) {
      return;
    }
    if (!resultFocused.value && !findVisible.value) return;
    e.preventDefault();
    e.stopPropagation();
    openFind();
    return;
  }

  // Ctrl+C：复制当前高亮单元格（编辑中 / 选区文本时不抢）
  const isCopyShortcut =
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    (e.key === 'c' || e.key === 'C');
  if (isCopyShortcut && resultFocused.value && props.activeTab === 'result') {
    const ae = document.activeElement as HTMLElement | null;
    if (
      ae &&
      (ae.tagName === 'INPUT' ||
        ae.tagName === 'TEXTAREA' ||
        ae.isContentEditable ||
        ae.closest?.('.monaco-editor'))
    ) {
      // 交给原生/编辑器
    } else if (window.getSelection()?.toString()) {
      // 划选文本仍走浏览器的 copy 事件。结果表会在那里改写剪贴板，去掉块级格子末尾多出的换行。
    } else if (canCopyCell.value && !editingCell.value) {
      e.preventDefault();
      void onCopyCell();
      return;
    }
  }

  if (!findVisible.value) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
    return;
  }

  if (e.key === 'F3') {
    e.preventDefault();
    goFind(e.shiftKey ? -1 : 1);
  }
}

let resultDocListenersBound = false;
function bindResultDocListeners() {
  if (resultDocListenersBound) return;
  resultDocListenersBound = true;
  document.addEventListener('click', onGlobalClick);
  document.addEventListener('scroll', onGlobalClick, true);
  document.addEventListener('mousedown', onDocumentMouseDown, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
  document.addEventListener('paste', onDocumentPaste, true);
}
function unbindResultDocListeners() {
  if (!resultDocListenersBound) return;
  resultDocListenersBound = false;
  document.removeEventListener('click', onGlobalClick);
  document.removeEventListener('scroll', onGlobalClick, true);
  document.removeEventListener('mousedown', onDocumentMouseDown, true);
  document.removeEventListener('keydown', onDocumentKeydown, true);
  document.removeEventListener('paste', onDocumentPaste, true);
}
onMounted(bindResultDocListeners);
onActivated(bindResultDocListeners);
onDeactivated(unbindResultDocListeners);
onBeforeUnmount(unbindResultDocListeners);

/** 编辑副本和查询结果不是同一批对象。换数组后按行号把当前行指回正在显示的那一行。 */
watch(displayRows, (rows) => {
  if (selectedIndex.value >= rows.length) {
    selectedIndex.value = -1;
    selectedCol.value = null;
  }
  if (selectedIndex.value >= 0) selectedRow.value = rows[selectedIndex.value] || null;
  else if (selectedRow.value && !rows.includes(selectedRow.value)) selectedRow.value = null;
});

watch(
  () => [props.result?.rows, props.result?.columns, editMode.value, gridSort.value, frozenColumns.value, gridFilters.value] as const,
  () => {
    if (findVisible.value) rebuildFindHits();
  },
);

watch(
  () => props.result,
  () => {
    clearGridView();
  },
);

watch(
  () => props.result,
  (result, previous) => {
    if (!expectResultRefresh.value && previous && editMode.value && (dirtyCount.value > 0 || newRowIndexes.value.size || editingCell.value)) {
      putResultDraft(previous, { rows: editRows.value, original: originalRows, dirty: dirtyIndexSet.value,
        added: newRowIndexes.value, editingCell: editingCell.value, editDraft: editDraft.value });
    }
    focusedSet.value = result?.activeSet ?? 0;
    selectedRow.value = null;
    selectedIndex.value = -1;
    selectedCol.value = null;
    selectedRows.value = [];
    tableElRef.value?.clearSelection?.();
    closeCtxMenu();
    closeFind();
    formatDrawer.visible = false;
    if (!sheetSaving.value && !formatSaving.value) formatDrawer.originalRow = null;
    editVisible.value = false;
    editOriginal.value = null;
    editRowIndex.value = -1;
    if (expectResultRefresh.value) {
      expectResultRefresh.value = false;
      if (editMode.value) resetEditCopies();
      else dirtyCount.value = 0;
      return;
    }
    const draft = getResultDraft(result);
    if (draft) {
      editMode.value = true;
      editRows.value = draft.rows; originalRows = draft.original;
      dirtyIndexSet.value = draft.dirty; newRowIndexes.value = draft.added;
      dirtyCount.value = draft.dirty.size;
      editingCell.value = draft.editingCell; editDraft.value = draft.editDraft;
    } else {
      if (editMode.value) resetEditCopies();
      dirtyCount.value = 0;
    }
  },
);
/** 父级重查/关闭前显式确认；切标签则自动保存草稿，不需要打断导航。 */
defineExpose({ confirmLeaveSheet, isSaving: () => sheetSaving.value, hasPendingEdits: () => dirtyCount.value > 0 || newRowIndexes.value.size > 0 || !!editingCell.value });
</script>

<template>
  <div
    v-show="visible"
    ref="panelRef"
    class="result-panel"
    tabindex="-1"
    @mousedown="onPanelMouseDown"
  >
    <div class="result-header">
      <ElTabs
        :model-value="activeTab"
        class="tabs"
        @update:model-value="onSwitchResultTab"
      >
        <ElTabPane :label="resultTabLabel" name="result" />
        <ElTabPane label="Messages" name="messages" />
        <ElTabPane v-if="plan" :label="$tr('执行计划')" name="plan" />
      </ElTabs>
      <div class="header-right">
        <template v-if="activeTab !== 'plan'">
          <ElButton
            v-if="showResultFilterTools && activeTab === 'result'"
            link
            type="primary"
            :disabled="!hasColumnFilter"
            :title="$tr('去掉每一列上的筛选，排序和冻结保留')"
            @click="clearColumnFilters"
          >
            {{ $tr('清除所有筛选项') }}
          </ElButton>
          <span v-if="tableHintText" class="table-hint">
            {{ tableHintText }}
          </span>
          <template v-if="editMode">
            <ElButton
              link
              type="primary"
              :title="addRowTitle"
              :disabled="!canAddRow"
              @click="onAddRow"
            >
              {{ $tr('添加行') }}
            </ElButton>
            <ElButton
              link
              type="primary"
              :disabled="pendingSaveCount <= 0 || executing || sheetSaving"
              :loading="sheetSaving"
              @click="onSaveSheet"
            >
              {{ $tr('保存修改') }}{{ pendingSaveCount > 0 ? ` (${pendingSaveCount})` : '' }}
            </ElButton>
            <ElButton
              link
              :disabled="executing || sheetSaving"
              @click="onExitSheet"
            >
              {{ $tr('退出编辑') }}
            </ElButton>
            <!-- 编辑中「表格编辑」按钮会换成退出，说明图标仍放在这组操作旁边 -->
            <ElTooltip
              v-if="activeTab === 'result'"
              placement="bottom"
              :show-after="200"
              popper-class="sheet-edit-hint-popper"
            >
              <template #content>
                <div class="sheet-edit-hint-popper-body">{{ $tr(sheetEditHint) }}</div>
              </template>
              <span
                class="sheet-edit-hint-icon"
                tabindex="0"
                role="img"
                :aria-label="$tr('表格编辑说明')"
              >i</span>
            </ElTooltip>
          </template>
          <template v-else>
            <ElButton
              v-if="canAlterTable"
              link
              type="primary"
              :title="$tr('打开表设计器：加列、改类型、索引和备注，保存前可以预览语句')"
              @click="emit('alter-table')"
            >
              {{ $tr('改变表') }}
            </ElButton>
            <span class="sheet-edit-entry">
              <ElButton
                link
                type="primary"
                :disabled="!canEnterSheet"
                @click="onEnterSheet"
              >
                {{ $tr('表格编辑') }}
              </ElButton>
              <!-- 表格编辑说明紧挨入口按钮，鼠标移上 i 即可查看原先铺在表下的提示 -->
              <ElTooltip
                v-if="activeTab === 'result'"
                placement="bottom"
                :show-after="200"
                popper-class="sheet-edit-hint-popper"
              >
                <template #content>
                  <div class="sheet-edit-hint-popper-body">{{ $tr(sheetEditHint) }}</div>
                </template>
                <span
                  class="sheet-edit-hint-icon"
                  tabindex="0"
                  role="img"
                  :aria-label="$tr('表格编辑说明')"
                >i</span>
              </ElTooltip>
            </span>
            <ElButton
              link
              type="primary"
              :title="addRowTitle"
              :disabled="!canAddRow"
              @click="onAddRow"
            >
              {{ $tr('添加行') }}
            </ElButton>
          </template>
          <ElDropdown
            trigger="click"
            :disabled="!canCopyRows || executing"
            @command="onCopyCommand"
          >
            <ElButton link type="primary" :disabled="!canCopyRows || executing">
              {{ $tr('复制') }}
            </ElButton>
            <template #dropdown>
              <ElDropdownMenu>
                <ElDropdownItem command="all">{{ $tr('复制所有行到剪切板') }}</ElDropdownItem>
                <ElDropdownItem command="selected">{{ $tr('复制选定行到剪切板') }}</ElDropdownItem>
              </ElDropdownMenu>
            </template>
          </ElDropdown>
          <ElDropdown
            trigger="click"
            :disabled="!canExport || executing"
            @command="onExportCommand"
          >
            <ElButton
              link
              type="primary"
              :loading="exporting"
              :disabled="!canExport || executing"
            >
              {{ $tr('导出') }}
            </ElButton>
            <template #dropdown>
              <ElDropdownMenu>
                <ElDropdownItem command="excel">{{ $tr('导出 Excel') }}</ElDropdownItem>
                <ElDropdownItem command="sql">{{ $tr('导出 SQL') }}</ElDropdownItem>
              </ElDropdownMenu>
            </template>
          </ElDropdown>
        </template>
        <ElButton link type="primary" @click="onHidePanel">{{ $tr('隐藏') }}</ElButton>
      </div>
    </div>
    <div
      v-loading="(executing || sheetSaving) && activeTab !== 'plan'"
      class="result-body"
    >
      <!-- Ctrl+F 查找条（结果区聚焦时可用） -->
      <div v-if="activeTab === 'result' && findVisible" class="find-bar">
        <input
          ref="findInputRef"
          v-model="findQuery"
          class="find-input"
          type="text"
          :placeholder="$tr('在结果中查找')"
          @input="onFindQueryInput"
          @keydown="onFindInputKeydown"
        />
        <span class="find-count">{{ findStatusText }}</span>
        <ElButton
          link
          size="small"
          :disabled="!findHits.length"
          :title="$tr('上一个 (Shift+Enter)')"
          @click="goFind(-1)"
        >
          ↑
        </ElButton>
        <ElButton
          link
          size="small"
          :disabled="!findHits.length"
          :title="$tr('下一个 (Enter)')"
          @click="goFind(1)"
        >
          ↓
        </ElButton>
        <ElButton link size="small" :title="$tr('关闭 (Esc)')" @click="closeFind">
          ×
        </ElButton>
      </div>
      <template v-if="activeTab === 'result' && resultSets.length > 1">
        <div class="result-stack">
          <section
            v-for="(set, index) in resultSets"
            :key="`${set.index}-${index}`"
            class="result-set"
            :class="{ active: index === focusedSet }"
            @mousedown="focusResultSet(index)"
          >
            <header class="result-set-head">
              <span class="result-set-index">#{{ set.index || index + 1 }}</span>
              <span class="result-set-kind">{{ $tr(set.kind === 'dml' ? 'DML' : set.kind === 'ddl' ? 'DDL' : set.kind === 'skip' ? '未执行' : set.kind === 'session' ? '会话' : set.kind === 'script' ? '预处理' : set.kind === 'block' ? '程序块' : '查询') }}</span>
              <span class="result-set-sql" :title="set.sql">{{ previewSql(set.sql) }}</span>
              <span v-if="set.kind === 'skip' || set.error === '未执行'" class="result-set-meta">{{ $tr('未执行') }}</span>
              <span v-else-if="set.success && set.columns.length" class="result-set-meta">
                {{ set.rowCount ?? set.rows.length }} {{ $tr('行') }}
              </span>
              <span v-else-if="set.success" class="result-set-meta">OK</span>
              <span v-else class="result-set-meta is-error">{{ $tr('失败') }}</span>
              <span v-if="set.truncated" class="result-set-meta is-error" :title="set.message">{{ $tr('已截断') }}</span>
              <span v-if="set.elapsedMs != null" class="result-set-meta">{{ set.elapsedMs }} ms</span>
            </header>
            <div
              v-if="set.columns.length"
              class="stack-table"
              :class="{ 'is-focused': index === focusedSet }"
            >
              <VirtualResultTable
                v-if="index === focusedSet"
                :ref="bindFocusedTable"
                :rows="gridView.rows"
                :columns="gridView.columns"
                :source-indexes="gridView.sourceIndexes"
                :measure-rows="displayRows"
                :persist-key="result"
                :persist-slot="focusedSet"
                grid-tools
                :show-filter-tools="showResultFilterTools"
                :sort="gridSort"
                :filters="gridFilters"
                :frozen-columns="frozenColumns"
                @sort-column="onSortColumn"
                @set-filter="onSetColumnFilter"
                @toggle-freeze="onToggleFreeze"
                :empty-text="$tr('查询成功，无数据')"
                :edit-mode="editMode"
                :editing-cell="editingCell"
                :edit-draft="editDraft"
                :dirty-indexes="dirtyIndexSet"
                :new-indexes="newRowIndexes"
                :format-cell="displayCell"
                :is-null-cell="isNullCell"
                :find-match-keys="findMatchKeys"
                :find-active-key="findActiveKey"
                :active-cell-key="activeCellKey"
                @current-change="onCurrentChange"
                @selection-change="onSelectionChange"
                @cell-activate="onCellActivate"
                @row-contextmenu="onRowContextMenu"
                @cell-click="startEditCell"
                @update:edit-draft="editDraft = $event"
                @cell-blur="onCellBlur"
                @cell-keydown="onCellEditorKeydown"
                @edit-offscreen="commitEditingCell"
              />
              <VirtualResultTable
                v-else
                :rows="set.rows"
                :columns="set.columns"
                :persist-key="result"
                :persist-slot="index"
                :empty-text="$tr('查询成功，无数据')"
                :format-cell="displayCell"
                :is-null-cell="isNullCell"
              />
            </div>
            <pre v-else class="stack-msg" :class="{ 'is-error': !!set.error }">{{ set.error || set.message || '执行完成' }}</pre>
          </section>
        </div>
      </template>
      <template v-else-if="activeTab === 'result'">
        <div v-if="result?.columns?.length" class="table-fill">
          <VirtualResultTable
            ref="tableElRef"
            :rows="gridView.rows"
            :columns="gridView.columns"
            :source-indexes="gridView.sourceIndexes"
            :measure-rows="displayRows"
            :persist-key="result"
            :persist-slot="0"
            grid-tools
            :show-filter-tools="showResultFilterTools"
            :sort="gridSort"
            :filters="gridFilters"
            :frozen-columns="frozenColumns"
            @sort-column="onSortColumn"
            @set-filter="onSetColumnFilter"
            @toggle-freeze="onToggleFreeze"
            :empty-text="$tr('查询成功，无数据')"
            :edit-mode="editMode"
            :editing-cell="editingCell"
            :edit-draft="editDraft"
            :dirty-indexes="dirtyIndexSet"
            :new-indexes="newRowIndexes"
            :format-cell="displayCell"
            :is-null-cell="isNullCell"
            :find-match-keys="findMatchKeys"
            :find-active-key="findActiveKey"
            :active-cell-key="activeCellKey"
            @current-change="onCurrentChange"
            @selection-change="onSelectionChange"
            @cell-activate="onCellActivate"
            @row-contextmenu="onRowContextMenu"
            @cell-click="startEditCell"
            @update:edit-draft="editDraft = $event"
            @cell-blur="onCellBlur"
            @cell-keydown="onCellEditorKeydown"
            @edit-offscreen="commitEditingCell"
          />
        </div>
        <div v-else class="empty">{{ $tr('暂无结果') }}</div>
      </template>
      <template v-if="activeTab === 'messages'">
        <pre class="messages">{{ messagesText }}</pre>
        <div v-if="failedResultSet || result?.error" class="ai-fix">
          <ElButton
            size="small"
            type="primary"
            @click="
              emit('askAiFix', {
                sql: failedResultSet?.sql || result?.sourceSql || '',
                error: failedResultSet?.error || result?.error || messagesText,
              })
            "
          >
            {{ $tr(policyError ? '问 AI 怎么处理' : '让 AI 修复') }}
          </ElButton>
        </div>
      </template>
      <ExplainPlanPanel
        v-if="activeTab === 'plan'"
        :state="plan ?? null"
        :can-analyze="canAnalyze"
        :prod="prod"
        :ai-enabled="aiEnabled"
        @rerun="(o) => emit('explain-rerun', o)"
        @ask-ai="emit('ask-ai-optimize')"
      />
    </div>

    <div
      v-if="activeTab === 'result' && result?.columns?.length"
      class="result-status"
    >
      <span>{{ $tr('共') }} {{ statusRowCount }} {{ $tr('行') }}</span>
      <span v-if="hasColumnFilter">
        · {{ $tr('筛选后') }} {{ gridView.rows.length }} {{ $tr('行') }}
      </span>
      <ElButton v-if="hasColumnFilter || gridSort || frozenColumns.length" link type="primary" @click="clearGridView">
        {{ $tr('清除筛选排序') }}
      </ElButton>
      <span v-if="selectedIndex >= 0">
        · {{ $tr('当前第') }} {{ selectedIndex + 1 }} {{ $tr('行') }}
      </span>
      <span v-if="selectedCol">
        · {{ $tr('列') }} {{ selectedCol }}
      </span>
      <span v-if="selectedRows.length">
        · {{ $tr('已选') }} {{ selectedRows.length }} {{ $tr('行') }}
      </span>
      <span
        v-if="result?.elapsedMs != null && !Number.isNaN(result.elapsedMs)"
        class="status-time"
      >
        · {{ $tr('服务端查询耗时') }}: {{ result.elapsedMs }} ms
      </span>
      <span
        v-if="
          result?.clientElapsedMs != null && !Number.isNaN(result.clientElapsedMs)
        "
        class="status-time"
      >
        · {{ $tr('响应到前台耗时') }}: {{ result.clientElapsedMs }} ms
      </span>
    </div>

    <Teleport to="body">
      <div
        v-show="ctxMenu.visible"
        ref="ctxMenuRef"
        class="result-ctx-menu"
        :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }"
        @click.stop
        @mousedown.stop
        @contextmenu.prevent
      >
        <div
          class="item"
          :class="{ disabled: !canCopyCell }"
          @click="canCopyCell && onCopyCell()"
        >
          {{ $tr('复制单元格') }}
        </div>
        <div class="item" :class="{ disabled: !canMutate }" @click="canMutate && onEdit()">
          {{ $tr('修改…') }}
        </div>
        <div
          class="item"
          :class="{ disabled: !canCopyCell }"
          @click="canCopyCell && onFormatDisplay()"
        >
          {{ $tr('格式化显示') }}
        </div>
        <div class="divider" />
        <div class="item" :class="{ disabled: !canCopyRows }" @click="canCopyRows && onCopyAllRows()">
          {{ $tr('复制所有行到剪切板') }}
        </div>
        <div
          class="item"
          :class="{ disabled: !canCopyRows }"
          @click="canCopyRows && onCopySelectedRows()"
        >
          {{ $tr('复制选定行到剪切板') }}
        </div>
        <div class="divider" />
        <div class="item" :class="{ disabled: !canCopyInsert }" @click="canCopyInsert && onCopyInsert()">
          {{ $tr('拷贝 INSERT 语句') }}
        </div>
        <div class="item" :class="{ disabled: !canMutate }" @click="canMutate && onCopyUpdate()">
          {{ $tr('拷贝 UPDATE 语句') }}
        </div>
        <div class="divider" />
        <div
          class="item"
          :class="{ disabled: !canDuplicateRow }"
          :title="$tr('把当前行复制到底部，作为新行编辑后保存')"
          @click="canDuplicateRow && onDuplicateRow()"
        >
          {{ $tr('复制行') }}
        </div>
        <div class="item danger" :class="{ disabled: !canDeleteRow }" @click="canDeleteRow && onDelete()">
          {{ $tr(deleteMenuLabel) }}
        </div>
      </div>
    </Teleport>

    <CellContentDrawer
      v-model="formatDrawer.visible"
      :column-name="formatDrawer.col"
      :raw-text="formatDrawer.rawText"
      :saving="formatSaving || sheetSaving"
      @save="onSaveFormattedCell"
    />

    <ElDialog
      v-model="editVisible"
      :title="
        isJoinQuery
          ? '修改行（联表按各表主键更新）'
          : pkLocated
            ? '修改行（按主键更新）'
            : '修改行（按查询字段更新）'
      "
      width="860px"
      destroy-on-close
      append-to-body
      class="result-edit-dialog"
      :close-on-click-modal="!sheetSaving"
      :close-on-press-escape="!sheetSaving"
      :show-close="!sheetSaving"
    >
      <p v-if="isJoinQuery" class="pk-hint">
        {{ $tr('联表只能按各表主键定位。改哪张表，结果里就要带上该表主键；同名 id 请写成 别名.id。') }}
      </p>
      <p v-else-if="pkLocated" class="pk-hint">
        {{ $tr('WHERE 使用主键：') }}{{ pkInResult.join(', ') }}
      </p>
      <p v-else class="pk-hint">
        {{ $tr('将按本次查询的全部字段旧值定位原行。保存前会先核对每一行匹配条数，匹配到多条就取消，不会修改数据。') }}
      </p>
      <ElForm :label-width="editLabelWidth" class="edit-form">
        <ElFormItem v-for="col in columns" :key="col" :label="col">
          <ElInput
            :model-value="
              editForm[col] === null || editForm[col] === undefined
                ? ''
                : editFieldText(editForm[col])
            "
            type="textarea"
            :disabled="sheetSaving"
            :autosize="{ minRows: 1, maxRows: 4 }"
            :placeholder="
              editOriginal &&
              (editOriginal[col] === null || editOriginal[col] === undefined)
                ? 'NULL（清空仍为 NULL）'
                : '留空表示空字符串'
            "
            @update:model-value="(v: string) => onEditField(col, v)"
          />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton :disabled="sheetSaving" @click="editVisible = false">{{ $tr('取消') }}</ElButton>
        <ElButton type="primary" :loading="sheetSaving" :disabled="sheetSaving" @click="onSaveEdit">{{ $tr('保存') }}</ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.result-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  border-top: 1px solid var(--el-border-color);
  background: var(--el-bg-color);
}
.result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.header-right {
  display: flex;
  gap: 12px;
  align-items: center;
}
.table-hint {
  font-size: var(--vc-ui-font-size-sm, 12px);
  color: var(--el-text-color-secondary);
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 表格编辑按钮和说明图标收成一组，避免被工具栏 12px 间距拉开 */
.sheet-edit-entry {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.sheet-edit-hint-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--el-text-color-secondary);
  border-radius: 50%;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  font-style: italic;
  font-weight: 600;
  line-height: 1;
  cursor: help;
  user-select: none;
}
.sheet-edit-hint-icon:hover,
.sheet-edit-hint-icon:focus-visible {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  outline: none;
}
.pk-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.pk-hint.warn {
  color: var(--el-color-warning);
}
.ai-fix {
  padding: 0 12px 8px;
}
.tabs {
  flex: 1;
}
.tabs :deep(.el-tabs__header) {
  margin: 0;
}
.result-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.table-fill {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.table-fill > * {
  flex: 1;
  min-height: 0;
}
.find-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-lighter);
}
.find-input {
  flex: 1;
  min-width: 120px;
  max-width: 360px;
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  color: var(--el-text-color-primary);
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  outline: none;
}
.find-input:focus {
  border-color: var(--el-color-primary);
}
.find-count {
  min-width: 52px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}
.result-status {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-lighter);
  user-select: none;
}
.empty {
  padding: 16px;
  color: var(--el-text-color-secondary);
}
.result-stack {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px;
}
.result-set {
  flex: none;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  overflow: hidden;
  background: var(--el-bg-color);
}
.result-set.active {
  border-color: var(--el-color-primary);
}
.result-set-head {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  font-size: 12px;
  background: var(--el-fill-color-light);
  cursor: pointer;
}
.result-set-index,
.result-set-kind {
  flex: none;
  color: var(--el-text-color-secondary);
}
.result-set-sql {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.result-set-meta {
  flex: none;
  color: var(--el-text-color-secondary);
}
.result-set-meta.is-error,
.stack-msg.is-error {
  color: var(--el-color-danger);
}
.stack-table {
  display: flex;
  flex-direction: column;
  height: 220px;
}
.stack-table.is-focused {
  height: 280px;
}
.stack-table > * {
  flex: 1;
  min-height: 0;
}
.stack-msg {
  margin: 0;
  padding: 8px 10px;
  font-size: 12px;
  white-space: pre-wrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.messages {
  margin: 0;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  font-size: var(--vc-ui-font-size, 13px);
  white-space: pre-wrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.edit-form {
  max-height: 55vh;
  overflow: auto;
  padding-right: 8px;
}
/* 长列名允许换行，避免被固定 label 宽度裁切 */
.edit-form :deep(.el-form-item__label) {
  height: auto;
  line-height: 1.35;
  white-space: normal;
  word-break: break-all;
  align-items: flex-start;
  padding-top: 6px;
}
</style>

<style>
.result-ctx-menu {
  position: fixed;
  z-index: 4000;
  min-width: 180px;
  padding: 4px 0;
  background: var(--el-bg-color-overlay);
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  box-shadow: var(--el-box-shadow-light);
  color: var(--el-text-color-primary);
  font-size: var(--vc-ui-font-size, 13px);
}
.result-ctx-menu .item {
  padding: 8px 14px;
  cursor: pointer;
  white-space: nowrap;
}
.result-ctx-menu .item:hover:not(.disabled) {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
.result-ctx-menu .item.danger:hover:not(.disabled) {
  color: var(--el-color-danger);
}
.result-ctx-menu .item.disabled {
  color: var(--el-text-color-disabled);
  cursor: not-allowed;
}
.result-ctx-menu .divider {
  height: 1px;
  margin: 4px 0;
  background: var(--el-border-color-lighter);
}
</style>

<style>
/* 说明气泡挂到 body，宽度放开以便完整显示原先铺在表下的长提示 */
.sheet-edit-hint-popper {
  max-width: 420px;
}
.sheet-edit-hint-popper-body {
  line-height: 1.5;
  white-space: normal;
}
</style>
