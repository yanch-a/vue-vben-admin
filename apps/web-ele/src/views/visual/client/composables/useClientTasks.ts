/**
 * 客户端后台任务：跨主机复制 + SQL 脚本 + 结构文档 + 整库备份。
 * 进行中写入 localStorage，刷新后角标还能显示；服务端 Redis 是权威源。
 * 有进行中就轮询：面板打开 5 秒一次，收起后台 20 秒一次。
 * 刚提交的任务会立刻拉一次详情，避免等第一个 interval。
 * 已完成只展示近 7 天。
 * @author yanch
 */
import { useUserStore } from '@vben/stores';
import { computed, effectScope, ref, watch } from 'vue';

import {
  cancelSchemaDocTask,
  schemaDocTask,
  schemaDocTaskList,
} from '#/api/ai/schemaDoc';
import {
  cancelDbCopyTask,
  type DbCopyTaskVO,
  getDbCopyTask,
  listDbCopyTasks,
} from '#/api/visual/dbCopy';
import {
  cancelSqlScriptTask,
  getSqlScriptTask,
  listSqlScriptTasks,
  type SqlScriptTaskVO,
} from '#/api/visual/sqlScript';
import {
  cancelDbBackupTask,
  type DbBackupTaskVO,
  getDbBackupTask,
  listDbBackupTasks,
} from '#/api/visual/dbBackup';
import { getDesktopScopedStorageKey } from '#/desktop/runtime';
import { backupFormat, taskPercent } from './clientTaskDisplay';

export type ClientTaskKind =
  | 'COPY'
  | 'DB_BACKUP'
  | 'SCHEMA_ANALYZE'
  | 'SCHEMA_GENERATE'
  | 'SCHEMA_INIT'
  | 'SQL_SCRIPT';
export type ClientTaskSource = 'copy' | 'dbBackup' | 'schema' | 'sqlScript';

export interface ClientTask {
  engine?: string;
  phase?: string;
  cancelRequested?: boolean;
  copiedRows?: number;
  /** 旧任务可能仍带有全部表的计划行数 */
  plannedRows?: number;
  /** 已复制或已导出的行数，含当前表尚未结束的部分 */
  progressRows?: number;
  /** 服务端按表等分算出的进度 */
  progressPercent?: number;
  currentTableTotal?: number;
  currentTableInFlight?: boolean;
  id: string;
  source: ClientTaskSource;
  kind: ClientTaskKind;
  title: string;
  subtitle: string;
  status: string;
  total: number;
  done: number;
  current?: string;
  currentRows?: number;
  message?: string;
  /** 官方客户端最近日志 */
  logTail?: string;
  createTime: number;
  updateTime?: number;
  elapsedMs?: number;
  /** 整库备份完成后的下载名 */
  fileName?: string;
  fileSize?: number;
  zipped?: boolean;
  downloadReady?: boolean;
  errors: string[];
  /** 后端错误总数（列表可能截断 errors） */
  errorTotal?: number;
}

// 任务 ID 属于具体后台，Electron 切换服务端后不能继续轮询旧任务。
let taskOwner = '';
let ownerGeneration = 0;
function cacheKey() { return getDesktopScopedStorageKey(`vc:client-running-tasks:u:${taskOwner}`); }
/** 面板可见时的轮询间隔 */
const POLL_VISIBLE_MS = 5_000;
/** 面板收起后后台继续刷，间隔放宽 */
const POLL_HIDDEN_MS = 20_000;
const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const tasks = ref<ClientTask[]>([]);
const panelVisible = ref(false);
const activeTab = ref<'done' | 'running'>('running');
const polling = ref(false);
const refreshing = ref(false);
let timer: null | ReturnType<typeof setInterval> = null;
/** 当前 timer 用的间隔，切换可见/后台时要重建 */
let timerMs = 0;
/** 脱离页面组件作用域，路由卸载后监听不会失效；模块生命周期内只创建一次。 */
const panelWatchScope = effectScope(true);
let panelWatchBound = false;

/** 后端可能给字符串，复制任务枚举序列化偶发成对象 */
function normalizeStatus(status: unknown): string {
  if (status == null) return '';
  if (typeof status === 'object') {
    const o = status as { name?: string; status?: string };
    return String(o.name || o.status || '').toUpperCase();
  }
  return String(status).toUpperCase();
}

function isActive(status?: unknown) {
  const s = normalizeStatus(status);
  return s === 'PENDING' || s === 'RUNNING';
}

function unwrapList(res: any): any[] {
  const data = res?.data ?? res;
  return Array.isArray(data) ? data : [];
}

