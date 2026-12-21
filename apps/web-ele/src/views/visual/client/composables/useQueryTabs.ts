/**
 * 每个连接下的查询编辑器 Tab（最多 MAX_TABS 个）
 * 状态按 connectionId 隔离，切换连接不丢草稿 SQL / 结果。
 * 支持会话快照读写（localStorage 持久化，不含结果集行数据）。
 *
 * @author yanch
 */
import { computed, reactive } from 'vue';

import type { ExplainPlanState } from '../utils/explainPlan';

import { visualClientConfig } from '../config';
import { notifyClientSessionChange } from './clientSessionNotify';

/** 分步执行里的一条语句结果。查询带表格，DML/DDL 只有说明。 */
export interface QueryResultSet {
  /** 会话命名空间无法证明时禁止回写。 */
  readOnlyReason?: string;
  /** 产生结果的连接配置身份。 */
  sourceConnectionFingerprint?: string;
  /** 分步执行 USE 后本条结果实际所属实例。 */
  sourceInstanceName?: string;
  index: number;
  sql: string;
  /** query / dml / ddl */
  kind?: string;
  success: boolean;
  columns: string[];
  columnTables?: string[];
  columnMetadata?: { label: string; sourceLabel?: string; table?: string; schema?: string; catalog?: string; name: string; jdbcType: number; typeName: string; precision: number; scale: number }[];
  rows: Record<string, any>[];
  rowCount: number;
  affectedRows?: number;
  elapsedMs?: number;
  message?: string;
  error?: string;
  /** 本条结果因分步执行总量上限（行数/字节）被截断 */
  truncated?: boolean;
}

export interface QueryResultState {
  /** 服务端判定的只读原因。 */
  readOnlyReason?: string;
  /** 旧结果不能跟随同 ID 的连接配置换主机。 */
  sourceConnectionFingerprint?: string;
  /** 结果产生时的实例；结果回写不跟随编辑器后续切库。 */
  sourceInstanceName?: string;
  columns: string[];
  /** 与 columns 等长：JDBC 表名，联表编辑用来把列归属到表 */
  columnTables?: string[];
  columnMetadata?: { label: string; sourceLabel?: string; table?: string; schema?: string; catalog?: string; name: string; jdbcType: number; typeName: string; precision: number; scale: number }[];
  rows: Record<string, any>[];
  rowCount: number;
  /** 服务端 SQL 执行耗时（ms） */
  elapsedMs?: number;
  /** 请求发出到响应到达前台的端到端耗时（ms） */
  clientElapsedMs?: number;
  message?: string;
  error?: string;
  /** 产生该结果的 SQL，用于解析目标表。多结果时对应当前聚焦的那一条 */
  sourceSql?: string;
  /** 选中多条 SQL 分步执行后的全部结果；只有一条时不填 */
  sets?: QueryResultSet[];
  /** sets 里当前聚焦的下标，导出和表格编辑都跟着它 */
  activeSet?: number;
}

export interface QueryTab {
  id: string;
  title: string;
  sql: string;
  resultVisible: boolean;
  resultTab: 'messages' | 'plan' | 'result';
  executing: boolean;
  result: QueryResultState | null;
  /** 最近一次执行计划（不持久化） */
  plan?: ExplainPlanState | null;
  /** 当前编辑器所属数据库/Schema（因库类型含义不同） */
  instanceName?: string;
  /** PG/Oracle 族当前 Schema/Owner；MySQL 族留空。 */
  schemaName?: string;
  /** 已关联的保存查询 ID（有则 Ctrl+S 可覆盖更新） */
  savedQueryId?: number | string;
  /**
   * 最近一次从库加载 / 保存成功时的 SQL。
   * 有 savedQueryId 且 sql !== savedSqlBaseline 时视为未保存修改。
   */
  savedSqlBaseline?: string;
  /**
   * 一次性页签（双击表 / 视图 / 存储过程等打开）。
   * 关闭时不提示未保存；用户另存为查询后会清除该标记。
   */
  ephemeral?: boolean;
  /** 打开表（F11 / 双击 / 右键）时记下的表名，未保存时定位按钮用它回到左侧树。 */
  openedTableName?: string;
  /** 打开表时的 schema/owner；MySQL 族通常为空。 */
  openedSchemaName?: string;
}

