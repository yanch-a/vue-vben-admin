import { describe, expect, it } from 'vitest';

import { resolveSqlDialect } from './sqlDialect';
import {
  generateTableDesignSql,
  type TableDesignColumn,
  type TableDesignModel,
} from './tableDesignerDialect';
import {
  metadataInstanceName,
  metadataTableName,
  parseQueryTables,
} from '../utils/resultRowSql';
import { listSqlStatements } from '../utils/sqlEditorAssist';
import { topLevelWords } from '../utils/sqlTopLevel';

function makeCol(overrides: Partial<TableDesignColumn> = {}): TableDesignColumn {
  return {
    id: 'c1',
    originalName: 'name',
    name: 'name',
    dataType: 'VARCHAR2',
    length: '50',
    scale: '',
    nullable: false,
    primary: false,
    autoIncrement: false,
    defaultValue: '',
    comment: '',
    ...overrides,
  };
}

function makeModel(tableName: string, columns: TableDesignColumn[]): TableDesignModel {
  return {
    originalTableName: tableName,
    tableName,
    comment: '',
    engine: '',
    charset: '',
    columns,
    indexes: [],
    foreignKeys: [],
    options: {},
  };
}

describe('其他数据库族 P0/P1 回归测试', () => {
  describe('[P0-3] SQL Server appendLimit', () => {
    const ss = resolveSqlDialect('SQL_SERVER');

    it('在 SELECT 和 SELECT DISTINCT/ALL 后正确插入 TOP (N)', () => {
      expect(ss.appendLimit('SELECT * FROM dbo.users;', 100)).toBe('SELECT TOP (100) * FROM dbo.users');
      expect(ss.appendLimit('SELECT DISTINCT status FROM dbo.users', 100)).toBe(
        'SELECT DISTINCT TOP (100) status FROM dbo.users',
      );
      expect(ss.appendLimit('SELECT ALL id FROM dbo.users', 50)).toBe(
        'SELECT ALL TOP (50) id FROM dbo.users',
      );
    });

    it('已有 TOP n / TOP (n) / OFFSET...FETCH / WITH 时不重复插入', () => {
      expect(ss.appendLimit('SELECT TOP 20 * FROM dbo.users', 100)).toBe('SELECT TOP 20 * FROM dbo.users');
      expect(ss.appendLimit('SELECT TOP (20) * FROM dbo.users', 100)).toBe('SELECT TOP (20) * FROM dbo.users');
      expect(ss.appendLimit('SELECT DISTINCT TOP 20 status FROM dbo.users', 100)).toBe(
        'SELECT DISTINCT TOP 20 status FROM dbo.users',
      );
      const paged = 'SELECT * FROM dbo.users ORDER BY id OFFSET 0 ROWS FETCH NEXT 20 ROWS ONLY';
      expect(ss.appendLimit(paged, 100)).toBe(paged);
      const cte = 'WITH c AS (SELECT 1 AS n) SELECT * FROM c';
      expect(ss.appendLimit(cte, 100)).toBe(cte);
    });
  });

  describe('[P0-4] Oracle ALTER TABLE MODIFY 可空性不重复输出', () => {
    it('NOT NULL 列仅修改长度时不输出 NOT NULL，避免 ORA-01442', () => {
      const before = makeCol({ nullable: false, length: '50' });
      const after = makeCol({ nullable: false, length: '100' });
      const res = generateTableDesignSql({ mode: 'alter', dbType: 'ORACLE', schema: 'HR', model: makeModel('EMP', [after]), original: makeModel('EMP', [before]) });
      expect(res.errors).toEqual([]);
      expect(res.statements).toEqual(['ALTER TABLE "HR"."EMP" MODIFY ("name" VARCHAR2(100));']);
    });

    it('NULL 列仅修改长度时不输出 NULL，避免 ORA-01451', () => {
      const before = makeCol({ nullable: true, length: '50' });
      const after = makeCol({ nullable: true, length: '100' });
      const res = generateTableDesignSql({ mode: 'alter', dbType: 'ORACLE', schema: 'HR', model: makeModel('EMP', [after]), original: makeModel('EMP', [before]) });
      expect(res.errors).toEqual([]);
      expect(res.statements).toEqual(['ALTER TABLE "HR"."EMP" MODIFY ("name" VARCHAR2(100));']);
    });

    it('可空性真正变化时才输出 NOT NULL 或 NULL', () => {
      const nullCol = makeCol({ nullable: true, length: '50' });
      const notNullCol = makeCol({ nullable: false, length: '50' });
      const toNotNull = generateTableDesignSql({ mode: 'alter', dbType: 'ORACLE', schema: 'HR', model: makeModel('EMP', [notNullCol]), original: makeModel('EMP', [nullCol]) });
      expect(toNotNull.statements).toEqual(['ALTER TABLE "HR"."EMP" MODIFY ("name" VARCHAR2(50) NOT NULL);']);
      const toNull = generateTableDesignSql({ mode: 'alter', dbType: 'ORACLE', schema: 'HR', model: makeModel('EMP', [nullCol]), original: makeModel('EMP', [notNullCol]) });
      expect(toNull.statements).toEqual(['ALTER TABLE "HR"."EMP" MODIFY ("name" VARCHAR2(50) NULL);']);
    });
  });

  describe('[P1-4] PG / Oracle / H2 默认删除表不带 CASCADE', () => {
    it('dropTableSql 默认不包含 CASCADE 或 CASCADE CONSTRAINTS', () => {
      expect(resolveSqlDialect('POSTGRESQL').dropTableSql('public', 'orders')).toBe(
        'DROP TABLE IF EXISTS "public"."orders";',
      );
      expect(resolveSqlDialect('ORACLE').dropTableSql('HR', 'EMP')).toBe(
        'DROP TABLE "HR"."EMP";',
      );
      expect(resolveSqlDialect('H2').dropTableSql('PUBLIC', 'ORDERS')).toBe(
        'DROP TABLE IF EXISTS "PUBLIC"."ORDERS";',
      );
    });
  });

  describe('[P1-5] 跨 Schema 查询元数据定位', () => {
    it('Oracle 保留 owner.table，达梦与 H2 切换 instanceName，PG 保留显式 public.', () => {
      expect(metadataTableName({ schema: 'HR', table: 'EMPLOYEES' }, 'ORACLE')).toBe('HR.EMPLOYEES');
      expect(metadataInstanceName({ schema: 'HR', table: 'EMPLOYEES' }, 'ORACLE', 'ORCLPDB1')).toBe('ORCLPDB1');

      expect(metadataTableName({ schema: 'APP', table: 'ORDERS' }, 'DM')).toBe('ORDERS');
      expect(metadataInstanceName({ schema: 'APP', table: 'ORDERS' }, 'DM', 'SYSDBA')).toBe('APP');

      expect(metadataTableName({ schema: 'APP', table: 'ORDERS' }, 'H2')).toBe('ORDERS');
      expect(metadataInstanceName({ schema: 'APP', table: 'ORDERS' }, 'H2', 'PUBLIC')).toBe('APP');

      expect(metadataTableName({ schema: 'public', table: 'users' }, 'POSTGRESQL')).toBe('public.users');
      expect(metadataInstanceName({ schema: 'public', table: 'users' }, 'POSTGRESQL', 'mydb')).toBe('mydb');
    });
  });

  describe('[P1-6] SQL 词法扫描按方言区分 # 注释和反斜杠转义', () => {
    it('PostgreSQL JSONB #> / #>> 不被当作注释截断', () => {
      const pgSql = "SELECT id, payload #>> '{user,name}' AS uname FROM public.events WHERE id = 1";
      expect(parseQueryTables(pgSql, 'POSTGRESQL')).toEqual([{ schema: 'public', table: 'events' }]);
      expect(listSqlStatements(`${pgSql}; SELECT 2;`, 'POSTGRESQL')).toHaveLength(2);
    });

    it('SQL Server #temp 临时表不被当作注释截断', () => {
      const ssSql = 'SELECT id FROM #temp_orders; SELECT 2;';
      const words = topLevelWords(ssSql, 'SQL_SERVER').map((w) => w.word);
      expect(words).toContain('FROM');
      expect(listSqlStatements(ssSql, 'SQL_SERVER')).toHaveLength(2);
    });

    it("标准 SQL 路径字符串末尾反斜杠不吞掉分号，PG E'...' 仍支持反斜杠转义", () => {
      const pathSql = "SELECT 'C:\\temp\\'; SELECT 2;";
      expect(listSqlStatements(pathSql, 'POSTGRESQL')).toHaveLength(2);
      expect(listSqlStatements(pathSql, 'ORACLE')).toHaveLength(2);
      expect(listSqlStatements(pathSql, 'SQL_SERVER')).toHaveLength(2);

      const pgEscSql = "SELECT E'it\\'s;ok'; SELECT 2;";
      expect(listSqlStatements(pgEscSql, 'POSTGRESQL')).toHaveLength(2);
    });

    it('MySQL 仍保留 # 行注释', () => {
      const mysqlSql = 'SELECT 1 # comment ; ignored\n; SELECT 2;';
      expect(listSqlStatements(mysqlSql, 'MY_SQL')).toHaveLength(2);
    });
  });

  describe('[P1-7] H2 表设计器修改列注释生成 COMMENT ON COLUMN', () => {
    it('仅修改 H2 列注释时生成 COMMENT ON COLUMN SQL', () => {
      const before = makeCol({ dataType: 'VARCHAR', length: '64', nullable: true, comment: '旧注释' });
      const after = makeCol({ dataType: 'VARCHAR', length: '64', nullable: true, comment: "新'注释" });
      const res = generateTableDesignSql({ mode: 'alter', dbType: 'H2', schema: 'PUBLIC', model: makeModel('USERS', [after]), original: makeModel('USERS', [before]) });
      expect(res.errors).toEqual([]);
      expect(res.statements).toEqual([`COMMENT ON COLUMN "PUBLIC"."USERS"."name" IS '新''注释';`]);
    });
  });

  describe('[P1-9] SQL Server sp_rename 标识符与单引号转义', () => {
    it('正确用方括号包裹并转义右方括号与单引号', () => {
      const before = makeCol({
        originalName: "old]col'1",
        name: "old]col'1",
        dataType: 'NVARCHAR',
        length: '64',
        nullable: true,
      });
      const after = makeCol({
        originalName: "old]col'1",
        name: "new'col",
        dataType: 'NVARCHAR',
        length: '64',
        nullable: true,
      });
      const res = generateTableDesignSql({ mode: 'alter', dbType: 'SQL_SERVER', schema: 'sales', model: makeModel('order]s', [after]), original: makeModel('order]s', [before]) });
      expect(res.errors).toEqual([]);
      expect(res.statements).toEqual([
        "EXEC sp_rename N'[sales].[order]]s].[old]]col''1]', N'new''col', 'COLUMN';",
      ]);
    });
  });
});
