<script lang="ts" setup>
/**
 * 对象树右键菜单（SQLyog 风格）
 * - instance / tables / table / savedQuery
 * - views|procedures|functions|triggers|events 文件夹与叶子：执行/创建/改变/删除
 * @author yanch
 */
defineOptions({ name: 'ObjectTreeContextMenu' });

export type TreeCtxAction =
  | 'refreshInstance'
  | 'refreshTree'
  | 'refreshTables'
  | 'createDatabase'
  | 'alterDatabase'
  | 'dropDatabase'
  | 'importData'
  | 'exportInstanceSql'
  | 'runSqlScript'
  | 'exportTableSchemaExcel'
  | 'createTable'
  | 'copyDbToHost'
  | 'openTable'
  | 'viewTableInfo'
  | 'truncateTable'
  | 'dropTable'
  | 'alterTable'
  | 'copyDdl'
  | 'copyTable'
  | 'pasteTable'
  | 'exportTableExcel'
  | 'exportTableSql'
  | 'openSavedQuery'
  | 'renameSavedQuery'
  | 'deleteSavedQuery'
  | 'copySavedQuerySql'
  | 'executeProgramObject'
  | 'createProgramObject'
  | 'alterProgramObject'
  | 'dropProgramObject';

const PROGRAM_KINDS = new Set([
  'views',
  'procedures',
  'functions',
  'triggers',
  'events',
]);

const PROGRAM_LABEL: Record<string, string> = {
  views: '视图',
  procedures: '存储过程',
  functions: '函数',
  triggers: '触发器',
  events: '事件',
};

const props = withDefaults(
  defineProps<{
    visible: boolean;
    x: number;
    y: number;
    /** instance | folder | table | savedQuery | views|... | blank */
    targetType: string;
    /** folder 时的 objectKind，如 tables / queries / views */
    objectKind?: string;
    /** 一级节点称呼：数据库 / 模式（Oracle 族） */
    instanceLabel?: string;
    /** 是否允许建删一级节点；Oracle/达梦由 DBA 操作，SQLite 由文件系统决定 */
    canManageInstance?: boolean;
    /** MySQL 族可改字符集和排序规则，SQL Server 可改默认排序规则 */
    canAlterDatabase?: boolean;
  }>(),
  { instanceLabel: '数据库', canManageInstance: true, canAlterDatabase: false },
);

const emit = defineEmits<{
  close: () => void;
  action: (action: TreeCtxAction) => void;
}>();

const isBlank = () => props.targetType === 'blank';
const isDb = () => props.targetType === 'instance';
const isTablesFolder = () =>
  props.targetType === 'folder' && props.objectKind === 'tables';
const isTable = () => props.targetType === 'table';
const isSavedQuery = () => props.targetType === 'savedQuery';

/** 可编程对象文件夹（创建入口） */
const isProgramFolder = () =>
  props.targetType === 'folder' && PROGRAM_KINDS.has(props.objectKind || '');

/** 可编程对象叶子 */
const isProgramLeaf = () => PROGRAM_KINDS.has(props.targetType);

function programLabel() {
  if (isProgramFolder()) {
    return PROGRAM_LABEL[props.objectKind || ''] || '对象';
  }
  return PROGRAM_LABEL[props.targetType] || '对象';
}

function onAction(action: TreeCtxAction) {
  emit('action', action);
  emit('close');
}
</script>

