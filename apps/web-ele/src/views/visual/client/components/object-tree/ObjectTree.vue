<script lang="ts" setup>
/**
 * 对象浏览器（SQLyog 风格，全库通用）
 *
 * 树结构：
 * 默认是 MySQL 族树：实例 → Tables/Views/... → 对象。
 * PostgreSqlObjectTree / OracleObjectTree 通过 schemaMode 启用：
 * 实例 → Schema/Owner → Tables/Views/.../Queries → 对象。
 * 表节点可再展开字段。使用 ElTree lazy：每层展开时再请求。
 *
 * 库差异只体现在 dbTypes.ts 的能力开关上（不支持的分类不渲染文件夹），
 * 不再为每种数据库派生组件。新增数据库无需改本文件。
 *
 * 检索按当前选中节点决定范围：选中实例则加载并过滤其下全部分类，
 * 选中 Tables 等目录则只过滤这一类，其它目录保持完整列表。
 * 实例、表及字段由 API 层 IndexedDB 缓存；按服务端、用户、连接和 schema 隔离。
 * 主动刷新先按范围清缓存，再加载并缓存新元数据。
 *
 * @author yanch
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

import { ElMessage } from 'element-plus';

import {
  clearDatabaseMetadataCache,
  getEvents,
  getFunctions,
  getInstances,
  getProcedures,
  getTableColumns,
  getTableTree,
  getTables,
  getTriggers,
  getViews,
} from '#/api/visual/database';
import { listSavedQueries } from '#/api/visual/savedQuery';

import { supportsAlterDatabase } from '../../dialect/alterDatabase';
import { instanceLabelOf, resolveCapabilities } from '../../dialect/dbTypes';
import { invalidateEditorMetadata, rememberInstanceTables } from '../../utils/sqlEditorAssist';
import { useClientPreferences } from '../../composables/useClientPreferences';
import ObjectTreeContextMenu, {
  type TreeCtxAction,
} from './ObjectTreeContextMenu.vue';
import {
  foldersToSearch,
  objectNodeMatchesKeyword,
  resolveObjectSearchScope,
  shouldCollapseTablesOnClick,
  type ObjectSearchScope,
} from './objectTreeSearch';

defineOptions({ name: 'ObjectTree' });

const { preferences } = useClientPreferences();

const props = defineProps<{
  dbConfigId: number | string;
  dbType: string;
  /** 只过滤当前这条连接的对象树。外层按连接会话保存，不能带到新开的连接。 */
  filterText?: string;
  /** SQL 编辑器当前选中的库/实例，对象树对应节点后显示绿点 */
  activeInstanceName?: string;
  /** 仅由 PG/Oracle/SQL Server 族包装组件传入；默认不启用，保持 MySQL 树路径独立。 */
  schemaMode?: 'oracle' | 'postgresql' | 'sqlserver';
}>();

const emit = defineEmits<{
  openTable: (payload: { instanceName: string; tableName: string; schemaName?: string }) => void;
  insertName: (name: string) => void;
  /** 单击库节点：同步编辑器当前库 */
  selectInstance: (instanceName: string) => void;
  /** 单击 schema/owner：同步编辑器当前命名空间。 */
  selectSchema: (payload: { instanceName: string; schemaName: string }) => void;
  /** 单击表节点：供 F11 打开表 */
  selectTable: (payload: {
    instanceName: string;
    tableName: string;
    rawTableName?: string;
    schemaName?: string;
  }) => void;
  openSavedQuery: (payload: {
      id: number | string;
      queryName: string;
      sqlText: string;
      instanceName: string;
      schemaName?: string;
    }) => void;
  contextAction: (payload: {
      action: TreeCtxAction;
      node: any;
    }) => void;
}>();

const treeRef = ref();
/** 根节点：数据库/模式列表 */
const treeData = ref<any[]>([]);
const loading = ref(false);
/** 定位高亮的节点 id（主题色背景） */
const locateKey = ref('');
let locateTimer: null | ReturnType<typeof setTimeout> = null;
/** 左侧树当前点中的节点，决定检索只查表还是查整个实例 */
const currentData = ref<any>(null);
let searchSeq = 0;
let searchTimer: null | ReturnType<typeof setTimeout> = null;
/** 切换连接后作废进行中的加载，避免旧请求把目录写进当前树 */
let treeEpoch = 0;

const capabilities = computed(() => resolveCapabilities(props.dbType));
/** 库节点能否改字符集 / 排序规则，由方言决定，不在菜单里再判断产品。 */
const canAlterDatabase = computed(() => supportsAlterDatabase(props.dbType));
/** 右键菜单文案：Oracle/达梦一级节点是「模式」而非「数据库」 */
const instanceLabel = computed(() => instanceLabelOf(props.dbType));

/** schema 分层只由独立的 PG/Oracle 包装组件开启，不根据 dbType 隐式改变 MySQL 树。 */
const hasSchemaLayer = computed(() => !!props.schemaMode);

const ctxMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  targetType: '',
  objectKind: '',
  node: null as any,
});

const propsTree = {
  label: 'label',
  children: 'children',
  isLeaf: 'isLeaf',
};

/**
 * 实例下的对象文件夹，按当前库的能力开关裁剪。
 * Queries 恒定存在：存的是「当前登录用户 + 当前连接 + 当前库」的已保存 SQL。
 */
function folderSpecs() {
  const caps = capabilities.value;
  const specs: Array<{ enabled: boolean; kind: string; label: string }> = [
    { kind: 'tables', label: 'Tables', enabled: true },
    { kind: 'views', label: 'Views', enabled: caps.views },
    { kind: 'procedures', label: 'Procedures', enabled: caps.procedures },
    { kind: 'functions', label: 'Functions', enabled: caps.functions },
    { kind: 'triggers', label: 'Triggers', enabled: caps.triggers },
    { kind: 'events', label: 'Events', enabled: caps.events },
    { kind: 'queries', label: 'Queries', enabled: true },
  ];
  return specs.filter((item) => item.enabled);
}

