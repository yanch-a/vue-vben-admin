<script lang="ts" setup>
/**
 * SQL 转储导出对话框（参考 SQLyog）
 * - 可选：仅结构 / 仅数据 / 结构+数据
 * - 勾选表及其他对象、写入选项；确认后由后台生成文件并下载
 *
 * @author yanch
 */
import { computed, reactive, ref, watch } from 'vue';

import { startDbBackup, type DbBackupTaskVO } from '#/api/visual/dbBackup';
import {
  exportSqlDump,
  getEvents,
  getFunctions,
  getProcedures,
  getTables,
  getTriggers,
  getViews,
} from '#/api/visual/database';
import {
  downloadBlobAsFile,
  readBlobErrorMessage,
  unwrapFileBlob,
} from '#/utils/blobDownload';
import { resolveSqlDialect } from '../dialect/sqlDialect';

import { ElMessage } from 'element-plus';

import {
  DUMP_OBJECT_TITLES,
  type DumpObjectItem,
  type DumpObjectKind,
  groupCheckState,
  mapDumpObject,
  mapDumpTable,
  officialBackupSelectionError,
  officialDumpObjectKinds,
  officialTriggerNamesPayload,
  isGroupOnlyKind,
  resolveCheckedKeys,
} from './dumpObjectSelection';

defineOptions({ name: 'SqlDumpDialog' });

const props = defineProps<{
  modelValue: boolean;
  /** 库级导出使用后台任务，保留进度、取消与大文件压缩。 */
  background?: boolean;
  dbConfigId?: number | string | null;
  dbName?: string;
  /** 连接库类型：用于选项文案按方言显示 */
  dbType?: string;
  instanceName: string;
  /** 右键单表时预勾选 */
  preselectedTables?: string[];
}>();