<template>
  <Teleport to="body">
    <div
      v-show="visible"
      class="obj-ctx-menu"
      :style="{ left: `${x}px`, top: `${y}px` }"
      @click.stop
      @contextmenu.prevent
    >
      <template v-if="isBlank()">
        <div class="item" @click="onAction('createDatabase')">{{ $tr('创建数据库') }}</div>
        <div class="item" @click="onAction('refreshTree')">{{ $tr('刷新') }}</div>
      </template>
      <!-- Schema/Owner 刷新沿用实例动作，父级携带 schemaName 精确清理缓存。 -->
      <template v-else-if="targetType === 'schema'">
        <div class="item" @click="onAction('refreshInstance')">{{ $tr('刷新') }} Schema</div>
      </template>
      <template v-else-if="isDb()">
        <div class="item" @click="onAction('refreshInstance')">
          {{ $tr('刷新') }}{{ instanceLabel }}
        </div>
        <div class="divider" />
        <template v-if="canManageInstance">
          <div class="item" @click="onAction('createDatabase')">
            {{ $tr('创建') }}{{ $tr(instanceLabel === '模式' ? '数据库' : instanceLabel) }}
          </div>
          <div
            v-if="canAlterDatabase"
            class="item"
            @click="onAction('alterDatabase')"
          >
            {{ $tr('改变数据库') }}
          </div>
          <div class="item danger" @click="onAction('dropDatabase')">
            {{ $tr('删除') }}{{ instanceLabel }}
          </div>
          <div class="divider" />
        </template>
        <div class="item" @click="onAction('importData')">{{ $tr('导入数据库备份') }}</div>
        <div class="item" @click="onAction('exportInstanceSql')">
          {{ $tr('导出/备份') }}{{ instanceLabel }}
        </div>
        <div class="item" @click="onAction('copyDbToHost')">
          {{ $tr('将') }}{{ instanceLabel }}{{ $tr('复制到不同主机') }}
        </div>
        <div class="item" @click="onAction('runSqlScript')">{{ $tr('执行 SQL 脚本') }}</div>
        <div class="item" @click="onAction('exportTableSchemaExcel')">
          {{ $tr('把表结构导出为 Excel') }}
        </div>
      </template>
      <template v-else-if="isTablesFolder()">
        <div class="item" @click="onAction('refreshTables')">{{ $tr('刷新') }}</div>
        <div class="divider" />
        <div class="item" @click="onAction('createTable')">{{ $tr('创建表') }}</div>
        <div class="item" @click="onAction('pasteTable')">{{ $tr('粘贴表 (Ctrl+V)') }}</div>
        <div class="item" @click="onAction('copyDbToHost')">{{ $tr('将表复制到不同主机') }}</div>
      </template>
      <template v-else-if="isProgramFolder()">
        <div class="item" @click="onAction('createProgramObject')">
          {{ $tr('创建') }}{{ programLabel() }}
        </div>
      </template>
      <template v-else-if="isProgramLeaf()">
        <div class="item" @click="onAction('executeProgramObject')">
          {{ $tr('执行') }}
        </div>
        <div class="item" @click="onAction('createProgramObject')">
          {{ $tr('创建') }}{{ programLabel() }}
        </div>
        <div class="item" @click="onAction('alterProgramObject')">
          {{ $tr('改变') }}{{ programLabel() }}
        </div>
        <div class="item danger" @click="onAction('dropProgramObject')">
          {{ $tr('删除') }}{{ programLabel() }}
        </div>
      </template>
      <template v-else-if="isTable()">
        <div class="item" @click="onAction('openTable')">{{ $tr('打开表 (F11)') }}</div>
        <div class="item" @click="onAction('viewTableInfo')">{{ $tr('查看表信息') }}</div>
        <div class="item danger" @click="onAction('truncateTable')">{{ $tr('清空表') }}</div>
        <div class="item danger" @click="onAction('dropTable')">{{ $tr('删除表') }}</div>
        <div class="item" @click="onAction('alterTable')">{{ $tr('改变表') }}</div>
        <div class="item" @click="onAction('copyDdl')">{{ $tr('复制 DDL') }}</div>
        <div class="item" @click="onAction('copyTable')">{{ $tr('复制表 (Ctrl+C)') }}</div>
        <div class="item" @click="onAction('copyDbToHost')">{{ $tr('将表复制到不同主机') }}</div>
        <div class="divider" />
        <div class="item" @click="onAction('exportTableExcel')">{{ $tr('导出为 Excel') }}</div>
        <div class="item" @click="onAction('exportTableSql')">{{ $tr('导出为 SQL') }}</div>
      </template>
      <template v-else-if="isSavedQuery()">
        <div class="item" @click="onAction('openSavedQuery')">{{ $tr('打开') }}</div>
        <div class="item" @click="onAction('renameSavedQuery')">{{ $tr('重命名') }}</div>
        <div class="item" @click="onAction('copySavedQuerySql')">{{ $tr('复制 SQL') }}</div>
        <div class="item danger" @click="onAction('deleteSavedQuery')">{{ $tr('删除') }}</div>
      </template>
      <div v-else class="item muted">{{ $tr('暂无可用操作') }}</div>
    </div>
  </Teleport>
</template>

<style scoped>
.obj-ctx-menu {
  position: fixed;
  z-index: 4000;
  min-width: 200px;
  padding: 4px 0;
  background: var(--el-bg-color-overlay);
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  box-shadow: var(--el-box-shadow-light);
  color: var(--el-text-color-primary);
  font-size: var(--vc-ui-font-size, 13px);
}
.item {
  padding: 8px 14px;
  cursor: pointer;
  white-space: nowrap;
}
.item:hover {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
.item.danger:hover {
  color: var(--el-color-danger);
}
.item.muted {
  color: var(--el-text-color-secondary);
}
.divider {
  height: 1px;
  margin: 4px 0;
  background: var(--el-border-color-lighter);
}
</style>