/** 可序列化的编辑器 Tab（不含 rows / executing） */
export interface PersistedQueryTab {
  id: string;
  title: string;
  sql: string;
  resultVisible: boolean;
  /** 执行计划不持久化，恢复时 plan 页签回到结果页 */
  resultTab: 'messages' | 'result';
  instanceName?: string;
  schemaName?: string;
  savedQueryId?: number | string;
  savedSqlBaseline?: string;
  ephemeral?: boolean;
  openedTableName?: string;
  openedSchemaName?: string;
}

/**
 * 编辑器仍要保住的查询页签。
 * 范围是当前所有已打开连接，不是只留正在看的那一个：
 * 切到连接 B 再回到 A 时，A 的 Monaco Model、滚动位置和撤销栈都还在。
 * 已经关掉的连接不计入，对应 Model 可以被释放。
 */
export function collectAliveEditorTabIds(
  openSessionIds: Array<number | string>,
  tabsByConnection: Record<string, Array<{ id: string } | null | undefined>>,
): string[] {
  const ids: string[] = [];
  for (const sessionId of openSessionIds) {
    const list = tabsByConnection[String(sessionId)];
    if (!list) continue;
    for (const tab of list) {
      if (tab?.id) ids.push(tab.id);
    }
  }
  return ids;
}

/** 未保存的新查询有内容，或已保存查询相对保存基线有改动。一次性页签永不视为脏。 */
export function isQueryTabDirty(tab: QueryTab | null | undefined): boolean {
  if (!tab) return false;
  // 双击对象打开的临时页签：关闭直接丢弃，不弹未保存
  if (tab.ephemeral) return false;
  if (tab.savedQueryId == null) return !!tab.sql?.trim();
  const baseline =
    tab.savedSqlBaseline != null ? tab.savedSqlBaseline : tab.sql;
  return tab.sql !== baseline;
}

/** 每个连接最多 SQL 编辑器数（来自配置文件） */
const MAX_TABS = visualClientConfig.maxSqlEditorsPerConnection;

/** key = connectionId */
const tabsByConnection = reactive<Record<string, QueryTab[]>>({});
const activeTabByConnection = reactive<Record<string, string>>({});

let seq = 1;

function connKey(connectionId: number | string) {
  return String(connectionId);
}

function createTab(
  title?: string,
  sql = '',
  instanceName?: string,
  savedQueryId?: number | string,
  schemaName?: string,
  ephemeral?: boolean,
): QueryTab {
  const id = `q-${Date.now()}-${seq++}`;
  return {
    id,
    title: title || `Query ${seq}`,
    sql,
    resultVisible: false,
    resultTab: 'result',
    executing: false,
    result: null,
    instanceName,
    schemaName,
    savedQueryId,
    // 从已保存查询打开时，基线=当前内容（干净）
    savedSqlBaseline: savedQueryId != null ? sql : undefined,
    ephemeral: ephemeral || undefined,
  };
}

/** 确保连接至少有一个查询 Tab */
function ensureTabs(connectionId: number | string) {
  const key = connKey(connectionId);
  if (!tabsByConnection[key] || tabsByConnection[key]!.length === 0) {
    const tab = createTab('Query 1');
    tabsByConnection[key] = [tab];
    activeTabByConnection[key] = tab.id;
  }
  return tabsByConnection[key]!;
}

/** 供 localStorage 快照：原始模块状态 */
export function getQueryTabsSnapshot() {
  return {
    tabsByConnection: { ...tabsByConnection } as Record<string, QueryTab[]>,
    activeTabByConnection: { ...activeTabByConnection } as Record<
      string,
      string
    >,
  };
}