function buildFolderNodes(
  instanceName: string,
  schemaName?: string,
  prefetched?: Record<string, any[]>,
) {
  return folderSpecs()
    .map((s) => ({
      id: `${s.kind}-${instanceName}${schemaName ? `-${schemaName}` : ''}`,
      label: s.label,
      nodeType: 'folder',
      objectKind: s.kind,
      instanceName,
      schemaName,
      prefetchedNodes: prefetched?.[s.kind],
      isLeaf: false,
    }));
}

/** 把 Schema 预取结果里的表名记给编辑器补全。 */
function rememberSchemaTables(
  dbConfigId: number | string,
  instanceName: string,
  schemaNodes: any[],
) {
  const names = (schemaNodes || []).flatMap((schema) =>
    (schema?.objectNodes?.tables || [])
      .map((table: any) => table?.name)
      .filter(Boolean),
  );
  rememberInstanceTables(dbConfigId, instanceName, names);
}

/**
 * 加载连接下的库/模式列表。
 * 缓存读取由 API 负责；主动刷新先清掉当前连接的全部元数据。
 */
async function loadInstances(force = false) {
  const epoch = treeEpoch;
  loading.value = true;
  const dbConfigId = props.dbConfigId;
  try {
    if (force) await invalidateMetadata();
    const res: any = await getInstances(dbConfigId);
    const trees = res?.data || res || [];
    const instances = trees[0]?.instances || [];
    const nodes = instances.map((ins: any) => ({
      id: `ins-${ins.instanceName}`,
      label: ins.instanceName,
      nodeType: 'instance',
      instanceName: ins.instanceName,
      isLeaf: false,
    }));
    if (epoch !== treeEpoch) return;
    treeData.value = nodes;
  } catch (error: any) {
    if (epoch !== treeEpoch) return;
    ElMessage.error(error?.message || '加载实例失败');
    treeData.value = [];
  } finally {
    if (epoch === treeEpoch) loading.value = false;
  }
}

const OBJECT_API: Record<string, (a: any, b: any) => Promise<any>> = {
  views: getViews,
  procedures: getProcedures,
  functions: getFunctions,
  triggers: getTriggers,
  events: getEvents,
};

/**
 * 将后端表元数据转为树节点。
 * qualifiedName 用于权限判断和元数据请求，rawTableName 仅用于展示与 SQL 拆分。
 */
function toTableNode(instanceName: string, table: any) {
  return {
    id: `table-${instanceName}-${table.qualifiedName || table.tableName}`,
    label:
      table.displayName && table.displayName !== (table.rawTableName || table.tableName)
        ? `${table.rawTableName || table.tableName} (${table.displayName})`
        : table.rawTableName || table.tableName,
    name: table.qualifiedName || table.tableName,
    rawTableName: table.rawTableName || table.tableName,
    qualifiedName: table.qualifiedName || table.tableName,
    displayName: table.displayName || '',
    nodeType: 'table',
    instanceName,
    schemaName: table.schemaName || undefined,
    isLeaf: false,
  };
}

/** 将视图/例程/触发器等元数据转为树节点，保留 schema 身份。 */
function toProgramNode(instanceName: string, objectKind: string, object: any) {
  const qualifiedName = object.objectName || '';
  const rawName = object.schemaName && qualifiedName.includes('.')
    ? qualifiedName.slice(qualifiedName.indexOf('.') + 1)
    : qualifiedName;
  return {
    id: `${objectKind}-${instanceName}-${object.schemaName || ''}-${qualifiedName}`,
    label: object.displayName && object.displayName !== qualifiedName
      ? `${rawName} (${object.displayName})`
      : rawName,
    name: qualifiedName,
    rawObjectName: rawName,
    nodeType: objectKind,
    objectKind,
    instanceName,
    schemaName: object.schemaName || undefined,
    isLeaf: true,
  };
}

/** 将已保存查询转为 Queries 叶子节点。 */
function toSavedQueryNode(instanceName: string, query: any) {
  return {
    id: `saved-${query.id}`,
    label: query.queryName,
    name: query.queryName,
    nodeType: 'savedQuery',
    objectKind: 'queries',
    instanceName,
    schemaName: query.schemaName || undefined,
    savedQueryId: query.id,
    sqlText: query.sqlText,
    isLeaf: true,
  };
}

/** 读取可选对象列表；单类对象无权时不影响其它 schema 节点。 */
async function readOptionalList(loader: () => Promise<any>): Promise<any[]> {
  try {
    const res: any = await loader();
    return res?.data || res || [];
  } catch {
    return [];
  }
}

/** 通过 API 缓存读取 Schema/Owner 及各分类对象，保存查询实时读取。 */
async function fetchSchemaChildren(instanceName: string, dbConfigId: number | string) {
  const caps = capabilities.value;
  const [schemas, views, procedures, functions, triggers, events, queries] = await Promise.all([
    readOptionalList(() => getTableTree(dbConfigId, instanceName)),
    caps.views ? readOptionalList(() => getViews(dbConfigId, instanceName)) : [],
    caps.procedures ? readOptionalList(() => getProcedures(dbConfigId, instanceName)) : [],
    caps.functions ? readOptionalList(() => getFunctions(dbConfigId, instanceName)) : [],
    caps.triggers ? readOptionalList(() => getTriggers(dbConfigId, instanceName)) : [],
    caps.events ? readOptionalList(() => getEvents(dbConfigId, instanceName)) : [],
    readOptionalList(() => listSavedQueries({ dbConfigId, instanceName })),
  ]);
  const grouped = new Map<string, Record<string, any[]>>();
  const ensureSchema = (schemaName: string) => {
    const key = String(schemaName || '').trim();
    if (!key) return undefined;
    if (!grouped.has(key)) {
      grouped.set(key, {
        tables: [], views: [], procedures: [], functions: [],
        triggers: [], events: [], queries: [],
      });
    }
    return grouped.get(key);
  };
  for (const schema of schemas) {
    const bucket = ensureSchema(schema.schemaName);
    if (bucket) {
      bucket.tables = (schema.tables || []).map((table: any) => toTableNode(instanceName, table));
    }
  }
  const objectLists: Array<[string, any[]]> = [
    ['views', views], ['procedures', procedures], ['functions', functions],
    ['triggers', triggers], ['events', events],
  ];
  for (const [kind, objects] of objectLists) {
    for (const object of objects) {
      const bucket = ensureSchema(object.schemaName);
      if (bucket) bucket[kind]!.push(toProgramNode(instanceName, kind, object));
    }
  }
  // 旧版查询没有 schemaName：PG 归 public，SQL Server 归 dbo，Oracle 归当前可见的第一个 owner。
  const fallbackSchema = props.schemaMode === 'postgresql'
    ? 'public'
    : props.schemaMode === 'sqlserver'
      ? 'dbo'
      : (grouped.keys().next().value || instanceName);
  for (const query of queries) {
    const schemaName = query.schemaName || fallbackSchema;
    const bucket = ensureSchema(schemaName);
    if (bucket) bucket.queries!.push(toSavedQueryNode(instanceName, { ...query, schemaName }));
  }
  if (grouped.size === 0) ensureSchema(fallbackSchema);
  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([schemaName, objectNodes]) => ({
      id: `schema-${instanceName}-${schemaName}`,
      label: schemaName,
      name: schemaName,
      nodeType: 'schema',
      instanceName,
      schemaName,
      objectNodes,
      isLeaf: false,
    }));
}

