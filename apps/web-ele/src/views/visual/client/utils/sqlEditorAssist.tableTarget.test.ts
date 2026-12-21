import { describe, expect, it } from 'vitest';

import {
  parseTableRefsFromStatement,
  resolveEditorTableAction,
  resolveLocateButtonAction,
  resolveLocateTableTarget,
  resolveTableTargetFromEditor,
} from './sqlEditorAssist';

describe('SQL 编辑器右键表定位', () => {
  const highGoSql = 'SELECT * FROM "app"."orders" LIMIT 200';

  it('能从瀚高带引号的 schema.table 里还原真表', () => {
    expect(parseTableRefsFromStatement(highGoSql)).toEqual([
      { schema: 'app', table: 'orders', alias: 'orders' },
    ]);
    expect(resolveTableTargetFromEditor(highGoSql, '"orders"')).toEqual({
      schema: 'app',
      table: 'orders',
    });
    expect(resolveTableTargetFromEditor(highGoSql, '"app"."orders"')).toEqual({
      schema: 'app',
      table: 'orders',
    });
  });

  it('瀚高把 schema 留在表名里，不拿它去切换数据库', () => {
    expect(resolveEditorTableAction({
      dbType: 'HIGHGO',
      instanceName: 'highgo',
      schema: 'app',
      table: 'orders',
    })).toEqual({
      instanceName: 'highgo',
      tableName: 'app.orders',
      schemaName: 'app',
    });
    expect(resolveEditorTableAction({
      dbType: 'HIGHGO',
      instanceName: 'highgo',
      tabSchema: 'audit',
      table: 'logs',
    })).toEqual({
      instanceName: 'highgo',
      tableName: 'audit.logs',
      schemaName: 'audit',
    });
  });

  it('定位时选中的表优先于语句里的第一张表', () => {
    const sql = 'SELECT * FROM orders o JOIN users u ON o.id = u.id';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('users'),
      rawToken: 'users',
      explicitSelection: true,
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toEqual({ instanceName: 'app', tableName: 'users' });
  });

  it('没选中名称时，即使语句只有一张表也不按光标猜表', () => {
    const sql = 'SELECT id FROM `shop`.`orders` LIMIT 200';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: 0,
      rawToken: 'SELECT',
      dbType: 'MY_SQL',
      instanceName: 'current',
    })).toBeNull();
  });

  it('选中别名时还原成真表，避免切回连接后把 d 当成表名', () => {
    const sql = 'SELECT d.id FROM orders d JOIN users u ON d.id = u.id';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('d.id'),
      rawToken: 'd',
      explicitSelection: true,
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toEqual({ instanceName: 'app', tableName: 'orders' });
  });

  it('选中名叫 order 的表时仍按 FROM 里的真表定位', () => {
    const sql = 'SELECT * FROM `order`';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('order'),
      rawToken: 'order',
      explicitSelection: true,
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toEqual({ instanceName: 'app', tableName: 'order' });
  });

  it('选中视图或函数名时，即使它不在 FROM 里也保留该名称', () => {
    const sql = 'SELECT calc_total(1) FROM dual';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('calc_total'),
      rawToken: 'calc_total',
      explicitSelection: true,
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toEqual({ instanceName: 'app', tableName: 'calc_total' });
  });

  it('多表语句里没选中名称时不猜表', () => {
    const sql = 'SELECT id FROM orders o JOIN users u ON o.id = u.id';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('id'),
      rawToken: 'id',
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toBeNull();
  });

  it('瀚高选中 schema.table 时定位保留 schema', () => {
    const sql = 'SELECT * FROM "audit"."logs"';
    expect(resolveLocateTableTarget({
      fullSql: sql,
      offset: sql.indexOf('"audit"'),
      rawToken: '"audit"."logs"',
      explicitSelection: true,
      dbType: 'HIGHGO',
      instanceName: 'highgo',
      tabSchema: 'public',
    })).toEqual({
      instanceName: 'highgo',
      tableName: 'audit.logs',
      schemaName: 'audit',
    });
  });

  it('MySQL 的前缀仍然是库名', () => {
    expect(resolveEditorTableAction({
      dbType: 'MY_SQL',
      instanceName: 'current',
      schema: 'other',
      table: 'orders',
    })).toEqual({
      instanceName: 'other',
      tableName: 'orders',
    });
  });
});

describe('定位按钮决策', () => {
  it('选中对象名时优先定位该对象，不走已保存查询', () => {
    const sql = 'SELECT * FROM users';
    expect(resolveLocateButtonAction({
      fullSql: sql,
      offset: sql.indexOf('users'),
      rawToken: 'users',
      explicitSelection: true,
      dbType: 'MY_SQL',
      instanceName: 'app',
      savedQueryId: 9,
    })).toEqual({
      kind: 'object',
      instanceName: 'app',
      objectName: 'users',
    });
  });

  it('没选中且查询已保存时定位已保存查询', () => {
    expect(resolveLocateButtonAction({
      fullSql: 'SELECT 1',
      offset: 0,
      dbType: 'MY_SQL',
      instanceName: 'app',
      savedQueryId: 9,
      openedTableName: 'orders',
    })).toEqual({
      kind: 'query',
      instanceName: 'app',
      savedQueryId: 9,
    });
  });

  it('没选中、未保存、但是打开表页签时定位那张表', () => {
    expect(resolveLocateButtonAction({
      fullSql: 'SELECT * FROM orders LIMIT 200',
      offset: 0,
      dbType: 'MY_SQL',
      instanceName: 'app',
      openedTableName: 'orders',
    })).toEqual({
      kind: 'table',
      instanceName: 'app',
      tableName: 'orders',
    });
  });

  it('没选中、未保存、也不是打开表时不做任何处理', () => {
    expect(resolveLocateButtonAction({
      fullSql: 'SELECT 1',
      offset: 0,
      dbType: 'MY_SQL',
      instanceName: 'app',
    })).toBeNull();
  });
});
