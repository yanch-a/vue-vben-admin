<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { Page } from '@vben/common-ui';

import {
  ArrowLeft, Close, DataAnalysis, Delete, Edit, Expand, Fold, Folder, Key, Monitor,
  Plus, Promotion, Refresh, Search, SwitchButton, User,
} from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';

import {
  deleteRedisConnection, deleteRedisDirectory, deleteRedisKey, executeRedisCommand, getRedisDatabases,
  getRedisInfo, getRedisKey, listRedisGrants, redisConnections, replaceRedisGrants, saveRedisConnection,
  saveRedisKey, scanRedisKeys, searchRedisGrantCandidates, testRedisConnection, updateRedisKeyMeta,
} from '#/api/visual/redisConsole';
import { listMemberUserGroups } from '#/api/visual/vq';
import { translateUiText } from '#/locales/ui-text';

defineOptions({ name: 'RedisConsole' });
const router = useRouter();
const connections = ref<any[]>([]);
const activeId = ref<any>();
const active = computed(() => connections.value.find((item) => item.id === activeId.value));
const database = ref(0);
const mode = ref<'browser' | 'cli'>('browser');
const databaseStats = ref<Array<{ database: number; keyCount: number }>>([]);
const databaseStatsLoading = ref(false);
const databaseStatsError = ref('');
const keyPattern = ref('*');
const keys = ref<any[]>([]);
const keyScanTruncated = ref(false);
const keyScanLimit = ref(500);
/** 切换连接、库或再次扫描时递增，用来丢弃已经过期的扫描结果。 */
let keyLoadSeq = 0;
/** 连续点开不同键时递增，避免慢请求把编辑区刷回上一个键。 */
let keyReadSeq = 0;
type KeyTreeNode = {
  children?: KeyTreeNode[];
  id: string;
  isFolder: boolean;
  javaSerializedKey?: boolean;
  key?: string;
  keyBase64?: string;
  label: string;
  prefix?: string;
  ttlSeconds?: number;
  type?: string;
};

/** Spring / 本项目的 Redis 键用双冒号分层，例如 cache::user::1001。按单冒号切会把 :: 切出空目录。 */
const KEY_SEPARATOR = '::';

/** 树节点的 prefix 带完整分隔符，删除目录时按这个前缀匹配。 */
const keyTree = computed<KeyTreeNode[]>(() => {
  const root: KeyTreeNode[] = [];
  for (const item of keys.value) {
    const parts = String(item.key).split(KEY_SEPARATOR);
    let level = root;
    let path = '';
    for (let index = 0; index < parts.length - 1; index++) {
      const part = parts[index] || '(空)';
      path += `${parts[index]}${KEY_SEPARATOR}`;
      let folder = level.find((node) => node.isFolder && node.prefix === path);
      if (!folder) {
        folder = { id: `folder:${path}`, isFolder: true, label: part, prefix: path, children: [] };
        level.push(folder);
      }
      level = folder.children!;
    }
    level.push({
      id: `key:${item.keyBase64 || item.key}`,
      isFolder: false,
      key: item.key,
      keyBase64: item.keyBase64,
      javaSerializedKey: Boolean(item.javaSerializedKey),
      label: parts[parts.length - 1] || item.key,
      ttlSeconds: item.ttlSeconds,
      type: item.type,
    });
  }
  const sortNodes = (nodes: KeyTreeNode[]) => {
    nodes.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.label.localeCompare(b.label, 'zh-CN'));
    nodes.forEach((node) => node.children && sortNodes(node.children));
  };
  sortNodes(root);
  return root;
});
const loadingKeys = ref(false);
const selectedKey = ref('');
const keyLoading = ref(false);
const keyForm = reactive({ key: '', type: 'STRING', ttlSeconds: -1 as null | number, content: '' });
const originalKey = ref('');
/** 原始键字节的 Base64，二进制 / Java 序列化键必须用它操作，不能从展示文本重算。 */
const originalKeyBase64 = ref('');
const javaSerializedKey = ref(false);
const javaSerializedValue = ref(false);
const keyHint = ref('');
const valueHint = ref('');
const keyTruncated = ref(false);
const savingKey = ref(false);

const connectionVisible = ref(false);
const connectionSaving = ref(false);
const connectionForm = reactive({
  id: undefined as any, connectionName: '', mode: 'STANDALONE', hostName: '127.0.0.1', port: 6379,
  clusterNodes: '', username: '', password: '', tlsEnabled: 0, timeoutMs: 5000, databaseCount: 16, orderNum: 0,
  valueCharset: 'UTF-8', displayMode: 'TEXT', isPublic: 0,
});
const encodingLabel = computed(() => {
  if (!active.value) return '';
  return `${active.value.valueCharset || 'UTF-8'} · ${active.value.displayMode || 'TEXT'}`;
});

const command = ref('');
const commandLoading = ref(false);
/** 清空当前 DB 的进行中状态，避免确认后重复提交 FLUSHDB。 */
const flushingDb = ref(false);
const cliLines = ref<Array<{ command: string; database: number; error?: boolean; output: string; }>>([]);
const commandHistory = ref<string[]>([]);
const historyIndex = ref(-1);
const terminalOutput = ref<HTMLElement>();
const commandInput = ref<any>();

const connectionPaneVisible = ref(true);
const connectionWidth = ref(220);
const keyListWidth = ref(300);
const resizeState = reactive({ kind: '' as '' | 'connections' | 'keys', startX: 0, startWidth: 0 });
const workspaceStyle = computed(() => {
  const columns: string[] = [];
  if (connectionPaneVisible.value) columns.push(`${connectionWidth.value}px`, '5px');
  if (mode.value === 'browser') columns.push(`${keyListWidth.value}px`, '5px', 'minmax(300px, 1fr)');
  else columns.push('minmax(360px, 1fr)');
  return { gridTemplateColumns: columns.join(' ') };
});

const contextMenu = reactive({ visible: false, x: 0, y: 0, item: null as any });
const keyContextMenu = reactive({ visible: false, x: 0, y: 0, item: null as KeyTreeNode | null });
const connectionSort = ref<'manual' | 'nameAsc' | 'nameDesc'>('manual');
const sortedConnections = computed(() => {
  const list = [...connections.value];
  if (connectionSort.value === 'nameAsc') return list.sort((a, b) => String(a.connectionName).localeCompare(String(b.connectionName), 'zh-CN'));
  if (connectionSort.value === 'nameDesc') return list.sort((a, b) => String(b.connectionName).localeCompare(String(a.connectionName), 'zh-CN'));
  return list.sort((a, b) => Number(a.orderNum || 0) - Number(b.orderNum || 0));
});
const infoVisible = ref(false);
const infoLoading = ref(false);
const infoTitle = ref('Redis 信息');
const infoText = ref('');

function unbox(res: any) { return res?.data ?? res; }
const dbOptions = computed(() => {
  if (databaseStats.value.length) return databaseStats.value;
  const count = active.value?.mode === 'CLUSTER' ? 1 : (active.value?.databaseCount || 16);
  const all = Array.from({ length: count }, (_, index) => ({ database: index, keyCount: -1 }));
  // 受限授权只列出可访问的 DB；统计接口本身也只返回这些 DB。
  const allowed = active.value?.accessibleDatabases;
  return Array.isArray(allowed) ? all.filter((item) => allowed.includes(item.database)) : all;
});
/** 打开连接时默认进入第一个可访问的 DB，避免受限用户落在无权的 DB 0。 */
function firstAccessibleDatabase(item: any) {
  const allowed = item?.accessibleDatabases;
  return Array.isArray(allowed) && allowed.length ? Number(allowed[0]) : 0;
}
const writable = computed(() => Boolean(active.value?.writable));
const cliPrompt = computed(() => `redis[${database.value}]>`);

async function loadConnections(selectId?: any) {
  connections.value = unbox(await redisConnections()) || [];
  if (selectId) activeId.value = selectId;
  if (!connections.value.some((item) => item.id === activeId.value)) activeId.value = connections.value[0]?.id;
}