/**
 * 读取 Schema 分层的实例子节点。
 * 原始元数据缓存由 API 维护，树节点只负责展示和编辑器表名补全。
 */
async function storeSchemaChildren(instanceName: string) {
  const dbConfigId = props.dbConfigId;
  const nodes = await fetchSchemaChildren(instanceName, dbConfigId);
  rememberSchemaTables(dbConfigId, instanceName, nodes);
  return nodes;
}

/**
 * 展开实例时构造第一层对象。
 * PG/瀚高与 Oracle 族先按 schema/owner 分组，避免同名表混在一起；
 * 其他数据库保持原来的实例级 Tables 文件夹。
 */
async function loadInstanceChildren(instanceName: string, resolve: (data: any[]) => void) {
  const epoch = treeEpoch;
  if (!hasSchemaLayer.value) {
    resolve(buildFolderNodes(instanceName));
    return;
  }
  try {
    const nodes = await storeSchemaChildren(instanceName);
    if (epoch !== treeEpoch) {
      resolve([]);
      return;
    }
    resolve(nodes);
    const keyword = (props.filterText || '').trim();
    if (keyword) applyTreeVisibility(keyword);
  } catch (error: any) {
    if (epoch !== treeEpoch) {
      resolve([]);
      return;
    }
    ElMessage.error(error?.message || '加载 Schema 失败');
    resolve([]);
  }
}

/** 向后台拉取某一个对象目录，返回完整列表，不在这里做检索过滤。 */
async function fetchFolderChildren(
  objectKind: string,
  instanceName: string,
  dbConfigId: number | string,
) {
  if (objectKind === 'tables') {
    const res: any = await getTables(dbConfigId, instanceName);
    const raw = res?.data || res || [];
    return raw.map((table: any) => toTableNode(instanceName, table));
  }
  if (objectKind === 'queries') {
    const res: any = await listSavedQueries({
      dbConfigId,
      instanceName,
    });
    return (res?.data || res || []).map((query: any) => toSavedQueryNode(instanceName, query));
  }
  const api = OBJECT_API[objectKind];
  if (!api) return [];
  const res: any = await api(dbConfigId, instanceName);
  return (res?.data || res || []).map((object: any) => toProgramNode(instanceName, objectKind, object));
}

/**
 * 读取目录子节点，API 优先读取 IndexedDB。检索只影响显示，不裁剪缓存。
 */
async function loadFolderNodes(
  objectKind: string,
  instanceName: string,
) {
  const dbConfigId = props.dbConfigId;
  const list = await fetchFolderChildren(objectKind, instanceName, dbConfigId);
  if (objectKind === 'tables') {
    rememberInstanceTables(
      dbConfigId,
      instanceName,
      list.map((node: any) => node.name).filter(Boolean),
    );
  }
  return list;
}

/** 展开「Tables/Views/...」文件夹时拉取对应对象列表 */
async function loadFolder(node: any, resolve: (data: any[]) => void) {
  const epoch = treeEpoch;
  const { objectKind, instanceName, prefetchedNodes } = node.data;
  try {
    if (Array.isArray(prefetchedNodes)) {
      // schema 下各分类已在实例展开时并行预取，避免重复扫描数据库目录。
      resolve(prefetchedNodes);
      const keyword = (props.filterText || '').trim();
      if (keyword) applyTreeVisibility(keyword);
      return;
    }
    const list = await loadFolderNodes(objectKind, instanceName);
    if (epoch !== treeEpoch) {
      resolve([]);
      return;
    }
    resolve(list);
    const keyword = (props.filterText || '').trim();
    if (keyword) applyTreeVisibility(keyword);
  } catch (error: any) {
    if (epoch !== treeEpoch) {
      resolve([]);
      return;
    }
    // 搜索或刷新会顺带拉事件。事件调度系统表损坏时留空，不能把整次浏览刷新报成失败。
    if (objectKind === 'events' && isDamagedEventSchedulerError(error)) {
      console.warn(error?.message || error);
      resolve([]);
      return;
    }
    ElMessage.error(error?.message || '加载失败');
    resolve([]);
  }
}

/**
 * MySQL 启动时发现事件调度系统表损坏后，information_schema.EVENTS 会拒绝查询。
 * 原文：Cannot proceed because system tables used by Event Scheduler were found damaged at server start。
 */
function isDamagedEventSchedulerError(error: unknown): boolean {
  const message = String((error as { message?: string })?.message || error || '');
  return message.includes('system tables used by Event Scheduler were found damaged');
}

/** 展开表节点时加载字段；改表后的主动刷新会先清掉这里的缓存。 */
async function loadColumns(node: any, resolve: (data: any[]) => void) {
  const epoch = treeEpoch;
  const { instanceName, name, schemaName } = node.data;
  const dbConfigId = props.dbConfigId;
  try {
    const res: any = await getTableColumns(dbConfigId, instanceName, name);
    if (epoch !== treeEpoch) {
      resolve([]);
      return;
    }
    const list = (res?.data || res || []).map((column: any) => ({
      id: `col-${instanceName}-${name}-${column.fieldName}`,
      label: `${column.fieldName}${column.dataType ? ` : ${column.dataType}` : ''}`,
      name: column.fieldName,
      nodeType: 'column',
      instanceName,
      schemaName: schemaName || undefined,
      tableName: name,
      isLeaf: true,
    }));
    resolve(list);
    const keyword = (props.filterText || '').trim();
    if (keyword) applyTreeVisibility(keyword);
  } catch {
    resolve([]);
  }
}

