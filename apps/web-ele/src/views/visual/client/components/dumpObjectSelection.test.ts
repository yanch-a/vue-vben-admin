import { describe, expect, it } from 'vitest';
import {
  groupCheckState,
  isGroupOnlyKind,
  mapDumpObject,
  mapDumpTable,
  officialBackupSelectionError,
  officialDumpObjectKinds,
  officialTriggerNamesPayload,
  resolveCheckedKeys,
  TRIGGERS_REQUIRE_TABLE_OR_VIEW,
} from './dumpObjectSelection';

/** 官方导出对象树：按库族列出类型，半选与预勾选规则要稳定。 @author yanch */
describe('官方客户端导出对象选择', () => {
  it('按官方工具能力列出类型，仅数据不含例程定义', () => {
    expect(officialDumpObjectKinds('MYSQL_LIKE', 'both')).toEqual([
      'tables', 'views', 'procedures', 'functions', 'events', 'triggers',
    ]);
    expect(officialDumpObjectKinds('MYSQL_LIKE', 'data')).toEqual(['tables', 'views']);
    expect(officialDumpObjectKinds('POSTGRES_LIKE', 'both')).toEqual([
      'tables', 'views', 'procedures', 'functions', 'triggers',
    ]);
    expect(officialDumpObjectKinds('POSTGRES_LIKE', 'structure')).not.toContain('events');
    expect(officialDumpObjectKinds('SQLITE_LIKE', 'both')).toEqual(['tables']);
    expect(officialDumpObjectKinds('ORACLE_LIKE', 'both')).toEqual(['tables']);
  });

  it('表和程序对象都能解析限定名，半选状态正确', () => {
    expect(mapDumpTable({ qualifiedName: 'public.t', rawTableName: 't', schemaName: 'public', tableName: 't' }))
      .toEqual({ key: 'public.t', label: 'public.t' });
    expect(mapDumpObject({ objectName: 'public.fn', schemaName: 'public', displayName: 'fn' }))
      .toEqual({ key: 'public.fn', label: 'public.fn' });
    const items = [{ key: 'a', label: 'a' }, { key: 'b', label: 'b' }];
    expect(groupCheckState(items, ['a']).indeterminate).toBe(true);
    expect(groupCheckState(items, ['a', 'b']).all).toBe(true);
    expect(groupCheckState(items, []).none).toBe(true);
  });

  it('右键单表只预勾该表，库级入口默认全选', () => {
    const items = [{ key: 'public.child', label: 'child' }, { key: 'public.parent', label: 'parent' }];
    expect(resolveCheckedKeys(items, ['child'], true)).toEqual(['public.child']);
    expect(resolveCheckedKeys(items, ['public.parent'], true)).toEqual(['public.parent']);
    expect(resolveCheckedKeys(items, ['missing'], true)).toEqual([]);
    expect(resolveCheckedKeys(items, undefined, false).sort()).toEqual(['public.child', 'public.parent']);
  });

  it('触发器只能整组包含或排除，不能单独作为一次备份', () => {
    expect(isGroupOnlyKind('triggers')).toBe(true);
    expect(isGroupOnlyKind('tables')).toBe(false);
    expect(officialTriggerNamesPayload(true)).toBeNull();
    expect(officialTriggerNamesPayload(false)).toEqual([]);
    expect(officialBackupSelectionError({
      tableCount: 0, viewCount: 0, otherCount: 0, triggerIncluded: true,
    })).toBe(TRIGGERS_REQUIRE_TABLE_OR_VIEW);
    expect(officialBackupSelectionError({
      tableCount: 0, viewCount: 1, otherCount: 0, triggerIncluded: true,
    })).toBe('');
    expect(officialBackupSelectionError({
      tableCount: 1, viewCount: 0, otherCount: 0, triggerIncluded: false,
    })).toBe('');
  });
});