async function loadDatabaseStats() {
  if (!activeId.value) { databaseStats.value = []; return; }
  const connectionId = activeId.value;
  databaseStatsLoading.value = true;
  databaseStatsError.value = '';
  try {
    const payload = unbox(await getRedisDatabases(connectionId));
    if (!Array.isArray(payload)) throw new TypeError('Redis DB 统计返回格式不正确');
    if (activeId.value !== connectionId) return;
    databaseStats.value = payload
      .map((item: any) => ({ database: Number(item.database), keyCount: Number(item.keyCount) }))
      .filter((item) => Number.isInteger(item.database) && Number.isFinite(item.keyCount));
  } catch (error: any) {
    if (activeId.value === connectionId) {
      databaseStats.value = [];
      databaseStatsError.value = cleanCommandError(error) || '统计失败';
    }
    throw error;
  } finally {
    if (activeId.value === connectionId) databaseStatsLoading.value = false;
  }
}

function databaseOptionLabel(item: { database: number; keyCount: number }) {
  if (item.keyCount >= 0) return `DB ${item.database} · ${item.keyCount} keys`;
  if (databaseStatsLoading.value) return `DB ${item.database} · 统计中`;
  if (databaseStatsError.value) return `DB ${item.database} · 统计失败`;
  return `DB ${item.database}`;
}

function refreshStatsOnOpen(visible: boolean) {
  if (visible && activeId.value && !databaseStatsLoading.value) {
    loadDatabaseStats().catch(() => undefined);
  }
}

async function loadKeys() {
  if (!activeId.value) {
    keys.value = [];
    keyScanTruncated.value = false;
    return;
  }
  const requestId = ++keyLoadSeq;
  const connectionId = activeId.value;
  const selectedDatabase = database.value;
  loadingKeys.value = true;
  const stillCurrent = () => requestId === keyLoadSeq
    && activeId.value === connectionId
    && database.value === selectedDatabase;
  try {
    const result = unbox(await scanRedisKeys(connectionId, selectedDatabase, keyPattern.value || '*')) ?? {};
    if (!stillCurrent()) return;
    // 兼容旧接口直接返回数组；新接口在超出上限时带 truncated。
    const list = Array.isArray(result) ? result : (result.keys || []);
    keys.value = list;
    keyScanTruncated.value = !Array.isArray(result) && Boolean(result.truncated);
    keyScanLimit.value = Number(result.limit) > 0 ? Number(result.limit) : list.length;
  } catch (error: any) {
    if (!stillCurrent()) return;
    keys.value = [];
    keyScanTruncated.value = false;
    ElMessage.error(cleanCommandError(error) || '加载 Redis 键失败');
  } finally {
    if (stillCurrent()) loadingKeys.value = false;
  }
}

/** 叶子节点点击：用槽位里的完整节点数据，并阻止与 node-click 重复触发。 */
function onLeafKeyClick(item: KeyTreeNode, event: MouseEvent) {
  if (item.isFolder) return;
  event.stopPropagation();
  // 叶子点击会截断冒泡，文档上的 click 监听收不到，必须在这里收起右键删除菜单。
  closeContextMenu();
  selectKey(item);
}

/**
 * 从树节点或扫描列表解析原始 keyBase64。
 * 乱码/二进制键的展示文本不能再 TextEncoder，否则字节对不上，服务端会报键不存在。
 */
function resolveKeyBase64(item: any): string {
  if (item?.keyBase64) return String(item.keyBase64);
  // ElTree 有时把业务字段挂在 data 上，兼容一层。
  if (item?.data?.keyBase64) return String(item.data.keyBase64);
  const displayKey = item?.key ?? item?.data?.key;
  if (displayKey != null) {
    const matched = keys.value.find((row) => row.keyBase64 && row.key === displayKey);
    if (matched?.keyBase64) return String(matched.keyBase64);
  }
  return '';
}

async function selectKey(raw: any) {
  const item = raw?.isFolder != null || raw?.keyBase64 || raw?.key ? raw : (raw?.data || raw);
  if (!item || item.isFolder) return;
  const requestedKeyBase64 = resolveKeyBase64(item);
  if (!requestedKeyBase64) {
    ElMessage.error('该键缺少原始字节标识（keyBase64），请刷新键列表后再点开；不要用乱码文本当键名查询');
    return;
  }
  const requestId = ++keyReadSeq;
  const connectionId = activeId.value;
  const selectedDatabase = database.value;
  selectedKey.value = item.key;
  keyLoading.value = true;
  const stillCurrent = () => requestId === keyReadSeq
    && activeId.value === connectionId
    && database.value === selectedDatabase;
  try {
    const data = unbox(await getRedisKey(connectionId, selectedDatabase, requestedKeyBase64));
    if (!stillCurrent()) return;
    originalKey.value = data.key;
    originalKeyBase64.value = data.keyBase64 || requestedKeyBase64;
    keyForm.key = data.key; keyForm.type = data.type; keyForm.ttlSeconds = data.ttlSeconds;
    keyTruncated.value = Boolean(data.truncated);
    javaSerializedKey.value = Boolean(data.javaSerializedKey);
    javaSerializedValue.value = Boolean(data.javaSerializedValue);
    keyHint.value = data.keyHint || '';
    valueHint.value = data.valueHint || '';
    if (data.type === 'STRING') keyForm.content = data.value ?? '';
    else if (data.type === 'HASH') keyForm.content = JSON.stringify(data.entries || {}, null, 2);
    else if (data.type === 'ZSET') keyForm.content = JSON.stringify(data.scoredValues || {}, null, 2);
    else keyForm.content = JSON.stringify(data.values || [], null, 2);
    if (data.truncated) ElMessage.warning('集合内容超过服务端展示上限，当前只显示前 500 项');
  } catch (error: any) {
    if (stillCurrent()) ElMessage.error(cleanCommandError(error) || '读取 Redis 键失败');
  } finally {
    if (stillCurrent()) keyLoading.value = false;
  }
}

function newKey() {
  // 作废进行中的读键请求，避免切库后加载圈停不下来，或旧内容写回编辑区。
  keyReadSeq += 1;
  keyLoading.value = false;
  selectedKey.value = '';
  originalKey.value = '';
  originalKeyBase64.value = '';
  javaSerializedKey.value = false;
  javaSerializedValue.value = false;
  keyHint.value = '';
  valueHint.value = '';
  keyTruncated.value = false;
  Object.assign(keyForm, { key: '', type: 'STRING', ttlSeconds: -1, content: '' });
}

function buildKeyPayload(overwrite: boolean) {
  const payload: any = {
    key: keyForm.key,
    type: keyForm.type,
    ttlSeconds: keyForm.ttlSeconds,
    overwrite,
    // TEXT 模式下把展开后的 JDK 序列化字符串按原格式写回，避免破坏 Spring RedisTemplate 数据。
    javaSerializedKey: javaSerializedKey.value && (active.value?.displayMode || 'TEXT') === 'TEXT',
    javaSerializedValue: javaSerializedValue.value && (active.value?.displayMode || 'TEXT') === 'TEXT',
  };
  if (keyForm.type === 'STRING') payload.value = keyForm.content;
  else if (keyForm.type === 'HASH') payload.entries = JSON.parse(keyForm.content || '{}');
  else if (keyForm.type === 'ZSET') payload.scoredValues = JSON.parse(keyForm.content || '{}');
  else payload.values = JSON.parse(keyForm.content || '[]');
  return payload;
}