/**
 * ElTree lazy 回调：
 * - 展开库 → schema/owner 节点或对象文件夹
 * - 展开 schema/owner → Tables 文件夹
 * - 展开文件夹 → 请求远端对象
 * - 展开表 → 请求字段
 * 注意：lazy 首次展开一定会调 load，切勿 resolve([]) 覆盖子节点。
 */
function loadNode(node: any, resolve: (data: any[]) => void) {
  // 虚拟根（极少走到）；根数据已由 treeData 提供
  if (node.level === 0) {
    resolve(treeData.value);
    return;
  }
  const data = node.data;
  if (!data) {
    resolve([]);
    return;
  }
  if (data.nodeType === 'instance') {
    loadInstanceChildren(data.instanceName, resolve);
    return;
  }
  if (data.nodeType === 'folder') {
    loadFolder(node, resolve);
    return;
  }
  if (data.nodeType === 'schema') {
    resolve(buildFolderNodes(data.instanceName, data.schemaName, data.objectNodes || {}));
    return;
  }
  if (data.nodeType === 'table') {
    loadColumns(node, resolve);
    return;
  }
  resolve([]);
}

/** 双击表：生成 SELECT；双击已保存查询：打开编辑器；可编程对象：改变（拉定义）；其它：插入名称 */
function onNodeDblClick(data: any) {
  if (data.nodeType === 'table') {
    emit('openTable', {
      instanceName: data.instanceName,
      tableName: data.name,
      schemaName: data.schemaName,
    });
    return;
  }
  if (data.nodeType === 'savedQuery') {
    emit('openSavedQuery', {
      id: data.savedQueryId,
      queryName: data.name || data.label,
      sqlText: data.sqlText || '',
      instanceName: data.instanceName,
      schemaName: data.schemaName,
    });
    return;
  }
  if (
    data.nodeType === 'views' ||
    data.nodeType === 'procedures' ||
    data.nodeType === 'functions' ||
    data.nodeType === 'triggers' ||
    data.nodeType === 'events'
  ) {
    emit('contextAction', {
      action: 'alterProgramObject',
      node: { ...data },
    });
    return;
  }
  if (data.name) {
    emit('insertName', data.name);
  }
}

/** 单击：实例/文件夹点行切换展开；表节点不展开列（仅箭头展开），并作为下一次检索范围 */
function onNodeClick(data: any, node: any) {
  currentData.value = data;
  // 点击只切换当前节点。检索不能改去展开别的实例或 Tables。
  if (
    (data?.nodeType === 'instance' || data?.nodeType === 'folder' || data?.nodeType === 'schema') &&
    node
  ) {
    if (node.expanded) {
      node.collapse?.();
    } else {
      node.expand?.();
    }
  }
  if (data?.nodeType === 'instance' && data.instanceName) {
    emit('selectInstance', data.instanceName);
  }
  if (data?.nodeType === 'schema' && data.instanceName && data.schemaName) {
    emit('selectSchema', {
      instanceName: data.instanceName,
      schemaName: data.schemaName,
    });
  }
  if (data?.nodeType === 'table' && data.name) {
    emit('selectTable', {
      instanceName: data.instanceName,
      tableName: data.name,
      rawTableName: data.rawTableName,
      schemaName: data.schemaName,
    });
  }
  const keyword = (props.filterText || '').trim();
  // 检索时点 Views 等非 Tables 节点，收起已展开的 Tables，避免整表列表把检索结果顶下去。
  // 表数据仍留在节点里，下次点开 Tables 还会按当前关键字过滤。
  if (keyword && shouldCollapseTablesOnClick(data)) {
    collapseExpandedTables();
  }
  if (keyword) applyTreeVisibility(keyword);
}

/** 收起当前树上所有已展开的 Tables 目录（含其它实例 / Schema） */
function collapseExpandedTables() {
  const nodesMap = treeRef.value?.store?.nodesMap || {};
  for (const node of Object.values(nodesMap) as any[]) {
    const data = node?.data;
    if (data?.nodeType !== 'folder' || data?.objectKind !== 'tables') continue;
    if (!node.expanded) continue;
    node.collapse?.();
  }
}

/** 右键：库 / Tables / 表 / 已保存查询 / 可编程对象；一律拦住浏览器菜单 */
function onNodeContextMenu(event: MouseEvent, data: any) {
  event.preventDefault();
  event.stopPropagation();
  if (data?.nodeType && data.nodeType !== 'blank') {
    currentData.value = data;
  }
  openCtxMenu(event, data, data?.nodeType || 'folder');
}

/** 点在树下方空白：创建数据库 / 刷新（点在节点上则交给 onNodeContextMenu） */
function onBlankContextMenu(event: MouseEvent) {
  const el = event.target as HTMLElement | null;
  if (el?.closest('.el-tree-node')) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  openCtxMenu(event, { nodeType: 'blank' }, 'blank');
}

function openCtxMenu(event: MouseEvent, data: any, targetType: string) {
  const pad = 8;
  const menuW = 220;
  const menuH = 240;
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuW > window.innerWidth - pad) x = window.innerWidth - menuW - pad;
  if (y + menuH > window.innerHeight - pad) y = window.innerHeight - menuH - pad;
  ctxMenu.x = x;
  ctxMenu.y = y;
  ctxMenu.targetType = targetType;
  ctxMenu.objectKind = data?.objectKind || data?.nodeType || '';
  ctxMenu.node = data;
  ctxMenu.visible = true;
}

function closeCtxMenu() {
  ctxMenu.visible = false;
  ctxMenu.node = null;
}

/** 点击菜单外区域关闭（capture 阶段，避免 ElTree 吞掉 click） */
function onDocMouseDown(e: MouseEvent) {
  if (!ctxMenu.visible) return;
  if (e.button === 2) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('.obj-ctx-menu')) return;
  closeCtxMenu();
}