const emit = defineEmits<{
  'update:modelValue': [boolean];
  started: [DbBackupTaskVO];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

const dialect = computed(() => resolveSqlDialect(props.dbType));

const loadingTables = ref(false);
const exporting = ref(false);
/** key 用限定名（schema.table），和对象树右键带过来的名字一致，避免导出到同名空表 */
const tableOptions = ref<DumpObjectItem[]>([]);
const viewOptions = ref<DumpObjectItem[]>([]);
const procedureOptions = ref<DumpObjectItem[]>([]);
const functionOptions = ref<DumpObjectItem[]>([]);
const eventOptions = ref<DumpObjectItem[]>([]);
const triggerOptions = ref<DumpObjectItem[]>([]);
const checkedTables = ref<string[]>([]);
const checkedViews = ref<string[]>([]);
const checkedProcedures = ref<string[]>([]);
const checkedFunctions = ref<string[]>([]);
const checkedEvents = ref<string[]>([]);
const checkedTriggers = ref<string[]>([]);
const expandedGroups = ref<Record<DumpObjectKind, boolean>>({
  tables: true,
  views: true,
  procedures: false,
  functions: false,
  events: false,
  triggers: false,
});
const objectListErrors = ref<Partial<Record<DumpObjectKind, string>>>({});
/** 触发器只能整组包含或排除；清单加载失败时默认包含（不把失败当成跳过）。 */
const triggersIncluded = ref(true);
const fileName = ref('dump.sql');

const form = reactive({
  mode: 'both' as 'structure' | 'data' | 'both',
  engine: 'jdbc' as 'jdbc' | 'native',
  pureSql: false,
  includeDatabaseObjects: true,
  targetCollation: '',
  limitRows: false,
  maxRows: 50000,
  includeUseDatabase: false,
  includeCreateDatabase: false,
  foreignKeyChecks0: true,
  createBulkInsert: true,
  oneRowPerLine: true,
  includeDrop: true,
  includeVersionInfo: true,
  convertBlobToHex: true,
});

const optionsByKind: Record<DumpObjectKind, typeof tableOptions> = {
  tables: tableOptions,
  views: viewOptions,
  procedures: procedureOptions,
  functions: functionOptions,
  events: eventOptions,
  triggers: triggerOptions,
};
const checkedByKind: Record<DumpObjectKind, typeof checkedTables> = {
  tables: checkedTables,
  views: checkedViews,
  procedures: checkedProcedures,
  functions: checkedFunctions,
  events: checkedEvents,
  triggers: checkedTriggers,
};

/** 纯净模式按已验证的产品能力展示，避免把厂商 SQL 宣称为跨产品通用 SQL。 @author yanch */
const supportsPureSql = computed(() => dialect.value.family === 'MYSQL_LIKE');
const nativeMysql = computed(() => form.engine === 'native' && supportsPureSql.value);
const officialKinds = computed(() =>
  officialDumpObjectKinds(dialect.value.family, form.mode),
);
const showOfficialTree = computed(
  () => form.engine === 'native' && officialKinds.value.length > 1,
);
/** 工具的固定能力先在界面说明，是否安装由后台任务继续检查。 */
const nativeUnavailableReason = computed(() => {
  if (['MYSQL_LIKE', 'POSTGRES_LIKE'].includes(dialect.value.family)) return '';
  if (['SQLITE_LIKE', 'MONGODB_LIKE'].includes(dialect.value.family)) {
    return form.mode === 'both' && checkedTables.value.length === 1
      ? ''
      : '当前客户端仅支持单表/集合的结构和数据导出，请调整选择或使用 Java。';
  }
  return '当前数据库的选表导出暂不支持官方客户端，请使用 Java。';
});
/** 附属对象只服务于明确的库级标准结构导出，部分表选择不扩大范围。 */
const canIncludeDatabaseObjects = computed(
  () =>
    !!props.background &&
    form.engine === 'jdbc' &&
    !form.pureSql &&
    form.mode !== 'data' &&
    checkedTables.value.length === tableOptions.value.length,
);
const includeDatabaseObjects = computed(
  () => form.includeDatabaseObjects && canIncludeDatabaseObjects.value,
);
watch(
  checkedTables,
  () => {
    if (!loadingTables.value && checkedTables.value.length !== tableOptions.value.length) {
      form.includeDatabaseObjects = false;
    }
  },
  { deep: true },
);
const search = ref('');
function matchesSearch(item: DumpObjectItem) {
  return item.label.toLowerCase().includes(search.value.trim().toLowerCase());
}
interface VisibleGroup {
  kind: DumpObjectKind;
  title: string;
  items: DumpObjectItem[];
  filtered: DumpObjectItem[];
  checked: string[];
  expanded: boolean;
  loadError?: string;
  groupOnly: boolean;
  state: ReturnType<typeof groupCheckState>;
}

const visibleGroups = computed<VisibleGroup[]>(() => {
  const kinds = showOfficialTree.value ? officialKinds.value : (['tables'] as DumpObjectKind[]);
  return kinds.map((kind) => {
    const items = optionsByKind[kind].value;
    const checked = checkedByKind[kind].value;
    const filtered = items.filter(matchesSearch);
    const loadError = objectListErrors.value[kind];
    const groupOnly = isGroupOnlyKind(kind);
    const included = kind === 'triggers' ? triggersIncluded.value : undefined;
    const state =
      kind === 'triggers' && loadError
        ? {
            all: !!included,
            none: !included,
            indeterminate: false,
            selected: included ? 1 : 0,
            total: 1,
          }
        : groupCheckState(groupOnly ? items : filtered.length ? filtered : items, checked);
    return {
      kind,
      title: DUMP_OBJECT_TITLES[kind],
      items,
      filtered,
      checked,
      expanded: expandedGroups.value[kind] ?? kind === 'tables',
      loadError,
      groupOnly,
      state,
    };
  });
});

const selectedObjectCount = computed(() =>
  visibleGroups.value.reduce((sum, group) => sum + group.state.selected, 0),
);
const totalObjectCount = computed(() =>
  visibleGroups.value.reduce((sum, group) => sum + group.items.length, 0),
);
const officialSelectionError = computed(() => {
  if (!showOfficialTree.value) return '';
  return officialBackupSelectionError({
    tableCount: checkedTables.value.length,
    viewCount: checkedViews.value.length,
    otherCount:
      form.mode === 'data'
        ? 0
        : checkedProcedures.value.length +
          checkedFunctions.value.length +
          checkedEvents.value.length,
    triggerIncluded: form.mode !== 'data' && triggersIncluded.value,
    includeDatabaseObjects: includeDatabaseObjects.value,
  });
});
const catalogLoadError = computed(() => {
  const kinds = showOfficialTree.value
    ? officialKinds.value.filter((kind) => kind !== 'triggers')
    : (['tables'] as DumpObjectKind[]);
  for (const kind of kinds) {
    if (!objectListErrors.value[kind]) continue;
    return `${DUMP_OBJECT_TITLES[kind]}清单加载失败，导出可能缺少这些对象，请关闭后重试`;
  }
  return '';
});
const hasSelectedObjects = computed(() => {
  if (showOfficialTree.value) return officialSelectionError.value === '';
  return selectedObjectCount.value > 0 || includeDatabaseObjects.value;
});

/** 纯净模式由 Java 生成，服务端再次校验，不能靠隐藏复选框保证文件纯净。 */
watch(
  () => form.pureSql,
  (pure) => {
    if (!pure) return;
    form.engine = 'jdbc';
    form.includeUseDatabase = false;
    form.includeCreateDatabase = false;
    form.foreignKeyChecks0 = false;
    form.includeDrop = false;
    form.includeVersionInfo = false;
  },
);
watch(
  () => form.engine,
  (engine) => {
    if (engine !== 'native') return;
    form.convertBlobToHex = true;
    form.limitRows = false;
    if (dialect.value.family === 'SQLITE_LIKE') form.includeDrop = false;
  },
);

const dumpExtension = computed(() => {
  if (form.engine === 'jdbc') return props.dbType === 'MONGODB' ? '.js' : '.sql';
  if (props.dbType === 'MONGODB') return '.archive';
  if (
    props.dbType === 'SQL_SERVER' &&
    form.mode === 'data' &&
    checkedTables.value.length === 1
  ) {
    return '.csv';
  }
  return '.sql';
});

function applyList(target: typeof tableOptions, checked: typeof checkedTables, list: DumpObjectItem[], preselectTables: boolean) {
  target.value = list;
  checked.value = resolveCheckedKeys(list, props.preselectedTables, preselectTables);
}

async function loadObjectList(
  loader: (id: any, name: any) => Promise<any>,
  mapItem: (raw: any) => DumpObjectItem | null,
): Promise<{ items: DumpObjectItem[]; error?: string }> {
  try {
    const res: any = await loader(props.dbConfigId, props.instanceName);
    return {
      items: ((res?.data || res || []) as any[]).map(mapItem).filter(Boolean) as DumpObjectItem[],
    };
  } catch (error: any) {
    return { items: [], error: error?.msg || error?.message || '读取对象清单失败，请关闭后重试' };
  }
}

async function loadTables() {
  if (!props.dbConfigId || !props.instanceName) {
    for (const kind of Object.keys(optionsByKind) as DumpObjectKind[]) {
      optionsByKind[kind].value = [];
      checkedByKind[kind].value = [];
    }
    return;
  }
  loadingTables.value = true;
  try {
    const preselectTables = !!props.preselectedTables?.length;
    objectListErrors.value = {};
    const tablesPromise = getTables(props.dbConfigId, props.instanceName)
      .then((tableRes: any) =>
        ((tableRes?.data || tableRes || []) as any[]).map(mapDumpTable).filter(Boolean) as DumpObjectItem[],
      );
    const [views, procedures, functions, events, triggers] = await Promise.all([
      loadObjectList(getViews, mapDumpObject),
      loadObjectList(getProcedures, mapDumpObject),
      loadObjectList(getFunctions, mapDumpObject),
      loadObjectList(getEvents, mapDumpObject),
      loadObjectList(getTriggers, mapDumpObject),
    ]);
    try {
      applyList(tableOptions, checkedTables, await tablesPromise, preselectTables);
    } catch {
      tableOptions.value = [];
      checkedTables.value = [];
      objectListErrors.value = { ...objectListErrors.value, tables: '读取表清单失败，请关闭后重试' };
      ElMessage.error('读取表清单失败，请关闭后重试');
    }
    // 右键单表只预勾该表，程序对象默认不勾；库级入口默认全选。
    applyLoadedList(viewOptions, checkedViews, views, 'views', preselectTables);
    applyLoadedList(procedureOptions, checkedProcedures, procedures, 'procedures', preselectTables);
    applyLoadedList(functionOptions, checkedFunctions, functions, 'functions', preselectTables);
    applyLoadedList(eventOptions, checkedEvents, events, 'events', preselectTables);
    applyLoadedList(triggerOptions, checkedTriggers, triggers, 'triggers', preselectTables);
    if (triggers.error) {
      // 加载失败不能当成「没有触发器」；库级默认随表导出全部，单表入口仍默认排除。
      triggersIncluded.value = !preselectTables;
    } else {
      triggersIncluded.value = checkedTriggers.value.length > 0;
    }
  } catch {
    ElMessage.error('读取对象清单失败，请关闭后重试');
  } finally {
    loadingTables.value = false;
  }
}

function syncFileName() {
  const inst = props.instanceName || 'dump';
  const tables = checkedTables.value;
  const views = showOfficialTree.value ? checkedViews.value : [];
  if (tables.length === 1 && views.length === 0) {
    fileName.value = `${inst}_${tables[0]}${dumpExtension.value}`;
  } else if (tables.length === 0 && views.length === 1) {
    fileName.value = `${inst}_${views[0]}${dumpExtension.value}`;
  } else {
    fileName.value = `${inst}_dump${dumpExtension.value}`;
  }
}

watch(
  () => props.modelValue,
  async (v) => {
    if (!v) return;
    form.mode = 'both';
    form.includeDatabaseObjects = true;
    search.value = '';
    if (!supportsPureSql.value) form.pureSql = false;
    await loadTables();
    syncFileName();
  },
  { immediate: true },
);

watch(
  [checkedTables, checkedViews, () => form.mode, () => props.dbType, () => form.engine],
  () => syncFileName(),
  { deep: true },
);

function applyLoadedList(
  target: typeof tableOptions,
  checked: typeof checkedTables,
  result: { items: DumpObjectItem[]; error?: string },
  kind: DumpObjectKind,
  preselectTables: boolean,
) {
  if (result.error) {
    objectListErrors.value = { ...objectListErrors.value, [kind]: result.error };
    target.value = [];
    checked.value = [];
    ElMessage.error(
      kind === 'triggers'
        ? '触发器清单加载失败，将随表导出全部触发器；也可取消勾选以跳过。'
        : `${DUMP_OBJECT_TITLES[kind]}清单加载失败，请关闭后重试`,
    );
    return;
  }
  applyList(target, checked, result.items, preselectTables);
}

function toggleGroup(kind: DumpObjectKind, check: boolean, onlyFiltered = true) {
  if (kind === 'triggers') {
    triggersIncluded.value = check;
    const keys = triggerOptions.value.map((item) => item.key);
    checkedTriggers.value = check ? keys : [];
    return;
  }
  const items = onlyFiltered
    ? optionsByKind[kind].value.filter(matchesSearch)
    : optionsByKind[kind].value;
  const keys = items.map((item) => item.key);
  const current = new Set(checkedByKind[kind].value);
  if (check) keys.forEach((key) => current.add(key));
  else keys.forEach((key) => current.delete(key));
  checkedByKind[kind].value = [...current];
}

function toggleAll(check: boolean) {
  if (showOfficialTree.value) {
    officialKinds.value.forEach((kind) => toggleGroup(kind, check, true));
    return;
  }
  checkedTables.value = check ? tableOptions.value.map((t) => t.key) : [];
}

function toggleExpanded(kind: DumpObjectKind) {
  expandedGroups.value = { ...expandedGroups.value, [kind]: !expandedGroups.value[kind] };
}

async function resolveDownloadExtension(fileBlob: Blob, response: any) {
  const engine = String(response?.headers?.['x-lemon-transfer-engine'] || '').toLowerCase();
  if (engine === 'jdbc') {
    if (props.dbType === 'MONGODB') return '.js';
    if (props.dbType === 'SQL_SERVER') return '.sql';
  }
  if (engine === 'native') {
    if (props.dbType === 'MONGODB') return '.archive';
    if (props.dbType === 'SQL_SERVER') return '.csv';
  }
  if (props.dbType !== 'MONGODB') return dumpExtension.value;
  // MongoDB 没有官方工具时后端会回退为 mongosh JS；用文件头避免把 JS 误命名为 archive。
  const head = await fileBlob.slice(0, 128).text();
  return /^\s*\/\//.test(head) ? '.js' : '.archive';
}

function withExtension(name: string, extension: string) {
  const clean = name.replace(/[\\/:*?"<>|]/g, '_');
  return clean.replace(/\.[a-z0-9]+$/i, '') + extension;
}

function officialObjectPayload() {
  if (!showOfficialTree.value) return {};
  const dataOnly = form.mode === 'data';
  return {
    viewNames: checkedViews.value,
    procedureNames: dataOnly ? [] : checkedProcedures.value,
    functionNames: dataOnly ? [] : checkedFunctions.value,
    eventNames: dataOnly ? [] : checkedEvents.value,
    triggerNames: officialTriggerNamesPayload(!dataOnly && triggersIncluded.value),
  };
}

/** 校验选择并下载完整文件，避免重复提交。 @author yanch */
async function onExport() {
  if (exporting.value || loadingTables.value) return;
  if (form.engine === 'native' && nativeUnavailableReason.value) {
    ElMessage.warning(nativeUnavailableReason.value);
    return;
  }
  if (!props.dbConfigId) {
    ElMessage.warning('无有效连接');
    return;
  }
  if (catalogLoadError.value) {
    ElMessage.warning(catalogLoadError.value);
    return;
  }
  if (showOfficialTree.value && officialSelectionError.value) {
    ElMessage.warning(officialSelectionError.value);
    return;
  }
  if (!hasSelectedObjects.value) {
    ElMessage.warning(showOfficialTree.value ? '请至少选择一个要备份的对象' : '请至少选择一张表');
    return;
  }
  exporting.value = true;
  try {
    const request: Parameters<typeof exportSqlDump>[0] = {
      dbConfigId: props.dbConfigId,
      instanceName: props.instanceName,
      tableNames: checkedTables.value,
      mode: form.mode,
      engine: form.engine,
      pureSql: form.pureSql,
      ...(props.background ? { includeDatabaseObjects: includeDatabaseObjects.value } : {}),
      ...officialObjectPayload(),
      targetCollation:
        form.pureSql && form.mode !== 'data' ? form.targetCollation || undefined : undefined,
      includeUseDatabase: form.includeUseDatabase,
      includeCreateDatabase: form.includeCreateDatabase,
      foreignKeyChecks0: form.foreignKeyChecks0,
      createBulkInsert: form.createBulkInsert,
      oneRowPerLine: form.oneRowPerLine,
      includeDrop: form.includeDrop,
      includeVersionInfo: form.includeVersionInfo,
      convertBlobToHex: form.convertBlobToHex,
      maxRows: form.limitRows ? form.maxRows : 0,
    };
    if (props.background) {
      const { dbConfigId, engine, ...options } = request;
      const response: any = await startDbBackup({
        dbConfigId,
        instanceName: props.instanceName,
        engine,
        options: { ...options, fileName: fileName.value },
      });
      const task = response?.data ?? response;
      if (!task?.taskId) throw new Error(task?.msg || '未获取到导出任务');
      emit('started', task);
      visible.value = false;
      return;
    }
    const res: any = await exportSqlDump(request);
    // 兼容直出 Blob 与历史 { data: Blob } 包装，避免伪 .sql 文件
    // @author yanch
    const fileBlob = unwrapFileBlob(res);
    if (!fileBlob) {
      ElMessage.error('导出失败：未收到有效文件');
      return;
    }
    const errMsg = await readBlobErrorMessage(fileBlob);
    if (errMsg) {
      ElMessage.error(errMsg);
      return;
    }
    const extension = await resolveDownloadExtension(fileBlob, res);
    await downloadBlobAsFile(
      fileBlob,
      withExtension(fileName.value || `dump${extension}`, extension),
    );
    ElMessage.success('备份导出成功');
    visible.value = false;
  } catch (e: any) {
    ElMessage.error(e?.msg || e?.message || '导出失败');
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="$tr('数据库导出')"
    width="960px"
    :close-on-click-modal="!exporting"
    :close-on-press-escape="!exporting"
    :show-close="!exporting"
    destroy-on-close
    append-to-body
    class="sql-dump-dialog"
  >
    <fieldset class="dump-fields" :disabled="exporting" :aria-busy="exporting">
      <div class="dump-toolbar">
        <div class="mode-row">
          <span class="label">{{ $tr('SQL导出') }}</span>
          <ElRadioGroup v-model="form.mode" size="small">
            <ElRadioButton value="structure">{{ $tr('仅结构') }}</ElRadioButton>
            <ElRadioButton value="data">{{ $tr('仅数据') }}</ElRadioButton>
            <ElRadioButton value="both">{{ $tr('结构和数据') }}</ElRadioButton>
          </ElRadioGroup>
        </div>
        <div class="meta-row">
          <span class="label">{{ $tr('数据库名称') }}</span>
          <ElInput :model-value="instanceName" disabled style="width: 220px" />
          <span class="label">{{ $tr('导出文件名') }}</span>
          <ElInput v-model="fileName" style="flex: 1" placeholder="xxx.sql" />
        </div>
      </div>

      <div class="dump-body">
        <div v-loading="loadingTables" class="obj-pane">
          <div class="pane-title">
            <span>{{ $tr('对象') }}</span>
            <span class="pane-actions">
              <ElButton link type="primary" size="small" @click="toggleAll(true)">{{
                $tr('全选')
              }}</ElButton>
              <ElButton link size="small" @click="toggleAll(false)">{{ $tr('清空') }}</ElButton>
            </span>
          </div>
          <ElInput
            v-model="search"
            class="obj-search"
            :placeholder="$tr(showOfficialTree ? '搜索对象名' : '搜索表名')"
            :aria-label="$tr(showOfficialTree ? '搜索对象名' : '搜索表名')"
            clearable
          />
          <div class="folder">
            {{ $tr('已选择') }} {{ selectedObjectCount }} / {{ totalObjectCount }}
          </div>
          <!-- 高度由 .obj-scroll 吃满左侧剩余空间，避免固定 360px 与面板对不齐 -->
          <ElScrollbar class="obj-scroll">
            <div v-for="group in visibleGroups" :key="group.kind" class="obj-group">
              <div class="obj-group-head">
                <button
                  class="obj-caret"
                  type="button"
                  :aria-expanded="group.expanded"
                  :aria-label="$tr(group.expanded ? '收起' : '展开') + ' ' + $tr(group.title)"
                  @click="toggleExpanded(group.kind)"
                >
                  {{ group.expanded ? '▼' : '▶' }}
                </button>
                <ElCheckbox
                  :model-value="group.state.all"
                  :indeterminate="group.state.indeterminate"
                  :disabled="group.kind !== 'triggers' && group.filtered.length === 0"
                  :aria-label="$tr(group.title) + $tr('（全选）')"
                  @change="(checked: boolean | number | string) => toggleGroup(group.kind, !!checked)"
                >
                  {{ $tr(group.title) }}
                  <span class="obj-count">
                    {{
                      group.kind === 'triggers' && group.loadError
                        ? triggersIncluded
                          ? $tr('全部')
                          : $tr('已排除')
                        : `${group.state.selected}/${group.items.length}`
                    }}
                  </span>
                </ElCheckbox>
              </div>
              <div v-if="group.kind === 'triggers'" v-show="group.expanded" class="obj-children">
                <div v-if="group.loadError" class="obj-error">
                  {{
                    $tr(
                      triggersIncluded
                        ? '触发器清单加载失败，将随表导出全部触发器；也可取消勾选以跳过。'
                        : '触发器清单加载失败，已排除触发器。请关闭后重试以重新加载。',
                    )
                  }}
                </div>
                <div v-for="item in group.filtered" :key="item.key" class="obj-item-static">
                  {{ item.label }}
                </div>
                <div v-if="group.items.length && !group.filtered.length" class="obj-empty">
                  {{ $tr('无匹配对象') }}
                </div>
                <div v-else-if="!group.items.length && !group.loadError" class="obj-empty">
                  {{ $tr('没有对象') }}
                </div>
                <div class="obj-hint">{{ $tr('官方客户端只能整组包含或排除触发器') }}</div>
              </div>
              <ElCheckboxGroup
                v-else
                v-show="group.expanded"
                v-model="checkedByKind[group.kind].value"
                class="obj-children"
              >
                <ElCheckbox
                  v-for="item in group.filtered"
                  :key="item.key"
                  :value="item.key"
                >
                  {{ item.label }}
                </ElCheckbox>
                <div v-if="group.loadError" class="obj-error">
                  {{ $tr(`${group.title}清单加载失败，请关闭后重试`) }}
                </div>
                <div v-if="group.items.length && !group.filtered.length" class="obj-empty">
                  {{ $tr('无匹配对象') }}
                </div>
                <div v-else-if="!group.items.length && !group.loadError" class="obj-empty">
                  {{ $tr('没有对象') }}
                </div>
              </ElCheckboxGroup>
            </div>
          </ElScrollbar>
        </div>

        <div class="opt-pane">
          <div class="opt-group">
            <div class="opt-title">{{ $tr('导出方式') }}</div>
            <ElRadioGroup v-model="form.engine" :aria-label="$tr('导出方式')">
              <ElRadio value="jdbc">{{ $tr('Java 导出') }}</ElRadio>
              <ElRadio value="native" :disabled="form.pureSql || !!nativeUnavailableReason">{{
                $tr('官方客户端')
              }}</ElRadio>
            </ElRadioGroup>
            <ElCheckbox
              v-if="background && form.engine === 'jdbc'"
              v-model="form.includeDatabaseObjects"
              :disabled="!canIncludeDatabaseObjects"
            >{{ $tr('包含视图、独立序列和程序对象（全部表）') }}</ElCheckbox>
            <ElCheckbox v-model="form.pureSql" :disabled="!supportsPureSql">{{
              $tr('纯净 SQL（仅建表语句和 INSERT）')
            }}</ElCheckbox>
            <div v-if="form.pureSql" class="mt-2">
              <span>{{ $tr('目标排序规则') }}</span>
              <ElSelect
                v-model="form.targetCollation"
                :disabled="form.mode === 'data'"
                :aria-label="$tr('目标排序规则')"
                style="width: 100%"
              >
                <ElOption :label="$tr('保留源定义（默认）')" value="" />
                <ElOption label="utf8mb4_unicode_ci" value="utf8mb4_unicode_ci" />
                <ElOption label="utf8mb4_general_ci" value="utf8mb4_general_ci" />
                <ElOption label="utf8mb4_bin" value="utf8mb4_bin" />
              </ElSelect>
              <div class="hint">{{
                $tr('迁到 MariaDB 或旧版 MySQL 时可明确选择兼容规则；更换规则会改变比较与排序语义。')
              }}</div>
            </div>
            <div v-if="form.engine !== 'native'" class="hint">{{
              $tr(
                supportsPureSql
                  ? '纯净版使用源数据库方言，不含 USE、CREATE DATABASE、DROP、SET、触发器和存储过程。导入前选择目标库；导出结构时外键依赖表需一起勾选；仅数据可选择子表。'
                  : '当前纯净 SQL 支持 MySQL 兼容数据库，其他数据库可使用标准导出。',
              )
            }}</div>
            <ElAlert
              v-if="form.engine === 'native'"
              type="info"
              :closable="false"
              :title="
                $tr(
                  showOfficialTree
                    ? '使用服务端已配置的官方客户端（如 mysqldump / pg_dump）。左侧按类型勾选要备份的表、视图和程序对象；未勾选的不会写入备份。'
                    : '使用服务端配置的官方客户端；不可用时会提示错误。',
                )
              "
            />
            <ElAlert
              v-if="nativeUnavailableReason"
              type="info"
              :closable="false"
              :title="$tr(nativeUnavailableReason)"
            />
          </div>
          <ElDivider />
          <div class="opt-group">
            <div class="opt-title">{{
              $tr(form.engine === 'native' ? '官方客户端选项' : '把选项写进文件')
            }}</div>
            <ElCheckbox
              v-if="form.engine !== 'native'"
              v-model="form.includeUseDatabase"
              :disabled="form.pureSql"
            >{{ dialect.dumpUseOptionLabel }}</ElCheckbox>
            <ElCheckbox
              v-if="form.engine !== 'native'"
              v-model="form.includeCreateDatabase"
              :disabled="form.pureSql"
            >{{ $tr('包含创建库/Schema 语句') }}</ElCheckbox>
            <ElCheckbox
              v-if="form.engine !== 'native'"
              v-model="form.foreignKeyChecks0"
              :disabled="form.pureSql"
            >{{ dialect.dumpFkOptionLabel }}</ElCheckbox>
            <ElCheckbox
              v-model="form.createBulkInsert"
              :disabled="form.engine === 'native' && !nativeMysql"
            >{{ $tr('创建批量插入语句') }}</ElCheckbox>
            <ElCheckbox
              v-model="form.oneRowPerLine"
              :disabled="!form.createBulkInsert || form.engine === 'native'"
              class="indent"
            >
              {{ $tr('每行一条记录') }}
            </ElCheckbox>
            <ElCheckbox
              v-model="form.includeDrop"
              :disabled="
                form.pureSql ||
                  (form.engine === 'native' &&
                    !nativeMysql &&
                    dialect.family !== 'POSTGRES_LIKE')
              "
            >{{ $tr('包含 "DROP" 语句') }}</ElCheckbox>
            <ElCheckbox
              v-model="form.includeVersionInfo"
              :disabled="form.pureSql || (form.engine === 'native' && !nativeMysql)"
            >{{ $tr('在备份文件中包含版本信息') }}</ElCheckbox>
            <ElCheckbox v-if="form.engine !== 'native'" v-model="form.convertBlobToHex">{{
              $tr('将 BLOB 转为 HEX')
            }}</ElCheckbox>
          </div>
          <div v-if="form.engine === 'native'" class="hint">
            <p>{{
              $tr(
                nativeMysql
                  ? 'mysqldump：未勾选的表/视图不会导出；存储过程与函数使用 --routines，事件使用 --events。触发器只能整组包含或排除，取消勾选时加 --skip-triggers。勾选部分例程时会从官方输出中只保留所选对象。'
                  : dialect.family === 'POSTGRES_LIKE'
                    ? 'pg_dump：按所选表和视图添加 --table；存储过程与函数在勾选后追加到备份中。瀚高 / 金仓 / GaussDB 同样使用 pg_dump 兼容参数。触发器只能整组随表导出或全部排除。'
                    : '当前官方客户端只支持有限的选表导出，精细选项请改用 Java 导出。',
              )
            }}</p>
          </div>
          <div v-else class="hint">
            <ElCheckbox
              v-model="form.limitRows"
              :disabled="form.mode === 'structure'"
            >{{ $tr('限制每表数据行数') }}</ElCheckbox>
            <ElInputNumber
              v-if="form.limitRows"
              v-model="form.maxRows"
              :min="1"
              :max="2147483647"
              :aria-label="$tr('每表数据行数上限')"
            />
            <p>{{
              $tr('默认导出所选表的全部数据。导出文件供同类型数据库导入；不同产品之间迁移请使用复制到不同主机。')
            }}</p>
          </div>
        </div>
      </div>
    </fieldset>
    <div v-if="catalogLoadError" class="obj-error footer-error" role="alert">
      {{ $tr(catalogLoadError) }}
    </div>
    <div v-else-if="officialSelectionError" class="obj-error footer-error" role="alert">
      {{ $tr(officialSelectionError) }}
    </div>
    <template #footer>
      <ElButton
        :loading="exporting"
        :disabled="loadingTables || !hasSelectedObjects || !!officialSelectionError || !!catalogLoadError"
        type="primary"
        @click="onExport"
      >{{ $tr('导出') }}</ElButton>
      <ElButton :disabled="exporting" @click="visible = false">{{ $tr('关闭') }}</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.dump-fields { border: 0; margin: 0; padding: 0; min-width: 0; }
.sql-dump-dialog { max-width: calc(100vw - 32px); }

.dump-toolbar {
  margin-bottom: 12px;
}
.mode-row,
.meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 8px;
}
.label {
  font-size: var(--vc-ui-font-size, 13px);
  color: var(--el-text-color-regular);
  white-space: nowrap;
}
.dump-body {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 12px;
  /* 主体固定高度，左右栏对齐，表列表在剩余空间内滚动 */
  height: 480px;
}
.obj-pane,
.opt-pane {
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--el-bg-color);
  min-height: 0;
  overflow: hidden;
}
.obj-pane {
  display: flex;
  flex-direction: column;
}
.obj-search,
.pane-title,
.folder {
  flex-shrink: 0;
}
.obj-scroll {
  flex: 1;
  /* flex 子项用 height:0 吃满左侧剩余高度并内部滚动 */
  height: 0;
  min-height: 0;
}
.opt-pane {
  overflow-y: auto;
}
.pane-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  font-weight: 600;
}
.obj-group {
  margin: 2px 0 8px;
}
.obj-group-head {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 24px;
}
.obj-caret {
  flex-shrink: 0;
  width: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
}
.obj-count {
  margin-left: 4px;
  color: var(--el-text-color-secondary);
  font-weight: 400;
  font-size: var(--vc-ui-font-size-sm, 12px);
}
.obj-children {
  display: flex;
  flex-direction: column;
  gap: 4px;
  /* 对象名相对分组标题缩进，避免和「表 / 视图」左对齐 */
  padding-left: 26px;
  margin-top: 4px;
}
.obj-empty,
.obj-hint,
.obj-error,
.obj-item-static {
  padding: 2px 0 4px;
  font-size: var(--vc-ui-font-size-sm, 12px);
}
.obj-empty,
.obj-hint,
.obj-item-static {
  color: var(--el-text-color-secondary);
}
.obj-error {
  color: var(--el-color-danger);
  line-height: 1.5;
}
.footer-error {
  margin: 8px 0 0;
}
.folder {
  margin: 4px 0;
  font-size: var(--vc-ui-font-size-sm, 12px);
  color: var(--el-text-color-secondary);
}
.opt-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.opt-title {
  font-weight: 600;
  margin-bottom: 4px;
}
.indent {
  margin-left: 22px;
}
.hint {
  margin-top: 16px;
  font-size: var(--vc-ui-font-size-sm, 12px);
  color: var(--el-text-color-secondary);
  line-height: 1.5;
}
@media (max-width: 680px) {
  .dump-body {
    grid-template-columns: 1fr;
    height: auto;
    max-height: 70vh;
    overflow-y: auto;
  }
  .obj-pane {
    min-height: 260px;
  }
}
</style>