function unwrapOne(res: any): any | null {
  const data = res?.data ?? res;
  return data && (data.taskId || data.id) ? data : null;
}

function schemaKind(type?: string): ClientTaskKind {
  if (type === 'INIT') return 'SCHEMA_INIT';
  if (type === 'ANALYZE') return 'SCHEMA_ANALYZE';
  return 'SCHEMA_GENERATE';
}

function schemaTitle(type?: string) {
  if (type === 'INIT') return '初始化骨架';
  if (type === 'ANALYZE') return '分析查询历史';
  return 'AI 生成文档';
}

function copyTitle(raw: DbCopyTaskVO) {
  const from = raw.sourceInstance || '源库';
  const to = raw.targetInstance || '目标库';
  return `复制 ${from} → ${to}`;
}

function fromCopy(raw: DbCopyTaskVO): ClientTask {
  return {
    cancelRequested: raw.cancelRequested,
    copiedRows: raw.copiedRows,
    plannedRows: raw.plannedRows,
    progressRows: raw.progressRows,
    progressPercent: raw.progressPercent,
    id: raw.taskId,
    source: 'copy',
    kind: 'COPY',
    title: copyTitle(raw),
    subtitle: raw.mode === 'structure' ? '仅结构' : raw.mode === 'data' ? '仅追加数据' : '结构 + 数据',
    status: normalizeStatus(raw.status),
    total: raw.totalObjects || 0,
    done: raw.processedObjects || 0,
    current: raw.currentObject,
    currentRows: raw.currentTableRows,
    currentTableTotal: raw.currentTableTotal,
    currentTableInFlight: raw.currentTableInFlight,
    message: raw.message,
    createTime: raw.createTime || 0,
    updateTime: raw.updateTime,
    errors: (raw.errors || []).map((e) =>
      [e.objectName, e.phase ? `[${e.phase}]` : '', e.message].filter(Boolean).join(' '),
    ),
    errorTotal: raw.errorTotal || (raw.errors || []).length,
  };
}

function fromSqlScript(raw: SqlScriptTaskVO): ClientTask {
  const file = raw.fileName || 'SQL 脚本';
  const inst = raw.instanceName || '';
  return {
    cancelRequested: raw.cancelRequested,
    engine: raw.engine,
    id: raw.taskId,
    source: 'sqlScript',
    kind: 'SQL_SCRIPT',
    title: `执行 ${file}`,
    subtitle: [raw.engine === 'NATIVE' ? '官方客户端' : '逐条校验', inst]
      .filter(Boolean)
      .join(' · '),
    status: normalizeStatus(raw.status),
    total: raw.total || 0,
    done: raw.done || 0,
    current: raw.currentSql,
    message: raw.message,
    createTime: raw.createTime || 0,
    updateTime: raw.updateTime,
    elapsedMs: raw.elapsedMs,
    errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
    errorTotal: raw.errorTotal || (raw.errors || []).length,
  };
}

function fromDbBackup(raw: DbBackupTaskVO): ClientTask {
  const engine = raw.engine === 'NATIVE' ? '官方客户端' : 'Java 导出';
  const packed = backupFormat(raw.fileName, raw.zipped);
  return {
    cancelRequested: raw.cancelRequested,
    engine: raw.engine,
    phase: raw.phase,
    id: raw.taskId,
    source: 'dbBackup',
    kind: 'DB_BACKUP',
    title: `备份 ${raw.instanceName || '数据库'}`,
    subtitle: [engine, packed, raw.dbName].filter(Boolean).join(' · '),
    status: normalizeStatus(raw.status),
    total: raw.total || 0,
    done: raw.done || 0,
    plannedRows: raw.plannedRows,
    progressRows: raw.progressRows,
    progressPercent: raw.progressPercent,
    current: raw.currentTable,
    currentRows: raw.currentTableRows,
    currentTableTotal: raw.currentTableTotal,
    currentTableInFlight: raw.currentTableInFlight,
    message: raw.message,
    logTail: raw.logTail,
    createTime: raw.createTime || 0,
    updateTime: raw.updateTime,
    elapsedMs: raw.elapsedMs,
    fileName: raw.fileName,
    fileSize: raw.fileSize,
    zipped: raw.zipped,
    downloadReady: raw.downloadReady,
    errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
    errorTotal: raw.errors?.length || 0,
  };
}