function onCtxAction(action: TreeCtxAction) {
  emit('contextAction', {
    action,
    node: ctxMenu.node ? { ...ctxMenu.node } : { nodeType: 'blank' },
  });
}

/**
 * 直接改节点可见性。
 * 不用 ElTree.filter()：它会把所有可见目录自动展开，导致点 Views 时把 Tables 展开。
 */
function applyTreeVisibility(keyword: string) {
  const root = treeRef.value?.store?.root;
  if (!root) return;
  const scope = String(keyword || '').trim()
    ? resolveObjectSearchScope(currentData.value, props.activeInstanceName)
    : null;
  const walk = (node: any) => {
    const children = node?.childNodes || [];
    for (const child of children) {
      if (child?.data) {
        child.visible = objectNodeMatchesKeyword(child.data, keyword, scope);
      }
      walk(child);
      if (child?.childNodes?.length && child.childNodes.some((item: any) => item.visible)) {
        child.visible = true;
      }
    }
  };
  walk(root);
}

/** 勾选「隐藏表备注」后，表节点只显示物理表名 */
function formatNodeLabel(data: any, node: any) {
  if (data?.nodeType === 'table' && preferences.hideTableComments) {
    return data.rawTableName || data.name || node.label;
  }
  return node.label;
}

/** ElTree getNode 区分大小写；H2 的 public/PUBLIC 可能与节点 id 不一致 */
function findTreeNode(tree: any, id: string) {
  if (!tree || !id) return null;
  const exact = tree.getNode(id);
  if (exact) return exact;
  const nodesMap = tree.store?.nodesMap || {};
  const want = String(id).toLowerCase();
  for (const key of Object.keys(nodesMap)) {
    if (key.toLowerCase() === want) {
      return nodesMap[key];
    }
  }
  return null;
}

/** 同步清理 API 元数据和编辑器派生表名，范围可精确到一个 schema。 */
async function invalidateMetadata(instanceName?: string, schemaName?: string) {
  invalidateEditorMetadata(props.dbConfigId, instanceName, schemaName);
  await clearDatabaseMetadataCache(props.dbConfigId, instanceName, schemaName);
}

/** 主动刷新目录并替换对应树节点，保留其它实例/schema 的展开状态。 */
async function reloadFolder(
  objectKind: string,
  instanceName: string,
  refreshSearch = true,
  schemaName?: string,
): Promise<boolean> {
  if (!instanceName) return false;
  const epoch = treeEpoch;
  try {
    // 保存查询不改变数据库结构，刷新 Queries 时继续复用元数据。
    if (objectKind !== 'queries') await invalidateMetadata(instanceName, schemaName);
    if (hasSchemaLayer.value) {
      await reloadSchemaInstance(instanceName, schemaName);
      if (refreshSearch) await applyObjectSearch();
      else refilterTree();
      return true;
    }
    const folderId = `${objectKind}-${instanceName}`;
    const list = await loadFolderNodes(objectKind, instanceName);
    if (epoch !== treeEpoch) return false;
    const node = findTreeNode(treeRef.value, folderId);
    if (node) {
      treeRef.value.updateKeyChildren(folderId, list);
      node.loaded = true;
      await waitExpand(node);
    }
    if (refreshSearch) await applyObjectSearch();
    else refilterTree();
    return true;
  } catch (error: any) {
    ElMessage.error(error?.message || '刷新失败');
    return false;
  }
}

/** 更新指定 schema 或实例的展示节点，数据已由调用方按范围失效。 */
async function reloadSchemaInstance(instanceName: string, schemaName?: string) {
  const epoch = treeEpoch;
  const nodes = await storeSchemaChildren(instanceName);
  if (epoch !== treeEpoch) return;
  const ins = findTreeNode(treeRef.value, `ins-${instanceName}`);
  if (!ins) return;
  if (schemaName !== undefined) {
    const schemaKey = `schema-${instanceName}-${schemaName}`;
    const schema = findTreeNode(treeRef.value, schemaKey);
    const fresh = nodes.find((node) => node.schemaName === schemaName);
    if (schema && fresh) {
      schema.data.objectNodes = fresh.objectNodes;
      treeRef.value.updateKeyChildren(schemaKey, buildFolderNodes(instanceName, schemaName, fresh.objectNodes));
      schema.loaded = true;
      await waitExpand(schema);
    } else if (schema) {
      treeRef.value.remove(schema);
    } else if (fresh) {
      treeRef.value.append(fresh, ins);
    }
    return;
  }
  treeRef.value.updateKeyChildren(`ins-${instanceName}`, nodes);
  ins.loaded = true;
  await waitExpand(ins);
}

/** 右键刷新只失效当前数据库/schema，再加载 Tables；不重新拉取整个实例列表。 */
async function reloadInstance(instanceName: string, schemaName?: string) {
  const keep = String(instanceName || '').trim();
  if (!keep) return;
  const epoch = treeEpoch;
  await invalidateMetadata(keep, schemaName);
  if (epoch !== treeEpoch) return;
  const insNode = findTreeNode(treeRef.value, `ins-${keep}`);
  if (!insNode) return;
  if (hasSchemaLayer.value) {
    await reloadSchemaInstance(keep, schemaName);
    await applyObjectSearch();
    return;
  }
  const tables = await loadFolderNodes('tables', keep);
  if (epoch !== treeEpoch) return;
  treeRef.value.updateKeyChildren(`ins-${keep}`, buildFolderNodes(keep, undefined, { tables }));
  insNode.loaded = true;
  await waitExpand(insNode);
  await waitExpand(findTreeNode(treeRef.value, `tables-${keep}`));
  await applyObjectSearch();
}

/** 刷新某库下 Queries 文件夹（保存/删除后由父级调用），并覆盖本地缓存 */
function reloadQueries(instanceName: string) {
  return reloadFolder('queries', instanceName);
}

/** 刷新某库下 Tables 文件夹（建表/删表后由父级调用），并覆盖本地缓存 */
function reloadTables(instanceName: string, schemaName?: string) {
  return reloadFolder('tables', instanceName, true, schemaName);
}