/**
 * 回放持久化的 Tab 状态。校验已在 persist 层完成；此处再清执行态/结果集。
 * @author yanch
 */
export function applyQueryTabsSnapshot(data: {
  tabsByConnection: Record<string, PersistedQueryTab[]>;
  activeTabByConnection: Record<string, string>;
}) {
  // 先清空，避免残留脏 key
  for (const k of Object.keys(tabsByConnection)) {
    delete tabsByConnection[k];
  }
  for (const k of Object.keys(activeTabByConnection)) {
    delete activeTabByConnection[k];
  }

  for (const [key, list] of Object.entries(data.tabsByConnection || {})) {
    replaceConnectionTabs(key, list, data.activeTabByConnection?.[key]);
  }
}

/**
 * 仅替换某个连接下的查询 Tab（用于「本连接导入」），不影响其它连接。
 */
export function replaceConnectionTabs(
  connectionId: number | string,
  list: PersistedQueryTab[],
  activeTabId?: string,
) {
  const key = connKey(connectionId);
  const tabs: QueryTab[] = (list || [])
    .slice(0, MAX_TABS)
    .map((t): QueryTab => {
      const sql = t.sql || '';
      const savedQueryId = t.savedQueryId;
      const savedSqlBaseline =
        t.savedSqlBaseline != null
          ? t.savedSqlBaseline
          : savedQueryId != null
            ? sql
            : undefined;
      return {
        id: t.id || `q-${Date.now()}-${seq++}`,
        title: t.title || 'Query',
        sql,
        resultVisible: !!t.resultVisible,
        resultTab: t.resultTab === 'messages' ? 'messages' : 'result',
        executing: false,
        result: null,
        instanceName: t.instanceName,
        schemaName: t.schemaName,
        savedQueryId,
        savedSqlBaseline,
        ephemeral: t.ephemeral || undefined,
        openedTableName: t.openedTableName,
        openedSchemaName: t.openedSchemaName,
      };
    })
    .filter((t) => !!t.id);

  if (tabs.length === 0) {
    const fallback = createTab('Query 1');
    tabsByConnection[key] = [fallback];
    activeTabByConnection[key] = fallback.id;
    notifyClientSessionChange();
    return;
  }

  tabsByConnection[key] = tabs;
  activeTabByConnection[key] =
    activeTabId && tabs.some((x) => x.id === activeTabId)
      ? activeTabId
      : tabs[0]!.id;
  notifyClientSessionChange();
}

