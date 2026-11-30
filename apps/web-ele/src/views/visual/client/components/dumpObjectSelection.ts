/** 官方客户端导出对象分组：按方言列出可备份类型，并计算全选/半选状态。 @author yanch */
export type DumpObjectKind =
  | 'tables'
  | 'views'
  | 'procedures'
  | 'functions'
  | 'events'
  | 'triggers';

export interface DumpObjectItem {
  key: string;
  label: string;
}

export const DUMP_OBJECT_TITLES: Record<DumpObjectKind, string> = {
  tables: '表',
  views: '视图',
  procedures: '存储过程',
  functions: '函数',
  events: '事件',
  triggers: '触发器',
};

/** 官方工具只能整组包含或排除，不能按单个对象勾选子集的类型。 */
export const GROUP_ONLY_KINDS: DumpObjectKind[] = ['triggers'];

export const TRIGGERS_REQUIRE_TABLE_OR_VIEW =
  '触发器需随表或视图一起导出，请至少再选择一张表或一个视图';

export const SELECT_AT_LEAST_ONE_OBJECT = '请至少选择一个要备份的对象';

/** 官方工具能按对象勾选备份的类型；仅数据时不导出过程、函数、事件、触发器定义。 */
export function officialDumpObjectKinds(
  family?: string,
  mode?: string,
): DumpObjectKind[] {
  const dataOnly = mode === 'data';
  if (family === 'MYSQL_LIKE') {
    return dataOnly
      ? ['tables', 'views']
      : ['tables', 'views', 'procedures', 'functions', 'events', 'triggers'];
  }
  if (family === 'POSTGRES_LIKE') {
    return dataOnly
      ? ['tables', 'views']
      : ['tables', 'views', 'procedures', 'functions', 'triggers'];
  }
  return ['tables'];
}

export function isGroupOnlyKind(kind: DumpObjectKind) {
  return GROUP_ONLY_KINDS.includes(kind);
}

export function mapDumpTable(raw: any): DumpObjectItem | null {
  const key = String(raw?.qualifiedName || raw?.tableName || raw?.name || '').trim();
  if (!key) return null;
  const tableName = String(raw?.rawTableName || raw?.tableName || key);
  const schema = String(raw?.schemaName || '').trim();
  const label =
    schema && key.toLowerCase() !== tableName.toLowerCase()
      ? `${schema}.${tableName}`
      : tableName;
  return { key, label };
}

export function mapDumpObject(raw: any): DumpObjectItem | null {
  const key = String(raw?.objectName || raw?.qualifiedName || raw?.name || '').trim();
  if (!key) return null;
  const schema = String(raw?.schemaName || '').trim();
  const bare =
    schema && key.includes('.') ? key.slice(key.indexOf('.') + 1) : key;
  const display = String(raw?.displayName || '').trim();
  const label =
    display && display !== key && display !== bare
      ? `${bare} (${display})`
      : schema && key.toLowerCase() !== bare.toLowerCase()
        ? `${schema}.${bare}`
        : bare;
  return { key, label };
}

export function groupCheckState(items: DumpObjectItem[], checked: string[]) {
  const keys = items.map((item) => item.key);
  const selected = keys.filter((key) => checked.includes(key)).length;
  return {
    all: keys.length > 0 && selected === keys.length,
    none: selected === 0,
    indeterminate: selected > 0 && selected < keys.length,
    selected,
    total: keys.length,
  };
}

/** 右键单表时只预勾该表；库级入口默认勾选该组全部对象。 */
export function resolveCheckedKeys(
  items: DumpObjectItem[],
  preselected: string[] | undefined,
  applyPreselect: boolean,
): string[] {
  const keys = items.map((item) => item.key);
  if (!applyPreselect || !preselected?.length) return [...keys];
  const exact = keys.filter((key) => preselected.includes(key));
  if (exact.length) return exact;
  return keys.filter((key) =>
    preselected.some(
      (name) =>
        key === name || key.endsWith(`.${name}`) || name.endsWith(`.${key}`),
    ),
  );
}

/**
 * 触发器在官方导出里只能整组包含或排除。
 * 包含时传 null（后端按「随表导出全部触发器」处理，不把加载失败当成 --skip-triggers）；
 * 排除时传空数组。
 */
export function officialTriggerNamesPayload(included: boolean): string[] | null {
  return included ? null : [];
}

/** 官方客户端提交前的选择校验，需与后端 NativeDumpSupport.officialSelectionError 一致。 */
export function officialBackupSelectionError(input: {
  tableCount: number;
  viewCount: number;
  otherCount: number;
  triggerIncluded: boolean;
  includeDatabaseObjects?: boolean;
}): string {
  const hasTableOrView = input.tableCount + input.viewCount > 0;
  const hasAny =
    hasTableOrView ||
    input.otherCount > 0 ||
    input.triggerIncluded ||
    !!input.includeDatabaseObjects;
  if (!hasAny) return SELECT_AT_LEAST_ONE_OBJECT;
  if (input.triggerIncluded && !hasTableOrView) return TRIGGERS_REQUIRE_TABLE_OR_VIEW;
  return '';
}