function clearLocateHighlight() {
  locateKey.value = '';
  if (locateTimer) {
    clearTimeout(locateTimer);
    locateTimer = null;
  }
}

function applyLocateHighlight(key: string) {
  locateKey.value = String(key);
  treeRef.value?.setCurrentKey?.(key);
  if (locateTimer) clearTimeout(locateTimer);
  locateTimer = setTimeout(() => {
    locateKey.value = '';
    locateTimer = null;
  }, 4500);
  nextTick(() => {
    const root = treeRef.value?.$el as HTMLElement | undefined;
    const el = root?.querySelector?.('.is-locate-target') as HTMLElement | null;
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  });
}

/** 展开节点并等待 lazy 子节点加载完成。节点正在加载时先等它结束，避免重复请求。 */
function waitExpand(node: any): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const expandNow = () => {
      if (!node || (node.expanded && node.loaded && !node.loading)) {
        finish();
        return;
      }
      try {
        node.expand(() => finish());
      } catch {
        finish();
      }
    };
    if (!node) {
      finish();
      return;
    }
    if (node.loading) {
      const started = Date.now();
      const timer = setInterval(() => {
        if (node.loading && Date.now() - started < 30_000) return;
        clearInterval(timer);
        expandNow();
      }, 40);
      return;
    }
    expandNow();
  });
}

/** 表节点是否就是要定位的那张表。schema 不一致时不把同名表认成目标。 */
function tableDataMatches(data: any, tableName: string, schemaName?: string): boolean {
  if (!data || (data.nodeType && data.nodeType !== 'table')) return false;
  return objectNameMatches(
    data.rawTableName,
    data.qualifiedName || data.name,
    data.schemaName,
    tableName,
    schemaName,
  );
}

/** 视图、函数节点是否就是要定位的那个对象。 */
function programDataMatches(
  data: any,
  objectKind: string,
  objectName: string,
  schemaName?: string,
): boolean {
  if (!data || data.nodeType !== objectKind) return false;
  return objectNameMatches(
    data.rawObjectName,
    data.name,
    data.schemaName,
    objectName,
    schemaName,
  );
}

/** 按裸名、限定名和 schema 判断树节点是不是定位目标。 */
function objectNameMatches(
  rawName: unknown,
  qualifiedName: unknown,
  nodeSchemaName: unknown,
  objectName: string,
  schemaName?: string,
): boolean {
  const want = objectName.trim().toLowerCase();
  if (!want) return false;
  const dot = want.lastIndexOf('.');
  const bare = dot >= 0 ? want.slice(dot + 1) : want;
  const schemaInName = dot >= 0 ? want.slice(0, dot) : '';
  const schema = (schemaName || schemaInName).trim().toLowerCase();
  const raw = String(rawName || '').trim().toLowerCase();
  const qualified = String(qualifiedName || '').trim().toLowerCase();
  const nodeSchema = String(nodeSchemaName || '').trim().toLowerCase();
  const qualifiedHit = qualified === want || (!!schema && qualified === `${schema}.${bare}`);
  const bareHit = raw === bare || raw === want || qualified === bare;
  if (!qualifiedHit && !bareHit) return false;
  if (schema && nodeSchema && schema !== nodeSchema && !qualifiedHit) return false;
  return true;
}

function folderObjectMatches(
  data: any,
  objectKind: string,
  objectName: string,
  schemaName?: string,
): boolean {
  if (objectKind === 'tables') return tableDataMatches(data, objectName, schemaName);
  return programDataMatches(data, objectKind, objectName, schemaName);
}

/** 把定位路径上的节点显示出来，避免当前检索把目标表滤掉后看不到高亮。 */
function revealLocatePath(node: any) {
  let current = node;
  while (current) {
    current.visible = true;
    current = current.parent;
  }
}

/** 切换连接后树会重建。实例还在加载时先等完成，避免立刻定位误报找不到。 */
async function waitForTreeReady() {
  const started = Date.now();
  while (loading.value && Date.now() - started < 15_000) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!treeData.value.length) {
    await loadInstances(false);
    await nextTick();
  }
}

/**
 * 在指定分类目录里展开并找到对象。
 * 缓存列表里没有时再拉一次，避免刚建的对象定位失败。
 */
async function locateFolderObject(
  instanceName: string,
  objectKind: string,
  objectName: string,
  schemaName?: string,
) {
  const tree = treeRef.value;
  const folderKey = hasSchemaLayer.value && schemaName
    ? `${objectKind}-${instanceName}-${schemaName}`
    : `${objectKind}-${instanceName}`;
  let folder = findTreeNode(tree, folderKey);
  if (!folder) return null;
  await waitExpand(folder);
  let found = (folder.childNodes || []).find((child: any) =>
    folderObjectMatches(child.data, objectKind, objectName, schemaName),
  );
  if (!found) {
    await reloadFolder(objectKind, instanceName, false, schemaName);
    folder = findTreeNode(treeRef.value, folderKey);
    if (folder) await waitExpand(folder);
    found = (folder?.childNodes || []).find((child: any) =>
      folderObjectMatches(child.data, objectKind, objectName, schemaName),
    );
  }
  return found || null;
}

/**
 * 展开到表节点。
 * 有 Schema 层时先在已加载的 schema 里找表，再只展开命中的那一支；
 * 没有 Schema 层时展开 Tables，缓存里没有这张表就再拉一次。
 */
async function locateTableNode(
  insNode: any,
  instanceName: string,
  tableName: string,
  schemaName?: string,
) {
  return locateObjectNode(insNode, instanceName, tableName, schemaName, ['tables']);
}

/**
 * 在对象树里找表、视图或函数。
 * 选中名称时按 Tables → Views → Functions 查找；打开表页签只查 Tables。
 */