async function persistKey() {
  if (!writable.value) return ElMessage.warning('当前连接为只读');
  if (!keyForm.key.trim()) return ElMessage.warning('键名不能为空');
  if (keyTruncated.value) return ElMessage.warning('当前集合只加载了部分内容，请使用命令行编辑，避免覆盖未显示的数据');
  // 编辑已有键时必须持有原始 keyBase64；二进制/JDK 键不能用展示文本回算。
  if (originalKey.value && !originalKeyBase64.value) {
    return ElMessage.error('缺少原始键字节标识，请从左侧重新点开该键后再保存');
  }
  savingKey.value = true;
  try {
    // 先完成 JSON 解析和前端校验，再执行重命名，避免格式错误造成“键已改名但保存失败”。
    const payload = buildKeyPayload(Boolean(originalKeyBase64.value || originalKey.value));
    if (originalKey.value && originalKey.value !== keyForm.key) {
      const renamed = unbox(await updateRedisKeyMeta(activeId.value, database.value, originalKeyBase64.value, {
        newKey: keyForm.key, ttlSeconds: keyForm.ttlSeconds,
      }));
      originalKey.value = renamed?.key ?? keyForm.key;
      if (!renamed?.keyBase64) throw new Error('重命名成功但未返回 keyBase64，请刷新后重试');
      originalKeyBase64.value = renamed.keyBase64;
      javaSerializedKey.value = Boolean(renamed?.javaSerializedKey ?? javaSerializedKey.value);
    }
    const saved = unbox(await saveRedisKey(activeId.value, database.value, payload));
    ElMessage.success('键值已保存');
    originalKey.value = saved?.key ?? keyForm.key;
    // 优先用服务端返回的原始字节；新建纯文本键才允许本地按展示文本编码。
    originalKeyBase64.value = saved?.keyBase64 || originalKeyBase64.value
      || ((active.value?.displayMode || 'TEXT') === 'TEXT' && !payload.javaSerializedKey
        ? toKeyBase64(originalKey.value)
        : '');
    if (!originalKeyBase64.value) {
      throw new Error('保存成功但未返回 keyBase64，请刷新键列表后重新打开');
    }
    javaSerializedKey.value = Boolean(saved?.javaSerializedKey);
    javaSerializedValue.value = Boolean(saved?.javaSerializedValue);
    await Promise.all([loadKeys(), loadDatabaseStats()]);
  } catch (error: any) { ElMessage.error(error?.message || '内容格式错误，请检查 JSON'); }
  finally { savingKey.value = false; }
}

async function removeKey() {
  const key = originalKey.value || keyForm.key; if (!key) return;
  if (!originalKeyBase64.value) {
    return ElMessage.error('缺少原始键字节标识，请从左侧重新点开该键后再删除');
  }
  await ElMessageBox.confirm(`确认删除键「${key}」？`, '删除 Redis 键', { type: 'warning' });
  await deleteRedisKey(activeId.value, database.value, originalKeyBase64.value);
  ElMessage.success('已删除'); newKey();
  await Promise.all([loadKeys(), loadDatabaseStats()]);
}

/** 把 UTF-8 键转为 URL-safe Base64，与后端 keyBase64 协议一致。 */
function toKeyBase64(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function openKeyMenu(event: MouseEvent, item: KeyTreeNode) {
  keyContextMenu.item = item;
  keyContextMenu.x = Math.max(4, Math.min(event.clientX, window.innerWidth - 210));
  keyContextMenu.y = Math.max(4, Math.min(event.clientY, window.innerHeight - 90));
  keyContextMenu.visible = true;
}

/** 右键删除：目录走前缀批量删除，叶子节点只删除当前键。 */
async function removeTreeNode(item: KeyTreeNode | null) {
  if (!item || !writable.value) return;
  keyContextMenu.visible = false;
  if (item.isFolder) {
    await ElMessageBox.confirm(`确认删除目录「${item.prefix}」下的全部 Redis 键？此操作不可恢复。`, '删除 Redis 目录', { type: 'warning' });
    const result = unbox(await deleteRedisDirectory(activeId.value, database.value, toKeyBase64(item.prefix || '')));
    ElMessage.success(`已删除 ${result?.deleted ?? 0} 个键`);
  } else {
    await ElMessageBox.confirm(`确认删除键「${item.key}」？`, '删除 Redis 键', { type: 'warning' });
    const keyRef = resolveKeyBase64(item);
    if (!keyRef) return ElMessage.error('无法定位该键的原始字节，请刷新后重试');
    await deleteRedisKey(activeId.value, database.value, keyRef);
    ElMessage.success('已删除');
  }
  newKey();
  await Promise.all([loadKeys(), loadDatabaseStats()]);
}

function resetConnection() {
  Object.assign(connectionForm, {
    id: undefined, connectionName: '', mode: 'STANDALONE', hostName: '127.0.0.1', port: 6379,
    clusterNodes: '', username: '', password: '', tlsEnabled: 0, timeoutMs: 5000, databaseCount: 16,
    orderNum: 0, valueCharset: 'UTF-8', displayMode: 'TEXT', isPublic: 0,
  });
}
function createConnection() { resetConnection(); connectionVisible.value = true; }
function editConnection(item: any) {
  resetConnection();
  Object.assign(connectionForm, item, {
    password: '',
    valueCharset: item?.valueCharset || 'UTF-8',
    displayMode: item?.displayMode || 'TEXT',
  });
  connectionVisible.value = true;
}
async function persistConnection() {
  if (!connectionForm.connectionName.trim()) return ElMessage.warning('请输入连接名称');
  connectionSaving.value = true;
  try {
    const saved = unbox(await saveRedisConnection({ ...connectionForm }));
    ElMessage.success('连接已保存');
    connectionVisible.value = false;
    await loadConnections(saved?.id);
    // 编码配置影响键值展示，保存后立刻按新规则重扫。
    if (saved?.id === activeId.value) {
      newKey();
      await loadKeys();
    }
  } finally { connectionSaving.value = false; }
}
async function testConnection(item: any) { const result = unbox(await testRedisConnection(item.id)); ElMessage.success(`连接正常: ${result?.message || 'PONG'}`); }
async function removeConnection(item: any) {
  try {
    await ElMessageBox.confirm(`确认删除连接「${item.connectionName}」？`, '删除连接', { type: 'warning' });
  } catch {
    return; // 用户取消确认框
  }
  await deleteRedisConnection(item.id);
  if (activeId.value === item.id) activeId.value = undefined;
  ElMessage.success('连接已删除');
  await loadConnections();
}

function activateConnection(item: any) {
  activeId.value = item.id;
  closeContextMenu();
}

function closeConnection(item: any) {
  if (item?.id === activeId.value) {
    activeId.value = undefined;
    ElMessage.success('连接已关闭');
  } else {
    ElMessage.info('该连接当前未打开');
  }
  closeContextMenu();
}

async function refreshConnection(item: any) {
  activeId.value = item.id;
  closeContextMenu();
  await Promise.all([loadConnections(item.id), loadDatabaseStats(), loadKeys()]);
  ElMessage.success('已刷新');
}

/** 命令行输入框重新聚焦（ElInput 被 disabled 后会失焦，需在恢复后手动 focus） */
async function focusCommandInput() {
  await nextTick();
  const input = commandInput.value;
  if (typeof input?.focus === 'function') {
    input.focus();
    return;
  }
  input?.input?.focus?.();
}

async function openCli(item: any) {
  activeId.value = item.id;
  mode.value = 'cli';
  closeContextMenu();
  await focusCommandInput();
}

function formatRedisInfo(data: any) {
  if (!data || typeof data !== 'object') return String(data ?? '');
  const sections: string[] = [`mode: ${data.mode || '-'}`];
  if (data.server) {
    sections.push('', ...Object.entries(data.server).map(([key, value]) => `${key}: ${value}`));
  }
  if (data.nodes) {
    for (const [node, values] of Object.entries(data.nodes as Record<string, any>)) {
      sections.push('', `[${node}]`);
      sections.push(...Object.entries(values || {}).map(([key, value]) => `${key}: ${value}`));
    }
  }
  return sections.join('\n');
}

async function showRedisInfo(item: any) {
  closeContextMenu();
  infoVisible.value = true;
  infoLoading.value = true;
  infoTitle.value = `${item.connectionName} · Redis 信息`;
  infoText.value = '';
  try { infoText.value = formatRedisInfo(unbox(await getRedisInfo(item.id))); }
  finally { infoLoading.value = false; }
}

function openConnectionMenu(event: MouseEvent, item: any) {
  contextMenu.item = item;
  contextMenu.x = Math.max(4, Math.min(event.clientX, window.innerWidth - 190));
  contextMenu.y = Math.max(4, Math.min(event.clientY, window.innerHeight - 300));
  contextMenu.visible = true;
}

function closeContextMenu() { contextMenu.visible = false; keyContextMenu.visible = false; }

/**
 * 点在菜单外时收起连接菜单和键删除菜单。
 * 使用捕获阶段，避免树节点 click.stop 把冒泡截掉后菜单一直留着。
 */
function onDocumentClick(event: MouseEvent) {
  const target = event.target;
  if (target instanceof Element && target.closest('.connection-menu')) return;
  closeContextMenu();
}

// ---------- 连接授权（与数据库连接的“权限分配”一致：按会员授权，所有者/管理员天然拥有全部权限） ----------
type RedisGrantRow = {
  allowedDatabases: number[];
  canUse: number;
  canWrite: number;
  memberUserId: number | string;
  realName: string;
  userName: string;
};
const grantVisible = ref(false);
const grantLoading = ref(false);
const grantSaving = ref(false);
const grantConnection = ref<any>(null);
const grantRows = ref<RedisGrantRow[]>([]);
const grantBaselineIds = ref<string[]>([]);
const grantKeyword = ref('');
const grantGroupId = ref<any>(null);
const grantGroups = ref<any[]>([]);
const grantCandidates = ref<any[]>([]);
const grantCandidateLoading = ref(false);
const grantDatabaseOptions = computed(() => {
  const item = grantConnection.value;
  if (!item || item.mode === 'CLUSTER') return [0];
  return Array.from({ length: Number(item.databaseCount) || 16 }, (_, index) => index);
});

async function openGrantDialog(item: any) {
  if (!item?.manageable) return;
  grantConnection.value = item;
  grantRows.value = [];
  grantBaselineIds.value = [];
  grantKeyword.value = '';
  grantGroupId.value = null;
  grantCandidates.value = [];
  grantVisible.value = true;
  grantLoading.value = true;
  try {
    const [groups, grants] = await Promise.all([
      listMemberUserGroups().then(unbox).catch(() => []),
      listRedisGrants(item.id).then(unbox),
    ]);
    grantGroups.value = Array.isArray(groups) ? groups : [];
    grantRows.value = (Array.isArray(grants) ? grants : []).map((grant: any) => ({
      memberUserId: grant.memberUserId,
      userName: grant.userName || String(grant.memberUserId),
      realName: grant.realName || '',
      canUse: grant.canUse === 0 ? 0 : 1,
      canWrite: grant.canWrite === 1 ? 1 : 0,
      allowedDatabases: parseAllowedDatabases(grant.allowedDatabases),
    }));
    grantBaselineIds.value = grantRows.value.map((row) => String(row.memberUserId));
  } catch (error: any) {
    ElMessage.error(cleanCommandError(error) || '加载授权信息失败');
  } finally {
    grantLoading.value = false;
  }
}

/** 后端存 JSON 数组字符串，空 / * 表示全部 DB。 */
function parseAllowedDatabases(raw: any): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter((value) => Number.isInteger(value));
  if (!raw || raw === '*') return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.map(Number).filter((value) => Number.isInteger(value)) : [];
  } catch {
    return [];
  }
}