function fromSchema(raw: any): ClientTask {
  const scope = [raw.dbName, raw.instanceName].filter(Boolean).join(' / ');
  return {
    id: raw.taskId,
    source: 'schema',
    kind: schemaKind(raw.type),
    title: schemaTitle(raw.type),
    subtitle: scope,
    status: normalizeStatus(raw.status),
    total: raw.total || 0,
    done: raw.done || 0,
    current: raw.currentTable,
    message: raw.message,
    createTime: raw.createTime || 0,
    updateTime: raw.updateTime,
    errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
  };
}

function upsert(task: ClientTask) {
  const idx = tasks.value.findIndex((t) => t.id === task.id && t.source === task.source);
  if (idx >= 0) {
    tasks.value[idx] = task;
  } else {
    tasks.value.unshift(task);
  }
}

function persistRunning() {
  try {
    const running = tasks.value.filter((t) => isActive(t.status));
    localStorage.setItem(cacheKey(), JSON.stringify(running));
  } catch {
    /* 隐私模式等写不进就忽略 */
  }
}

function restoreCache() {
  try {
    const raw = localStorage.getItem(cacheKey());
    if (!raw) return;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return;
    for (const t of list) {
      if (t?.id && t?.source && isActive(t.status)) {
        upsert(t);
      }
    }
  } catch {
    /* 坏缓存丢掉即可 */
  }
}

function pruneCompleted() {
  const cutoff = Date.now() - DONE_WINDOW_MS;
  // 进行中一律保留；已完成只留近 7 天
  tasks.value = tasks.value.filter((t) => isActive(t.status) || (t.createTime || 0) >= cutoff);
}