async function locateObjectNode(
  insNode: any,
  instanceName: string,
  objectName: string,
  schemaName?: string,
  kinds: string[] = ['tables', 'views', 'functions'],
) {
  const tree = treeRef.value;
  const enabledKinds = kinds.filter((kind) => {
    if (kind === 'tables') return true;
    if (kind === 'views') return capabilities.value.views;
    if (kind === 'functions') return capabilities.value.functions;
    return false;
  });
  if (hasSchemaLayer.value) {
    const collect = (hint?: string) => {
      const hits: Array<{ schemaNode: any; kind: string; hit: any }> = [];
      for (const schemaNode of insNode.childNodes || []) {
        for (const kind of enabledKinds) {
          const list = schemaNode.data?.objectNodes?.[kind] || [];
          const hit = list.find((item: any) => folderObjectMatches(item, kind, objectName, hint));
          if (hit) hits.push({ schemaNode, kind, hit });
        }
      }
      return hits;
    };
    // 先按 SQL 里的 schema 找；那里没有时再在其它 schema 里找同名对象。
    const hinted = (schemaName || '').trim().toLowerCase();
    const matches = collect(schemaName);
    const chosen = (hinted
      ? matches.find((item) => String(item.schemaNode.data?.schemaName || '').toLowerCase() === hinted)
      : null) || matches[0] || collect('')[0];
    if (!chosen) return null;
    await waitExpand(chosen.schemaNode);
    const folder = findTreeNode(
      tree,
      `${chosen.kind}-${instanceName}-${chosen.schemaNode.data.schemaName}`,
    );
    if (!folder) return null;
    await waitExpand(folder);
    return findTreeNode(tree, chosen.hit.id)
      || (folder.childNodes || []).find((child: any) =>
        folderObjectMatches(
          child.data,
          chosen.kind,
          objectName,
          chosen.schemaNode.data.schemaName,
        ),
      )
      || null;
  }

  for (const kind of enabledKinds) {
    const found = await locateFolderObject(instanceName, kind, objectName, schemaName);
    if (found) return found;
  }
  return null;
}

/**
 * 在对象树中定位：
 * - 有 objectName：展开实例 →（Schema）→ Tables/Views/Functions，高亮该对象
 * - 有 tableName：展开实例 →（Schema）→ Tables，高亮这张表
 * - 有 savedQueryId：展开实例 → Queries，高亮对应已保存查询
 */
async function locateTarget(opts: {
  instanceName?: string;
  schemaName?: string;
  savedQueryId?: number | string;
  tableName?: string;
  objectName?: string;
}) {
  const tree = treeRef.value;
  const instanceName = (opts.instanceName || '').trim();
  if (!tree) return;
  if (!instanceName) {
    ElMessage.warning('当前编辑器未选择数据库实例');
    return;
  }
  await waitForTreeReady();
  const hasQuery = opts.savedQueryId != null && opts.savedQueryId !== '';
  // 定位已保存查询前先刷新 Queries，并把新列表写回会话缓存
  if (hasQuery) {
    await reloadFolder('queries', instanceName, false);
  }
  const insKey = `ins-${instanceName}`;
  const insNode = findTreeNode(treeRef.value, insKey);
  if (!insNode) {
    ElMessage.warning(`左侧未找到${instanceLabel.value}：${instanceName}`);
    return;
  }

  await waitExpand(insNode);

  const objectName = (opts.objectName || '').trim();
  const tableName = (opts.tableName || '').trim();
  if (objectName || tableName) {
    const targetName = objectName || tableName;
    const targetNode = objectName
      ? await locateObjectNode(
        insNode,
        instanceName,
        objectName,
        (opts.schemaName || '').trim(),
      )
      : await locateTableNode(
        insNode,
        instanceName,
        tableName,
        (opts.schemaName || '').trim(),
      );
    if (!targetNode?.data?.id) {
      ElMessage.warning(objectName ? `左侧未找到对象：${targetName}` : `左侧未找到表：${targetName}`);
      applyLocateHighlight(insKey);
      refilterTree();
      return;
    }
    refilterTree();
    revealLocatePath(targetNode);
    applyLocateHighlight(targetNode.data.id);
    return;
  }

  if (!hasQuery) {
    return;
  }

  let folderKey = `queries-${instanceName}`;
  if (hasSchemaLayer.value) {
    const schemaName = (opts.schemaName || '').trim();
    let schemaNode = schemaName
      ? findTreeNode(tree, `schema-${instanceName}-${schemaName}`)
      : null;
    if (!schemaNode && opts.savedQueryId != null) {
      // 兼容旧保存查询：没有 schemaName 时依次展开 schema 定位。
      const instanceChildren = insNode.childNodes || [];
      for (const candidate of instanceChildren) {
        await waitExpand(candidate);
        const queryFolder = (candidate.childNodes || []).find(
          (child: any) => child.data?.objectKind === 'queries',
        );
        if (!queryFolder) continue;
        await waitExpand(queryFolder);
        if (findTreeNode(tree, `saved-${opts.savedQueryId}`)) {
          schemaNode = candidate;
          break;
        }
      }
    }
    if (!schemaNode) {
      ElMessage.warning('未找到查询所属 Schema');
      applyLocateHighlight(insKey);
      return;
    }
    await waitExpand(schemaNode);
    folderKey = `queries-${instanceName}-${schemaNode.data.schemaName}`;
  }
  const folderNode = findTreeNode(treeRef.value, folderKey);
  if (!folderNode) {
    ElMessage.warning('未找到 Queries 目录');
    applyLocateHighlight(insKey);
    return;
  }
  if (!folderNode.loaded || !folderNode.expanded) {
    await waitExpand(folderNode);
  }

  const queryKey = `saved-${opts.savedQueryId}`;
  const queryNode = findTreeNode(treeRef.value, queryKey);
  if (!queryNode) {
    ElMessage.warning('Queries 中未找到该已保存查询');
    applyLocateHighlight(folderKey);
    return;
  }
  applyLocateHighlight(queryKey);
  refilterTree();
}

/** 按当前关键字重新计算可见性，不展开目录。 */
function refilterTree() {
  applyTreeVisibility((props.filterText || '').trim());
}

/**
 * 检索前把范围内的目录展开并加载。
 * 选中实例时加载其下全部分类；选中 Tables 时只加载表。
 * 列表始终是完整数据，过滤只隐藏不匹配的节点，换范围后可以还原。
 */