function isGrantedUser(user: any) {
  const id = user?.id ?? user?.memberUserId;
  return id != null && grantRows.value.some((row) => String(row.memberUserId) === String(id));
}

async function searchGrantCandidates() {
  if (!grantConnection.value) return;
  grantCandidateLoading.value = true;
  try {
    const keyword = grantKeyword.value.trim();
    const list = unbox(await searchRedisGrantCandidates(grantConnection.value.id, {
      keyword: keyword || undefined,
      groupId: grantGroupId.value || undefined,
    }));
    grantCandidates.value = Array.isArray(list) ? list.filter((user: any) => user?.id != null) : [];
    if (!grantCandidates.value.length) ElMessage.info('没有找到匹配的用户');
  } catch (error: any) {
    grantCandidates.value = [];
    ElMessage.error(cleanCommandError(error) || '搜索用户失败');
  } finally {
    grantCandidateLoading.value = false;
  }
}

function addGrantUser(user: any) {
  if (isGrantedUser(user)) return ElMessage.info('该用户已在授权列表中');
  if (String(user.id) === String(grantConnection.value?.ownerUserId)) {
    return ElMessage.info('连接所有者默认拥有全部权限，无需授权');
  }
  grantRows.value.push({
    memberUserId: user.id,
    userName: user.userName || String(user.id),
    realName: user.realName || '',
    canUse: 1,
    canWrite: 0,
    allowedDatabases: [],
  });
}

function removeGrantUser(memberUserId: number | string) {
  grantRows.value = grantRows.value.filter((row) => String(row.memberUserId) !== String(memberUserId));
}

/** 打开可写时自动打开可用；关闭可用时同步关闭可写，避免矛盾授权。 */
function onGrantWriteChange(row: RedisGrantRow, value: boolean | number | string) {
  if (Number(value) === 1) row.canUse = 1;
}
function onGrantUseChange(row: RedisGrantRow, value: boolean | number | string) {
  if (Number(value) === 0) row.canWrite = 0;
}

async function persistGrants() {
  const connection = grantConnection.value;
  if (!connection) return;
  const rows = [...new Map(grantRows.value.map((row) => [String(row.memberUserId), row])).values()];
  const nextIds = new Set(rows.map((row) => String(row.memberUserId)));
  const removed = grantBaselineIds.value.filter((id) => !nextIds.has(id));
  if (removed.length) {
    try {
      await ElMessageBox.confirm(
        rows.length ? `将移除 ${removed.length} 个已授权用户，确定保存？` : '将清空该连接的全部用户授权，确定保存？',
        '授权变更确认',
        { type: 'warning', confirmButtonText: '确定保存', cancelButtonText: '取消' },
      );
    } catch {
      return;
    }
  }
  grantSaving.value = true;
  try {
    await replaceRedisGrants(connection.id, rows.map((row) => ({
      memberUserId: row.memberUserId,
      canUse: row.canUse ? 1 : 0,
      canWrite: row.canWrite ? 1 : 0,
      allowedDatabases: connection.mode === 'CLUSTER' ? [] : row.allowedDatabases,
    })));
    ElMessage.success('授权已保存');
    grantVisible.value = false;
  } finally {
    grantSaving.value = false;
  }
}

function startResize(kind: 'connections' | 'keys', event: PointerEvent) {
  if (event.button !== 0 || window.innerWidth < 720) return;
  resizeState.kind = kind;
  resizeState.startX = event.clientX;
  resizeState.startWidth = kind === 'connections' ? connectionWidth.value : keyListWidth.value;
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  window.addEventListener('pointermove', resizePane);
  window.addEventListener('pointerup', stopResize);
  (event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId);
}

function resizePane(event: PointerEvent) {
  const width = resizeState.startWidth + event.clientX - resizeState.startX;
  if (resizeState.kind === 'connections') connectionWidth.value = Math.max(50, Math.min(520, width));
  if (resizeState.kind === 'keys') keyListWidth.value = Math.max(180, Math.min(680, width));
}

function stopResize() {
  if (!resizeState.kind) return;
  localStorage.setItem('lemon-redis-connection-width', String(connectionWidth.value));
  localStorage.setItem('lemon-redis-key-width', String(keyListWidth.value));
  resizeState.kind = '';
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
  window.removeEventListener('pointermove', resizePane);
  window.removeEventListener('pointerup', stopResize);
}

function toggleConnectionPane() {
  connectionPaneVisible.value = !connectionPaneVisible.value;
  localStorage.setItem('lemon-redis-connections-visible', String(connectionPaneVisible.value));
}

function formatCommandOutput(output: any): string {
  if (output === null || output === undefined) return '(nil)';
  if (Array.isArray(output)) {
    if (!output.length) return '(empty array)';
    return output.map((item, index) => `${index + 1}) ${formatCommandOutput(item)}`).join('\n');
  }
  if (typeof output === 'object') return JSON.stringify(output, null, 2);
  return String(output);
}