export function useClientTasks() {
  const runningTasks = computed(() => tasks.value.filter((t) => isActive(t.status)));
  const doneTasks = computed(() => {
    const cutoff = Date.now() - DONE_WINDOW_MS;
    return tasks.value
      .filter((t) => !isActive(t.status) && (t.createTime || 0) >= cutoff)
      .sort((a, b) => (b.updateTime || b.createTime) - (a.updateTime || a.createTime));
  });
  const runningCount = computed(() => runningTasks.value.length);
  const hasRunning = computed(() => runningCount.value > 0);

  function percent(t: ClientTask) {
    return taskPercent(t);
  }

  /** 刷新全部任务；定时轮询传 false，避免后台异常弹窗。 */
  async function refreshAll(showErrorMessage = true) {
    if (!taskOwner) return;
    const generation = ownerGeneration;
    // 上一轮没结束就跳过，避免 setInterval 叠请求；超时 abort 会打爆后端 ClientAbortException
    if (refreshing.value) return;
    refreshing.value = true;
    try {
      await doRefreshAll(showErrorMessage);
    } finally {
      if (generation === ownerGeneration) refreshing.value = false;
    }
  }

  async function doRefreshAll(showErrorMessage: boolean) {
    const generation = ownerGeneration;
    const wasRunningKeys = new Set(
      tasks.value.filter((t) => isActive(t.status)).map((t) => `${t.source}:${t.id}`),
    );
    const [copyRes, schemaRes, scriptRes, backupRes] = await Promise.allSettled([
      listDbCopyTasks(showErrorMessage),
      schemaDocTaskList(showErrorMessage),
      listSqlScriptTasks(showErrorMessage),
      listDbBackupTasks(showErrorMessage),
    ]);
    if (generation !== ownerGeneration) return;
    const next: ClientTask[] = [];
    const failedSources = new Set<ClientTaskSource>();
    if (copyRes.status === 'fulfilled') {
      for (const raw of unwrapList(copyRes.value)) {
        if (raw?.taskId) next.push(fromCopy(raw));
      }
    } else {
      failedSources.add('copy');
    }
    if (schemaRes.status === 'fulfilled') {
      for (const raw of unwrapList(schemaRes.value)) {
        if (raw?.taskId) next.push(fromSchema(raw));
      }
    } else {
      failedSources.add('schema');
    }
    if (scriptRes.status === 'fulfilled') {
      for (const raw of unwrapList(scriptRes.value)) {
        if (raw?.taskId) next.push(fromSqlScript(raw));
      }
    } else {
      failedSources.add('sqlScript');
    }
    if (backupRes.status === 'fulfilled') {
      for (const raw of unwrapList(backupRes.value)) {
        if (raw?.taskId) next.push(fromDbBackup(raw));
      }
    } else {
      failedSources.add('dbBackup');
    }
    // 刚提交的任务列表可能还没带上，进行中即使不在列表里也先钉住，再 refreshOne。
    const seen = new Set(next.map((t) => `${t.source}:${t.id}`));
    const leftover = tasks.value.filter((t) => {
      const key = `${t.source}:${t.id}`;
      // 服务端已带回同一条（含终态）时，绝不能再留本地 PENDING
      if (seen.has(key)) return false;
      // 某一类列表接口临时失败时，其历史任务也必须保留，不能让已完成记录闪退。
      return isActive(t.status) || failedSources.has(t.source);
    });
    tasks.value = [...next, ...leftover];
    pruneCompleted();
    persistRunning();

    // 列表里还没有、或该侧接口失败：逐条问详情，避免刚提交的任务被抹掉
    const activeLeftover = leftover.filter((t) => isActive(t.status));
    if (activeLeftover.length) {
      await Promise.all(
        activeLeftover.map((t) => refreshOne(t, showErrorMessage)),
      );
      if (generation !== ownerGeneration) return;
      pruneCompleted();
      persistRunning();
    }

    // 刚才还在跑、现在都结束了：切到「已完成」，避免人还盯着空的进行中页签
    const stillRunning = tasks.value.some((t) => isActive(t.status));
    if (panelVisible.value && wasRunningKeys.size > 0 && !stillRunning) {
      activeTab.value = 'done';
    }
  }

  async function refreshOne(task: ClientTask, showErrorMessage = true) {
    const generation = ownerGeneration;
    try {
      const res: any =
        task.source === 'copy'
          ? await getDbCopyTask(task.id, showErrorMessage)
          : task.source === 'sqlScript'
            ? await getSqlScriptTask(task.id, showErrorMessage)
            : task.source === 'dbBackup'
              ? await getDbBackupTask(task.id, showErrorMessage)
              : await schemaDocTask(task.id, showErrorMessage);
      if (generation !== ownerGeneration) return;
      const raw = unwrapOne(res);
      if (!raw) return;
      upsert(
        task.source === 'copy'
          ? fromCopy(raw)
          : task.source === 'sqlScript'
            ? fromSqlScript(raw)
            : task.source === 'dbBackup'
              ? fromDbBackup(raw)
              : fromSchema(raw),
      );
      persistRunning();
    } catch (e: any) {
      if (generation !== ownerGeneration) return;
      const msg = String(e?.message || e?.msg || '');
      if (/无权|403|forbidden/i.test(msg) || e?.response?.status === 403) {
        tasks.value = tasks.value.filter((item) => !(item.id === task.id && item.source === task.source));
        persistRunning(); return;
      }
      // 过期/不存在：从进行中拿掉，避免本地占位永远 PENDING
      if (msg.includes('不存在') || msg.includes('过期')) {
        upsert({
          ...task,
          status: 'FAILED',
          message: '任务已过期或不存在',
        });
        persistRunning();
      }
    }
  }

  function pollInterval() {
    return panelVisible.value ? POLL_VISIBLE_MS : POLL_HIDDEN_MS;
  }

  /** 按当前面板可见性重建 interval；已在跑且间隔没变则不动 */
  function startPolling() {
    const ms = pollInterval();
    if (polling.value && timer && timerMs === ms) return;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    polling.value = true;
    timerMs = ms;
    timer = setInterval(() => {
      void refreshAll(false).then(() => {
        if (!hasRunning.value) {
          stopPolling();
        }
      });
    }, ms);
  }

  function stopPolling() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    polling.value = false;
    timerMs = 0;
  }

  /** 有进行中就按可见/后台间隔轮询；没有就停 */
  function syncPolling() {
    if (hasRunning.value) {
      startPolling();
    } else {
      stopPolling();
    }
  }

  async function onPanelOpened() {
    await refreshAll();
    syncPolling();
  }

  function openPanel(tab: 'done' | 'running' = 'running') {
    const alreadyOpen = panelVisible.value;
    activeTab.value = tab;
    panelVisible.value = true;
    // 已经打开时 watch 不会再触发，补一次查询/轮询
    if (alreadyOpen) {
      void onPanelOpened();
    }
  }

  function hidePanel() {
    panelVisible.value = false;
  }

  function togglePanel() {
    if (panelVisible.value) {
      hidePanel();
      return;
    }
    openPanel(hasRunning.value ? 'running' : 'done');
  }

  /** 复制任务启动后立刻入列表、拉一次详情并打开面板 */
  function trackCopy(raw: DbCopyTaskVO) {
    if (!raw?.taskId) return;
    const task = fromCopy(raw);
    upsert(task);
    persistRunning();
    openPanel('running');
    void refreshOne(task).then(() => syncPolling());
  }

  /**
   * 整库备份提交后先钉在任务列表里。进度面板自己打开，这里不把后台面板顶出来。
   */
  function trackDbBackup(raw: DbBackupTaskVO) {
    if (!raw?.taskId) return;
    upsert(fromDbBackup(raw));
    persistRunning();
    void refreshOne({
      id: raw.taskId,
      source: 'dbBackup',
      kind: 'DB_BACKUP',
      title: '',
      subtitle: '',
      status: 'PENDING',
      total: 0,
      done: 0,
      createTime: Date.now(),
      errors: [],
    }).then(() => syncPolling());
  }

  /** 进度面板轮询到的详情写回统一任务列表，最小化后后台面板能接着看。 */
  function applyDbBackup(raw: DbBackupTaskVO) {
    if (!raw?.taskId) return;
    upsert(fromDbBackup(raw));
    persistRunning();
    syncPolling();
  }

  /** SQL 脚本任务启动后立刻入列表并打开面板 */
  function trackSqlScript(raw: SqlScriptTaskVO) {
    if (!raw?.taskId) return;
    const task = fromSqlScript(raw);
    upsert(task);
    persistRunning();
    openPanel('running');
    void refreshOne(task).then(() => syncPolling());
  }

  /** 结构文档任务只拿到 taskId 时先占位，再拉一次详情 */
  async function trackSchema(taskId: string, hint?: Partial<ClientTask>) {
    if (!taskId || taskId.includes('[object') || taskId.includes(',')) return;
    upsert({
      id: taskId,
      source: 'schema',
      kind: hint?.kind || 'SCHEMA_GENERATE',
      title: hint?.title || '结构文档任务',
      subtitle: hint?.subtitle || '',
      status: 'PENDING',
      total: 0,
      done: 0,
      message: '已提交，等待进度…',
      createTime: Date.now(),
      errors: [],
    });
    persistRunning();
    openPanel('running');
    await refreshOne({
      id: taskId,
      source: 'schema',
      kind: hint?.kind || 'SCHEMA_GENERATE',
      title: '',
      subtitle: '',
      status: 'PENDING',
      total: 0,
      done: 0,
      createTime: Date.now(),
      errors: [],
    });
    syncPolling();
  }

  async function cancel(task: ClientTask) {
    const generation = ownerGeneration;
    if (task.source === 'copy') {
      await cancelDbCopyTask(task.id);
    } else if (task.source === 'sqlScript') {
      await cancelSqlScriptTask(task.id);
    } else if (task.source === 'dbBackup') {
      await cancelDbBackupTask(task.id);
    } else {
      await cancelSchemaDocTask(task.id);
    }
    if (generation !== ownerGeneration) return;
    // 取消是协作式的：数据库当前语句真正结束、事务回滚后，后端才会返回 CANCELLED。
    // 此处保留进行中状态，让轮询继续，避免界面先结束而后台仍在写数据。
    upsert({
      ...task,
      cancelRequested: true,
      message: '正在取消，等待当前数据库操作结束',
    });
    persistRunning();
    try {
      await refreshAll();
    } catch {
      /* 列表刷新失败也保留本地已取消 */
    }
  }

  /** 页面进入先以服务端为准恢复任务；本地缓存只负责在请求返回前提供角标。 */
  async function bootstrap() {
    if (!taskOwner) return;
    restoreCache();
    pruneCompleted();
    await refreshAll(false);
    syncPolling();
  }

  function dispose() {
    stopPolling();
  }

  if (!panelWatchBound) {
    panelWatchBound = true;
    panelWatchScope.run(() => {
      const userStore = useUserStore();
      watch(() => String((userStore.userInfo as { userId?: number | string } | null)?.userId ?? ''), (owner) => {
        if (owner === taskOwner) return;
        ownerGeneration++; taskOwner = owner; tasks.value = []; refreshing.value = false;
        stopPolling();
        if (owner) void bootstrap();
      }, { immediate: true });
      watch(panelVisible, (open) => {
        if (open) {
          void onPanelOpened();
        } else {
          // 收起后面板不关轮询，只把间隔从 5s 换成 20s
          syncPolling();
        }
      });
    });
  }

  return {
    tasks,
    runningTasks,
    doneTasks,
    runningCount,
    hasRunning,
    panelVisible,
    activeTab,
    refreshing,
    percent,
    bootstrap,
    dispose,
    refreshAll,
    trackCopy,
    trackSqlScript,
    trackDbBackup,
    applyDbBackup,
    trackSchema,
    cancel,
    openPanel,
    hidePanel,
    togglePanel,
    startPolling,
  };
}