export function useQueryTabs(connectionId: () => number | string | null) {
  const tabs = computed(() => {
    const id = connectionId();
    if (id == null) return [] as QueryTab[];
    return ensureTabs(id);
  });

  const activeTabId = computed({
    get() {
      const id = connectionId();
      if (id == null) return '';
      ensureTabs(id);
      return activeTabByConnection[connKey(id)] || '';
    },
    set(val: string) {
      const id = connectionId();
      if (id == null) return;
      activeTabByConnection[connKey(id)] = val;
      notifyClientSessionChange();
    },
  });

  const activeTab = computed(
    () => tabs.value.find((t) => t.id === activeTabId.value) ?? null,
  );

  function addTab(opts?: {
    title?: string;
    sql?: string;
    instanceName?: string;
    schemaName?: string;
    savedQueryId?: number | string;
    /** 一次性页签：关闭不提示未保存 */
    ephemeral?: boolean;
    activate?: boolean;
  }) {
    const id = connectionId();
    if (id == null) return null;
    const list = ensureTabs(id);

    // 若已有同 savedQueryId 的 Tab，直接激活；用库中最新内容覆盖并重置基线
    if (opts?.savedQueryId != null) {
      const exist = list.find(
        (t) => String(t.savedQueryId) === String(opts.savedQueryId),
      );
      if (exist) {
        if (opts?.activate !== false) {
          activeTabByConnection[connKey(id)] = exist.id;
        }
        // 已打开查询可能有未保存草稿；重复打开只激活，不能覆盖编辑内容。
        exist.title = opts.title || exist.title;
        exist.instanceName = opts.instanceName || exist.instanceName;
        exist.schemaName = opts.schemaName || exist.schemaName;
        // 已保存查询不是一次性页签
        exist.ephemeral = undefined;
        notifyClientSessionChange();
        return exist;
      }
    }
    if (list.length >= MAX_TABS) return null;
    const tab = createTab(
      opts?.title,
      opts?.sql || '',
      opts?.instanceName,
      opts?.savedQueryId,
      opts?.schemaName,
      opts?.ephemeral,
    );
    list.push(tab);
    if (opts?.activate !== false) {
      activeTabByConnection[connKey(id)] = tab.id;
    }
    notifyClientSessionChange();
    return tab;
  }

  function closeTab(tabId: string) {
    const id = connectionId();
    if (id == null) return;
    const key = connKey(id);
    const list = tabsByConnection[key];
    if (!list) return;
    const idx = list.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    list.splice(idx, 1);
    if (list.length === 0) {
      const tab = createTab('Query 1');
      list.push(tab);
      activeTabByConnection[key] = tab.id;
      notifyClientSessionChange();
      return;
    }
    if (activeTabByConnection[key] === tabId) {
      activeTabByConnection[key] = list[Math.max(0, idx - 1)]!.id;
    }
    notifyClientSessionChange();
  }

  /** 关闭当前连接下全部查询页签，并保留一个空白 Query */
  function closeAllTabs() {
    const id = connectionId();
    if (id == null) return;
    const key = connKey(id);
    const tab = createTab('Query 1');
    tabsByConnection[key] = [tab];
    activeTabByConnection[key] = tab.id;
    notifyClientSessionChange();
  }

  /** 关闭除 keepTabId 外的其它查询页签 */
  function closeOtherTabs(keepTabId: string) {
    const id = connectionId();
    if (id == null) return;
    const key = connKey(id);
    const list = tabsByConnection[key];
    if (!list || list.length <= 1) return;
    const keep = list.find((t) => t.id === keepTabId);
    if (!keep) return;
    tabsByConnection[key] = [keep];
    activeTabByConnection[key] = keep.id;
    notifyClientSessionChange();
  }


  /** 拖拽排序：将 fromId 移动到 toId 之前（toId 为空则移到末尾） */
  function reorderTabs(fromId: string, toId?: string | null) {
    const id = connectionId();
    if (id == null) return;
    const key = connKey(id);
    const list = tabsByConnection[key];
    if (!list || fromId === toId) return;
    const fromIdx = list.findIndex((t) => t.id === fromId);
    if (fromIdx < 0) return;
    const [item] = list.splice(fromIdx, 1);
    if (!item) return;
    let toIdx = toId ? list.findIndex((t) => t.id === toId) : list.length;
    if (toIdx < 0) toIdx = list.length;
    list.splice(toIdx, 0, item);
    notifyClientSessionChange();
  }

  function openSqlInNewTab(
    sql: string,
    title?: string,
    instanceName?: string,
    savedQueryId?: number | string,
    schemaName?: string,
    ephemeral?: boolean,
  ) {
    return addTab({
      title,
      sql,
      instanceName,
      savedQueryId,
      schemaName,
      ephemeral,
      activate: true,
    });
  }

  return {
    MAX_TABS,
    tabs,
    activeTabId,
    activeTab,
    addTab,
    closeTab,
    closeAllTabs,
    closeOtherTabs,
    reorderTabs,
    openSqlInNewTab,
    /** 保存成功后调用：把当前 SQL 记为已同步基线，并退出一次性态 */
    markTabSaved(tab: QueryTab, submittedSql = tab.sql) {
      tab.savedSqlBaseline = submittedSql;
      tab.ephemeral = undefined;
      notifyClientSessionChange();
    },
  };
}