async function ensureSearchScopeLoaded(scope: ObjectSearchScope) {
  const tree = treeRef.value;
  if (!tree) return;
  const instanceNode = findTreeNode(tree, `ins-${scope.instanceName}`);
  if (!instanceNode) return;
  await waitExpand(instanceNode);
  await nextTick();
  if (!hasSchemaLayer.value) {
    const available = (instanceNode.childNodes || [])
      .map((node: any) => node.data?.objectKind)
      .filter(Boolean);
    const kinds = foldersToSearch(scope, available);
    await Promise.all(
      kinds.map((kind) => waitExpand(findTreeNode(tree, `${kind}-${scope.instanceName}`))),
    );
    return;
  }
  const schemaName = scope.type === 'instance' ? '' : scope.schemaName || '';
  const schemaNodes = schemaName
    ? [findTreeNode(tree, `schema-${scope.instanceName}-${schemaName}`)].filter(Boolean)
    : [...(instanceNode.childNodes || [])];
  for (const schemaNode of schemaNodes) {
    await waitExpand(schemaNode);
    await nextTick();
    const available = (schemaNode.childNodes || [])
      .map((node: any) => node.data?.objectKind)
      .filter(Boolean);
    const kinds = foldersToSearch(scope, available);
    await Promise.all(
      kinds.map((kind) => {
        const folder = (schemaNode.childNodes || []).find(
          (node: any) => node.data?.objectKind === kind,
        );
        return waitExpand(folder);
      }),
    );
  }
}

/** 按当前选中节点加载检索范围，再交给 ElTree 只隐藏范围内不匹配的节点。 */
async function applyObjectSearch() {
  const seq = ++searchSeq;
  const keyword = (props.filterText || '').trim();
  const scope = keyword
    ? resolveObjectSearchScope(currentData.value, props.activeInstanceName)
    : null;
  if (keyword && scope) {
    await ensureSearchScopeLoaded(scope);
  }
  if (seq !== searchSeq) return;
  await nextTick();
  applyTreeVisibility(keyword);
}

/** 输入中的检索稍等一拍，避免每个字符都去展开目录；清空和切换选中项立即生效。 */
function scheduleObjectSearch(immediate = false) {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  const keyword = (props.filterText || '').trim();
  if (immediate || !keyword) {
    void applyObjectSearch();
    return;
  }
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void applyObjectSearch();
  }, 200);
}

/** 工具栏和空白处右键「刷新」：重新拉取实例列表，并清掉该连接已缓存的目录。 */
async function reload() {
  treeEpoch += 1;
  currentData.value = null;
  await loadInstances(true);
  await applyObjectSearch();
}

watch(
  () => props.filterText,
  () => scheduleObjectSearch(false),
);

watch(
  () => props.activeInstanceName,
  () => {
    // 用户已经在树上点过节点时，检索范围以树选中项为准
    if (currentData.value) return;
    if ((props.filterText || '').trim()) scheduleObjectSearch(true);
  },
);

watch(
  () => [props.dbConfigId, props.dbType],
  () => {
    treeEpoch += 1;
    clearLocateHighlight();
    currentData.value = null;
    void loadInstances(false).then(() => applyObjectSearch());
  },
);

onMounted(() => {
  void loadInstances(false).then(() => applyObjectSearch());
  document.addEventListener('mousedown', onDocMouseDown, true);
});

onBeforeUnmount(() => {
  clearLocateHighlight();
  if (searchTimer) clearTimeout(searchTimer);
  document.removeEventListener('mousedown', onDocMouseDown, true);
});

defineExpose({
  reload,
  reloadInstance,
  reloadQueries,
  reloadTables,
  reloadFolder,
  locateTarget,
  closeContextMenu: closeCtxMenu,
  openBlankContextMenu: onBlankContextMenu,
  /** 当前高亮节点，Ctrl+V 用来判断粘贴到哪个库。 */
  currentNode: () => treeRef.value?.getCurrentNode?.() || null,
});
</script>

<template>
  <div
    v-loading="loading"
    class="object-tree"
    @contextmenu="onBlankContextMenu"
  >
    <ElTree
      ref="treeRef"
      :data="treeData"
      :props="propsTree"
      node-key="id"
      lazy
      :load="loadNode"
      highlight-current
      :expand-on-click-node="false"
      @node-click="(data: any, node: any) => onNodeClick(data, node)"
      @node-contextmenu="(e: MouseEvent, data: any) => onNodeContextMenu(e, data)"
    >
      <!-- ElTree 无 node-dblclick，需在节点内容上自行绑定 -->
      <template #default="{ node, data }">
        <span
          class="tree-node-label"
          :class="{
            'is-locate-target':
              !!locateKey && String(data.id) === String(locateKey),
          }"
          @dblclick.stop="onNodeDblClick(data)"
        >
          <span class="tree-node-text">{{ formatNodeLabel(data, node) }}</span>
          <span
            v-if="
              data?.nodeType === 'instance' &&
              props.activeInstanceName &&
              data.instanceName === props.activeInstanceName
            "
            class="instance-active-dot"
            :title="$tr('当前 SQL 编辑器选中的库实例')"
          />
        </span>
      </template>
    </ElTree>
    <ObjectTreeContextMenu
      :visible="ctxMenu.visible"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :target-type="ctxMenu.targetType"
      :object-kind="ctxMenu.objectKind"
      :instance-label="instanceLabel"
      :can-manage-instance="capabilities.manageInstance"
      :can-alter-database="canAlterDatabase"
      @close="closeCtxMenu"
      @action="onCtxAction"
    />
  </div>
</template>

<style scoped>
.object-tree {
  flex: 1;
  min-height: 0;
  padding: 4px;
  overflow: auto;
}
.tree-node-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tree-node-text {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.instance-active-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-color-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-success) 28%, transparent);
}
.tree-node-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--vc-ui-font-size, 13px);
  user-select: none;
}
/* 定位高亮：跟随 Element Plus 主题色（亮/暗模式均可用） */
.tree-node-label.is-locate-target {
  padding: 0 6px;
  border-radius: 4px;
  color: var(--el-color-primary);
  background-color: var(--el-color-primary-light-8);
  box-shadow: inset 0 0 0 1px var(--el-color-primary-light-5);
  animation: locate-pulse 1s ease-in-out 2;
}
@keyframes locate-pulse {
  0%,
  100% {
    background-color: var(--el-color-primary-light-8);
  }
  50% {
    background-color: var(--el-color-primary-light-7);
  }
}
</style>