function cleanCommandError(error: any): string {
  let message = String(error?.msg || error?.message || '命令执行失败').trim();
  const marker = 'RedisCommandExecutionException:';
  if (message.includes(marker)) message = message.slice(message.lastIndexOf(marker) + marker.length).trim();
  message = message.replace(/^Redis 操作失败:\s*/, '').replace(/^ERR\s+/, '');
  return message || '命令执行失败';
}

/**
 * 清空当前选中的 Redis DB。
 * 弹窗里必须输入大写 Y 并点确定才会发送 FLUSHDB；取消、关闭或输错都不会执行。
 */
async function flushCurrentDatabase() {
  if (!active.value?.manageable || flushingDb.value || !activeId.value) return;
  const connectionId = activeId.value;
  const targetDatabase = database.value;
  const connectionName = String(active.value.connectionName || '');
  try {
    await ElMessageBox.prompt(
      `${connectionName} / DB ${targetDatabase}\n${translateUiText('将清空当前 DB 的全部键，此操作不可恢复。请输入大写 Y 后点击确定。')}`,
      'Flush DB',
      {
        type: 'warning',
        confirmButtonText: translateUiText('确定'),
        cancelButtonText: translateUiText('取消'),
        inputPlaceholder: 'Y',
        inputPattern: /^Y$/,
        inputErrorMessage: translateUiText('请输入大写 Y 才能继续'),
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }
  // 确认框打开期间如果已经切走连接或 DB，不能把清空打到新的目标上。
  if (activeId.value !== connectionId || database.value !== targetDatabase) {
    ElMessage.warning(translateUiText('当前连接或 DB 已切换，已取消清空'));
    return;
  }
  flushingDb.value = true;
  try {
    const result = unbox(await executeRedisCommand(connectionId, targetDatabase, 'FLUSHDB', true));
    const output = result && Object.prototype.hasOwnProperty.call(result, 'output') ? result.output : result;
    cliLines.value.push({
      command: 'FLUSHDB',
      database: targetDatabase,
      output: formatCommandOutput(output),
    });
    if (activeId.value !== connectionId || database.value !== targetDatabase) return;
    newKey();
    ElMessage.success(translateUiText(`已清空 DB ${targetDatabase}`));
    try { await loadDatabaseStats(); } catch { /* 数量统计失败不影响已经完成的清空。 */ }
    await loadKeys();
    if (mode.value === 'cli') await scrollTerminalToEnd();
  } catch (error: any) {
    const message = cleanCommandError(error);
    cliLines.value.push({ command: 'FLUSHDB', database: targetDatabase, output: message, error: true });
    ElMessage.error(message);
    if (mode.value === 'cli') await scrollTerminalToEnd();
  } finally {
    flushingDb.value = false;
  }
}

async function scrollTerminalToEnd() {
  await nextTick();
  if (terminalOutput.value) terminalOutput.value.scrollTop = terminalOutput.value.scrollHeight;
}

async function runCommand(allowDangerous = false) {
  const value = command.value.trim(); if (!value || !activeId.value) return;
  const executionDatabase = database.value;
  let refreshStats = false;
  if (!allowDangerous) {
    commandHistory.value = [value, ...commandHistory.value.filter((item) => item !== value)].slice(0, 100);
    historyIndex.value = -1;
  }
  commandLoading.value = true;
  try {
    const result = unbox(await executeRedisCommand(activeId.value, executionDatabase, value, allowDangerous));
    const output = result && Object.prototype.hasOwnProperty.call(result, 'output') ? result.output : result;
    cliLines.value.push({ command: value, database: executionDatabase, output: formatCommandOutput(output) });
    historyIndex.value = -1;
    command.value = '';
    if (Number.isInteger(result?.database) && result.database !== database.value) database.value = result.database;
    refreshStats = true;
  } catch (error: any) {
    const message = cleanCommandError(error);
    if (!allowDangerous && message.includes('危险命令')) {
      await ElMessageBox.confirm(message, '危险 Redis 命令', { type: 'error', confirmButtonText: '确认执行' });
      commandLoading.value = false; return runCommand(true);
    }
    cliLines.value.push({ command: value, database: executionDatabase, output: message, error: true });
  } finally {
    commandLoading.value = false;
    await scrollTerminalToEnd();
    // disabled 会抢走焦点；命令结束后立刻拉回输入框，方便连续输入
    await focusCommandInput();
  }
  // DB 数量统计是附加刷新，失败不能把已经成功的命令再记成一次失败。
  if (refreshStats) {
    try { await loadDatabaseStats(); } catch { /* 保留现有统计，命令结果已经成功。 */ }
    await focusCommandInput();
  }
}

function onCommandKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter') { event.preventDefault(); runCommand(); return; }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  if (!commandHistory.value.length) return;
  if (event.key === 'ArrowUp') historyIndex.value = Math.min(historyIndex.value + 1, commandHistory.value.length - 1);
  else historyIndex.value = Math.max(historyIndex.value - 1, -1);
  command.value = historyIndex.value < 0 ? '' : commandHistory.value[historyIndex.value]!;
}

watch(activeId, async () => {
  databaseStats.value = [];
  databaseStatsError.value = '';
  cliLines.value = [];
  historyIndex.value = -1;
  const initialDatabase = firstAccessibleDatabase(active.value);
  const databaseChanged = database.value !== initialDatabase;
  database.value = initialDatabase;
  newKey();
  if (!activeId.value) {
    keyLoadSeq += 1;
    keys.value = [];
    keyScanTruncated.value = false;
    loadingKeys.value = false;
    return;
  }
  await loadDatabaseStats().catch(() => undefined);
  if (!databaseChanged) await loadKeys();
  if (mode.value === 'cli') await focusCommandInput();
});
watch(database, () => { newKey(); loadKeys(); });
// 顶栏切到命令行时也自动聚焦输入框
watch(mode, async (value) => {
  if (value === 'cli' && activeId.value) await focusCommandInput();
});

onMounted(async () => {
  const savedConnectionWidth = localStorage.getItem('lemon-redis-connection-width');
  const savedKeyWidth = localStorage.getItem('lemon-redis-key-width');
  if (savedConnectionWidth !== null && Number.isFinite(Number(savedConnectionWidth))) connectionWidth.value = Math.max(50, Math.min(520, Number(savedConnectionWidth)));
  if (savedKeyWidth !== null && Number.isFinite(Number(savedKeyWidth))) keyListWidth.value = Math.max(180, Math.min(680, Number(savedKeyWidth)));
  connectionPaneVisible.value = localStorage.getItem('lemon-redis-connections-visible') !== 'false';
  const savedSort = localStorage.getItem('lemon-redis-connection-sort');
  if (savedSort === 'nameAsc' || savedSort === 'nameDesc' || savedSort === 'manual') connectionSort.value = savedSort;
  if (window.innerWidth < 720) connectionPaneVisible.value = false;
  document.addEventListener('click', onDocumentClick, true);
  await loadConnections();
});
watch(connectionSort, (value) => localStorage.setItem('lemon-redis-connection-sort', value));

onBeforeUnmount(() => {
  stopResize();
  document.removeEventListener('click', onDocumentClick, true);
});
</script>

<template>
  <Page auto-content-height content-class="!p-0">
    <div class="redis-page">
      <header class="topbar">
        <ElButton :icon="ArrowLeft" circle :title="$tr('返回数据库客户端')" @click="router.back()" />
        <h2>{{ $tr('Redis 工作台') }}</h2>
        <ElButton :icon="connectionPaneVisible ? Fold : Expand" circle :title="connectionPaneVisible ? '隐藏连接区' : '显示连接区'" @click="toggleConnectionPane" />
        <template v-if="active">
          <ElSelect v-model="database" class="db-select" :loading="databaseStatsLoading" @visible-change="refreshStatsOnOpen">
            <ElOption
              v-for="item in dbOptions"
              :key="item.database"
              :label="databaseOptionLabel(item)"
              :value="item.database"
            >
              <span>DB {{ item.database }}</span>
              <span class="db-key-count">
                {{
                  item.keyCount >= 0
                    ? `${item.keyCount} keys`
                    : databaseStatsLoading
                      ? $tr('统计中')
                      : databaseStatsError
                        ? $tr('统计失败')
                        : $tr('待统计')
                }}
              </span>
            </ElOption>
          </ElSelect>
        </template>
        <ElSegmented v-model="mode" :options="[{ label: '键浏览器', value: 'browser' }, { label: '命令行', value: 'cli' }]" />
        <ElButton
          v-if="active"
          class="flush-db"
          type="danger"
          plain
          :disabled="!active.manageable"
          :loading="flushingDb"
          :title="active.manageable ? $tr('清空当前 DB 的全部键') : $tr('只有连接所有者或管理员可以清空当前 DB')"
          @click="flushCurrentDatabase"
        >Flush DB</ElButton>
        <template v-if="active">
          <ElTag size="small" effect="plain" class="encoding-tag" :title="$tr('连接级字符集与显示模式')">{{ encodingLabel }}</ElTag>
          <span class="connection-state">{{ active.mode === 'CLUSTER' ? 'Cluster' : `${active.hostName}:${active.port}` }}</span>
        </template>
      </header>

      <div class="workspace" :style="workspaceStyle">
        <aside v-if="connectionPaneVisible" class="connections" :class="{ compact: connectionWidth < 110 }">
          <div class="pane-head"><strong>{{ $tr('连接') }}</strong><ElSelect v-if="connectionWidth >= 170" v-model="connectionSort" class="connection-sort" size="small" :title="$tr('连接排序')"><ElOption :label="$tr('自定义排序')" value="manual" /><ElOption :label="$tr('名称升序')" value="nameAsc" /><ElOption :label="$tr('名称降序')" value="nameDesc" /></ElSelect><ElButton :icon="Plus" circle size="small" :title="$tr('新建连接')" @click="createConnection" /></div>
          <ElScrollbar>
            <button
              v-for="item in sortedConnections"
              :key="item.id"
              class="connection-item"
              :class="{ active: item.id === activeId }"
              @click="activateConnection(item)"
              @contextmenu.prevent.stop="openConnectionMenu($event, item)"
            >
              <span class="redis-mark">R</span><span class="connection-name">{{ item.connectionName }}</span><ElTag v-if="item.mode === 'CLUSTER'" size="small" effect="plain">{{ $tr('集群') }}</ElTag>
            </button>
            <ElEmpty v-if="!connections.length" :description="$tr('还没有 Redis 连接')" :image-size="64" />
          </ElScrollbar>
        </aside>
        <div v-if="connectionPaneVisible" class="resize-handle" :title="$tr('拖动调整连接区宽度')" @pointerdown="startResize('connections', $event)"></div>

        <template v-if="active && mode === 'browser'">
          <section class="key-list">
            <div class="search-row">
              <ElInput v-model="keyPattern" :placeholder="$tr('匹配模式，如 user::*')" :prefix-icon="Search" @keyup.enter="loadKeys" />
              <div class="key-actions">
                <ElButton :icon="Refresh" circle :title="$tr('刷新键与数量')" @click="refreshConnection(active)" />
                <ElButton v-if="writable" :icon="Plus" circle type="primary" :title="$tr('新建键')" @click="newKey" />
              </div>
            </div>
            <p v-if="keyScanTruncated && !loadingKeys" class="key-scan-hint">只显示了前 {{ keyScanLimit }} 个键。缩小匹配模式后再搜索，才能看到其余键。</p>
            <ElScrollbar v-loading="loadingKeys">
              <ElTree
                :key="`${activeId}-${database}`"
                class="key-tree"
                :data="keyTree"
                node-key="id"
                :expand-on-click-node="true"
                @node-click="(data: KeyTreeNode) => { closeContextMenu(); selectKey(data); }"
                @node-contextmenu="openKeyMenu"
              >
                <template #default="{ data: item }">
                  <span
                    class="key-tree-node"
                    :class="{ active: !item.isFolder && item.key === selectedKey }"
                    @click="onLeafKeyClick(item, $event)"
                  >
                    <ElIcon><Folder v-if="item.isFolder" /><Key v-else /></ElIcon>
                    <span class="key-tree-label" :title="item.keyBase64 ? `${item.key}\nkeyBase64: ${item.keyBase64}` : item.key">{{ item.label }}</span>
                    <ElTag v-if="!item.isFolder && item.javaSerializedKey" size="small" type="warning" effect="plain">JDK</ElTag>
                    <ElTag v-if="!item.isFolder" size="small" effect="plain">{{ item.type }}</ElTag>
                    <small v-if="!item.isFolder">{{ item.ttlSeconds < 0 ? '永久' : `${item.ttlSeconds}s` }}</small>
                  </span>
                </template>
              </ElTree>
              <ElEmpty v-if="!loadingKeys && !keys.length" :description="$tr('没有匹配的键')" :image-size="64" />
            </ElScrollbar>
          </section>
          <div class="resize-handle" :title="$tr('拖动调整键列表宽度')" @pointerdown="startResize('keys', $event)"></div>

          <main class="editor" v-loading="keyLoading">
            <div class="pane-head"><strong>{{ $tr(originalKey ? '编辑键' : '新建键') }}</strong><span v-if="!writable" class="readonly">{{ $tr('只读连接') }}</span><span v-else-if="keyTruncated" class="readonly">{{ $tr('内容未完整加载，不可覆盖保存') }}</span><ElButton v-if="originalKey && writable" type="danger" plain :icon="Delete" @click="removeKey">{{ $tr('删除') }}</ElButton><ElButton v-if="writable" type="primary" :loading="savingKey" :disabled="keyTruncated" @click="persistKey">{{ $tr('保存') }}</ElButton></div>
            <p v-if="javaSerializedKey || javaSerializedValue || keyHint === 'BINARY' || valueHint === 'BINARY'" class="encoding-hint">
              <template v-if="javaSerializedKey || javaSerializedValue">检测到 JDK 序列化字符串（AC ED 00 05）；TEXT 模式已展开可读内容，保存时会按原格式写回。</template>
              <template v-else>当前内容更像二进制数据；建议把连接显示模式改为 Hex 或 Base64 后再编辑。</template>
            </p>
            <ElForm label-position="top" class="key-form">
              <div class="key-meta"><ElFormItem :label="$tr('键名')"><ElInput v-model="keyForm.key" /></ElFormItem><ElFormItem :label="$tr('类型')"><ElSelect v-model="keyForm.type" :disabled="Boolean(originalKey)"><ElOption v-for="type in ['STRING','HASH','LIST','SET','ZSET']" :key="type" :label="type" :value="type" /></ElSelect></ElFormItem><ElFormItem :label="$tr('TTL 秒（-1 永久）')"><ElInputNumber v-model="keyForm.ttlSeconds" :min="-1" controls-position="right" /></ElFormItem></div>
              <ElFormItem :label="keyForm.type === 'STRING' ? '值' : keyForm.type === 'HASH' ? '字段 JSON 对象' : keyForm.type === 'ZSET' ? '成员与分数 JSON 对象' : '成员 JSON 数组'">
                <ElInput v-model="keyForm.content" type="textarea" :rows="20" resize="none" class="value-editor" spellcheck="false" :readonly="!writable || keyTruncated" />
              </ElFormItem>
            </ElForm>
          </main>
        </template>

        <main v-else-if="active" class="cli">
          <div ref="terminalOutput" class="terminal-output">
            <div class="welcome">{{ $tr('已连接') }} {{ active.connectionName }} / DB {{ database }}</div>
            <div v-for="(line, i) in cliLines" :key="i" class="cli-block"><div class="prompt">redis[{{ line.database }}]&gt; {{ line.command }}</div><pre :class="{ error: line.error }">{{ line.output }}</pre></div>
          </div>
          <div class="command-row"><span>{{ cliPrompt }}</span><ElInput ref="commandInput" v-model="command" autofocus :disabled="commandLoading" @keydown="onCommandKeydown" /><ElButton :icon="Promotion" circle type="primary" :title="$tr('执行命令')" :loading="commandLoading" @click="runCommand()" /><ElButton :icon="Delete" circle :title="$tr('清空终端')" @click="cliLines = []" /></div>
        </main>
        <ElEmpty v-else class="no-connection" :description="$tr('新建或选择一个 Redis 连接')" />
      </div>

      <div v-if="contextMenu.visible" class="connection-menu" :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }" @click.stop>
        <button v-if="contextMenu.item?.manageable" @click="editConnection(contextMenu.item); closeContextMenu()"><Edit />{{ $tr('编辑') }}</button>
        <button v-if="contextMenu.item?.manageable" @click="openGrantDialog(contextMenu.item); closeContextMenu()"><User />{{ $tr('权限分配') }}</button>
        <button @click="testConnection(contextMenu.item); closeContextMenu()"><SwitchButton />PING</button>
        <button @click="refreshConnection(contextMenu.item)"><Refresh />{{ $tr('刷新') }}</button>
        <button @click="closeConnection(contextMenu.item)"><Close />{{ $tr('关闭连接') }}</button>
        <button @click="showRedisInfo(contextMenu.item)"><DataAnalysis />{{ $tr('查看 Redis 信息') }}</button>
        <button @click="openCli(contextMenu.item)"><Monitor />{{ $tr('命令行模式') }}</button>
        <button v-if="contextMenu.item?.manageable" class="danger" @click="removeConnection(contextMenu.item); closeContextMenu()"><Delete />{{ $tr('删除') }}</button>
      </div>
      <div v-if="keyContextMenu.visible" class="connection-menu key-menu" :style="{ left: `${keyContextMenu.x}px`, top: `${keyContextMenu.y}px` }" @click.stop>
        <button v-if="writable" class="danger" @click="removeTreeNode(keyContextMenu.item)"><Delete />{{ $tr(keyContextMenu.item?.isFolder ? '删除整个目录' : '删除键') }}</button>
        <button v-else disabled>{{ $tr('只读连接不可删除') }}</button>
      </div>
    </div>

    <ElDialog v-model="connectionVisible" :title="connectionForm.id ? '编辑 Redis 连接' : '新建 Redis 连接'" width="620px">
      <ElForm label-position="top">
        <ElFormItem :label="$tr('连接名称')"><ElInput v-model="connectionForm.connectionName" maxlength="120" /></ElFormItem>
        <ElFormItem :label="$tr('连接模式')"><ElSegmented v-model="connectionForm.mode" :options="[{ label: '单机', value: 'STANDALONE' }, { label: 'Cluster', value: 'CLUSTER' }]" /></ElFormItem>
        <div v-if="connectionForm.mode === 'STANDALONE'" class="form-grid"><ElFormItem :label="$tr('主机')"><ElInput v-model="connectionForm.hostName" /></ElFormItem><ElFormItem :label="$tr('端口')"><ElInputNumber v-model="connectionForm.port" :min="1" :max="65535" controls-position="right" /></ElFormItem></div>
        <ElFormItem v-else :label="$tr('集群节点')"><ElInput v-model="connectionForm.clusterNodes" type="textarea" :rows="4" placeholder="redis-1:6379, redis-2:6379, redis-3:6379" /></ElFormItem>
        <div class="form-grid"><ElFormItem :label="$tr('ACL 用户名')"><ElInput v-model="connectionForm.username" :placeholder="$tr('可选')" /></ElFormItem><ElFormItem :label="connectionForm.id ? '密码（留空保持不变）' : '密码'"><ElInput v-model="connectionForm.password" type="password" show-password /></ElFormItem><ElFormItem :label="$tr('命令超时 ms')"><ElInputNumber v-model="connectionForm.timeoutMs" :min="500" :max="120000" controls-position="right" /></ElFormItem><ElFormItem v-if="connectionForm.mode === 'STANDALONE'" :label="$tr('DB 数量')"><ElInputNumber v-model="connectionForm.databaseCount" :min="1" :max="256" controls-position="right" /></ElFormItem><ElFormItem :label="$tr('排序值')"><ElInputNumber v-model="connectionForm.orderNum" :min="-99999" :max="99999" controls-position="right" /></ElFormItem></div>
        <div class="form-grid">
          <ElFormItem :label="$tr('字符集')">
            <ElSelect v-model="connectionForm.valueCharset">
              <ElOption label="UTF-8" value="UTF-8" />
              <ElOption label="GBK" value="GBK" />
              <ElOption label="GB18030" value="GB18030" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem :label="$tr('显示模式')">
            <ElSelect v-model="connectionForm.displayMode">
              <ElOption label="文本 TEXT" value="TEXT" />
              <ElOption label="Hex" value="HEX" />
              <ElOption label="Base64" value="BASE64" />
            </ElSelect>
          </ElFormItem>
        </div>
        <p class="encoding-help">{{ $tr('Spring RedisTemplate / JDK 序列化键在 TEXT 模式下会自动展开；查看原始字节请改用 Hex。') }}</p>
        <div class="switches"><ElCheckbox v-model="connectionForm.tlsEnabled" :true-value="1" :false-value="0">TLS</ElCheckbox><ElCheckbox v-model="connectionForm.isPublic" :true-value="1" :false-value="0">{{ $tr('公开为只读连接') }}</ElCheckbox></div>
      </ElForm>
      <template #footer><ElButton @click="connectionVisible = false">{{ $tr('取消') }}</ElButton><ElButton type="primary" :loading="connectionSaving" @click="persistConnection">{{ $tr('保存') }}</ElButton></template>
    </ElDialog>

    <ElDialog v-model="grantVisible" :title="`${$tr('权限分配')} — ${grantConnection?.connectionName || ''}`" width="min(1080px, 94vw)" destroy-on-close>
      <div v-loading="grantLoading" class="grant-layout">
        <section class="grant-left">
          <div class="grant-title">{{ $tr('查找用户') }}</div>
          <div class="grant-tools">
            <ElInput v-model="grantKeyword" :placeholder="$tr('用户名 / 姓名 / 手机号')" clearable @clear="searchGrantCandidates" @keyup.enter="searchGrantCandidates" />
            <ElSelect v-model="grantGroupId" :placeholder="$tr('全部部门')" filterable clearable @change="searchGrantCandidates">
              <ElOption v-for="group in grantGroups" :key="group.id" :label="group.groupName" :value="group.id" />
            </ElSelect>
            <ElButton type="primary" :icon="Search" :loading="grantCandidateLoading" @click="searchGrantCandidates">{{ $tr('搜索') }}</ElButton>
          </div>
          <ElTable v-loading="grantCandidateLoading" :data="grantCandidates" border size="small" height="340" :empty-text="$tr('输入条件搜索用户')">
            <ElTableColumn prop="userName" :label="$tr('用户名')" min-width="90" />
            <ElTableColumn prop="realName" :label="$tr('姓名')" min-width="80" />
            <ElTableColumn :label="$tr('操作')" width="70" align="center">
              <template #default="{ row }">
                <ElButton link type="primary" :disabled="isGrantedUser(row)" @click="addGrantUser(row)">{{ $tr(isGrantedUser(row) ? '已加入' : '加入') }}</ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
        <section class="grant-right">
          <div class="grant-title">{{ $tr('已授权用户') }}</div>
          <p class="grant-help">{{ $tr('所有者和管理员默认拥有全部权限。可用=浏览键和执行只读命令；可写=新建、修改、删除键和执行写命令；FLUSHDB 等危险命令仍只允许所有者执行。可访问 DB 不选表示全部 DB。') }}</p>
          <ElTable :data="grantRows" border size="small" max-height="380" :empty-text="$tr('暂无授权用户')">
            <ElTableColumn prop="userName" :label="$tr('用户名')" min-width="90" />
            <ElTableColumn prop="realName" :label="$tr('姓名')" min-width="80" />
            <ElTableColumn :label="$tr('可访问 DB')" min-width="180">
              <template #default="{ row }">
                <ElSelect
                  v-model="row.allowedDatabases"
                  multiple
                  clearable
                  collapse-tags
                  collapse-tags-tooltip
                  :max-collapse-tags="2"
                  size="small"
                  :placeholder="$tr('全部 DB')"
                  :disabled="grantConnection?.mode === 'CLUSTER'"
                  style="width: 100%"
                >
                  <ElOption v-for="db in grantDatabaseOptions" :key="db" :label="`DB ${db}`" :value="db" />
                </ElSelect>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="$tr('可用')" width="64" align="center">
              <template #default="{ row }">
                <ElSwitch v-model="row.canUse" :active-value="1" :inactive-value="0" @change="(value: boolean | number | string) => onGrantUseChange(row, value)" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="$tr('可写')" width="64" align="center">
              <template #default="{ row }">
                <ElSwitch v-model="row.canWrite" :active-value="1" :inactive-value="0" @change="(value: boolean | number | string) => onGrantWriteChange(row, value)" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="$tr('操作')" width="64" align="center">
              <template #default="{ row }">
                <ElButton link type="danger" @click="removeGrantUser(row.memberUserId)">{{ $tr('移除') }}</ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
      </div>
      <template #footer><ElButton @click="grantVisible = false">{{ $tr('取消') }}</ElButton><ElButton type="primary" :loading="grantSaving" @click="persistGrants">{{ $tr('保存授权') }}</ElButton></template>
    </ElDialog>

    <ElDialog v-model="infoVisible" :title="infoTitle" width="min(820px, 92vw)">
      <pre v-loading="infoLoading" class="redis-info">{{ infoText }}</pre>
    </ElDialog>
  </Page>
</template>

<style scoped>
.redis-page { height: 100%; min-height: 0; overflow: hidden; background: var(--el-bg-color); color: var(--el-text-color-primary); }
.topbar { height: 52px; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 0 12px; border-bottom: 1px solid var(--el-border-color); }
.topbar h2 { margin: 0; font-size: 17px; letter-spacing: 0; white-space: nowrap; }
.encoding-tag { margin-left: auto; }
.flush-db { flex: 0 0 auto; }
.connection-state { min-width: 0; overflow: hidden; color: var(--el-text-color-secondary); text-overflow: ellipsis; white-space: nowrap; }
.encoding-hint,.encoding-help { margin: 0; padding: 8px 14px; color: var(--el-color-warning); background: var(--el-color-warning-light-9); font-size: 12px; line-height: 1.5; }
.encoding-help { margin: 0 0 12px; border-radius: 4px; }
.db-select { width: 180px; }
.db-key-count { float: right; margin-left: 18px; color: var(--el-text-color-secondary); font-size: 12px; }
.workspace { height: calc(100% - 53px); min-height: 0; display: grid; overflow: hidden; }
.connections,.key-list,.editor,.cli { min-width: 0; min-height: 0; overflow: hidden; }
.connections,.key-list { display: flex; flex-direction: column; }
.connections :deep(.el-scrollbar),.key-list :deep(.el-scrollbar) { flex: 1; min-height: 0; }
.pane-head { height: 50px; flex: 0 0 50px; padding: 0 12px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--el-border-color); }
.pane-head strong { margin-right: auto; white-space: nowrap; }
.connections.compact .pane-head { justify-content: center; padding: 0 4px; }
.connections.compact .pane-head strong,.connections.compact .connection-name,.connections.compact .el-tag { display: none; }
.connection-item,.key-item { width: 100%; border: 0; border-bottom: 1px solid var(--el-border-color-lighter); background: transparent; color: inherit; text-align: left; cursor: pointer; display: flex; align-items: center; gap: 8px; }
.connection-item { min-height: 52px; padding: 6px 10px; }
.connections.compact .connection-item { justify-content: center; padding: 6px 4px; }
.connection-item.active,.key-item.active { background: var(--el-color-primary-light-9); }
.redis-mark { width: 25px; height: 25px; flex: 0 0 25px; display: grid; place-items: center; background: #c93636; color: white; font-weight: 700; border-radius: 4px; }
.connection-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connection-sort { width: 104px; margin-left: auto; }
.resize-handle { position: relative; z-index: 2; cursor: col-resize; background: var(--el-border-color-lighter); touch-action: none; }
.resize-handle::after { position: absolute; inset: 0 1px; content: ''; }
.resize-handle:hover::after { background: var(--el-color-primary-light-5); }
.search-row { display: grid; grid-template-columns: minmax(80px, 1fr) auto; gap: 6px; padding: 9px 16px 9px 9px; border-bottom: 1px solid var(--el-border-color); }
.key-scan-hint { margin: 0; padding: 8px 12px; color: var(--el-color-warning); background: var(--el-color-warning-light-9); font-size: 12px; line-height: 1.5; }
.key-actions { display: flex; gap: 2px; padding-right: 2px; }
.key-actions :deep(.el-button + .el-button) { margin-left: 0; }
.key-item { min-height: 40px; padding: 6px 10px; }
.key-item span:nth-child(2) { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.key-item small { color: var(--el-text-color-secondary); white-space: nowrap; }
.key-tree { --el-tree-node-content-height: 38px; background: transparent; }
.key-tree-node { width: 100%; min-width: 0; display: flex; align-items: center; gap: 7px; padding-right: 8px; }
.key-tree-node.active { color: var(--el-color-primary); font-weight: 600; }
.key-tree-label { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.key-tree-node small { color: var(--el-text-color-secondary); white-space: nowrap; }
.key-menu { width: 196px; }
.editor { overflow: auto; }
.readonly { color: var(--el-color-warning); }
.key-form { min-width: 430px; padding: 14px; }
.key-meta { display: grid; grid-template-columns: minmax(160px, 1fr) 130px 150px; gap: 10px; }
.value-editor :deep(textarea),.terminal-output,.command-row,.redis-info { font-family: Consolas, 'Courier New', monospace; font-size: 13px; }
.cli { display: flex; flex-direction: column; background: #171a1f; color: #dce3ea; }
.terminal-output { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 16px; }
.welcome { color: #8ea1b2; margin-bottom: 14px; }
.prompt { color: #6ed89b; }
.cli-block pre { margin: 4px 0 14px; white-space: pre-wrap; overflow-wrap: anywhere; color: #dce3ea; }
.cli-block pre.error { color: #ff7474; }
.command-row { display: grid; grid-template-columns: auto minmax(80px, 1fr) 32px 32px; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid #333b45; }
.command-row :deep(.el-input__wrapper) { background: #20252c; box-shadow: none; }
.command-row :deep(input) { color: #fff; }
.no-connection { grid-column: 1 / -1; }
.connection-menu { position: fixed; z-index: 4000; width: 184px; padding: 4px; background: var(--el-bg-color-overlay); border: 1px solid var(--el-border-color); border-radius: 6px; box-shadow: var(--el-box-shadow-light); }
.connection-menu button { width: 100%; height: 34px; padding: 0 9px; display: flex; align-items: center; gap: 9px; color: var(--el-text-color-primary); text-align: left; background: transparent; border: 0; border-radius: 4px; cursor: pointer; }
.connection-menu button:hover { background: var(--el-fill-color-light); }
.connection-menu button.danger { color: var(--el-color-danger); }
.connection-menu svg { width: 16px; height: 16px; }
.redis-info { min-height: 240px; max-height: 60vh; margin: 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.switches { display: flex; gap: 24px; }
.grant-layout { display: flex; gap: 16px; min-height: 380px; }
.grant-left { width: 360px; flex-shrink: 0; }
.grant-right { flex: 1; min-width: 0; }
.grant-title { margin-bottom: 8px; font-weight: 600; }
.grant-tools { display: grid; grid-template-columns: minmax(0, 1fr) 120px auto; gap: 8px; margin-bottom: 10px; }
.grant-help { margin: 0 0 10px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
@media (max-width: 900px) { .grant-layout { flex-direction: column; }.grant-left { width: 100%; }.topbar h2,.connection-state { display: none; }.topbar { gap: 6px; }.db-select { width: 150px; }.workspace { overflow-x: auto; }.key-meta,.form-grid { grid-template-columns: 1fr; } }
</style>
