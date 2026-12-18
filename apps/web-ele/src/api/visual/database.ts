import { adminUrl } from '#/config';
import request from '#/utils/request';

import { withDatabaseMetadataCache } from './databaseMetadataCache';

export { clearDatabaseMetadataCache } from './databaseMetadataCache';

const databaseUrl = adminUrl + '/dataBaseOperate/'

/**
 * 测试连接
 */
export function testConnection(dbConfigId: any) {
  return request({
    url: databaseUrl + 'testConnection/' + dbConfigId,
    method: 'get',
    // 0：不限制客户端等待。连库、查元数据、执行和导出都可能超过默认 10 秒。
    timeout: 0,
  })
}

/** 探测当前用户拥有的一条已保存连接，并回写在线状态。 */
export function probeOwnedDbConfig(dbConfigId: number | string) {
  return request({
    url: adminUrl + '/dbConfig/probeOwned/' + dbConfigId,
    method: 'post',
    timeout: 0,
  })
}

/**
 * 测试未保存的连接：直接用表单内容建连
 * 编辑已有连接时可只传 id 而不传密码，后端会补齐已保存的密码
 */
export function testConnectionDraft(data: {
  id?: number | string
  dbType: string
  dbHost?: string
  dbPort?: number | string
  schemaName?: string
  jdbcUrl?: string
  jdbcParams?: string
  username?: string
  password?: string
  sshEnabled?: number
  sshHost?: string
  sshPort?: number | string
  sshUsername?: string
  sshPassword?: string
  sshAuthMode?: 'key' | 'password'
  sshPrivateKey?: string
  sshPassphrase?: string
  aiEnabled?: number
  aiAllowSampleData?: number
}) {
  return request({
    url: databaseUrl + 'testConnectionDraft',
    method: 'post',
    data,
    timeout: 0,
  })
}

/** 预览连接实际使用的 JDBC URL */
export function previewJdbcUrl(data: {
  dbType: string
  dbHost?: string
  dbPort?: number | string
  schemaName?: string
  jdbcUrl?: string
}) {
  return request({
    url: databaseUrl + 'previewJdbcUrl',
    method: 'post',
    data,
  })
}

/** 服务端支持的数据库产品档案（连接形态 / 默认端口 / 驱动可用性） */
export function getDbTypeProfiles() {
  return request({
    url: databaseUrl + 'dbTypeProfiles',
    method: 'get',
  })
}

/**
 * 获取数据库实例
 */
export function getInstances(dbConfigId: any) {
  return withDatabaseMetadataCache({ dbConfigId, resource: 'instances' }, () => request({
    url: databaseUrl + 'getInstances/' + dbConfigId,
    method: 'get',
    timeout: 0,
  }))
}

/**
 * 获取数据库实例表
 */
export function getTables(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'tables' }, () => request({
    url:
      databaseUrl +
      'getTables/' +
      encodeURIComponent(dbConfigId) +
      '/' +
      encodeURIComponent(instanceName),
    method: 'get',
    timeout: 0,
  }), true)
}

/**
 * 获取按 schema/owner 分组的表树。
 * PostgreSQL 族返回 schema，Oracle 族返回 owner，避免前端再从表名猜测命名空间。
 */
export function getTableTree(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'tableTree' }, () => request({
    url:
      databaseUrl +
      'getTableTree/' +
      encodeURIComponent(dbConfigId) +
      '/' +
      encodeURIComponent(instanceName),
    method: 'get',
    timeout: 0,
  }), true)
}

/**
 * 获取表字段
 */
export function getTableColumns(dbConfigId: any, instanceName: any, tableName: any) {
  // schema 限定名与对象树一致；未限定的表属于实例级缓存。@author yanch
  const schemaName = String(tableName).includes('.') ? String(tableName).split('.')[0] : undefined;
  return withDatabaseMetadataCache({ dbConfigId, instanceName, schemaName, tableName, resource: 'columns' }, () => request({
    url:
      databaseUrl +
      'getTableColumns/' +
      encodeURIComponent(dbConfigId) +
      '/' +
      encodeURIComponent(instanceName) +
      '/' +
      encodeURIComponent(tableName),
    method: 'get',
    timeout: 0,
  }))
}

/**
 * 获取表和字段
 */
export function getTablesWithColumns(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'tablesWithColumns' }, () => request({
    url: databaseUrl + 'getTablesWithColumns/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

/**
 * 同一连接内复制表。结构用原生命令或建表语句，数据用 INSERT INTO ... SELECT，行留在数据库服务器上。
 */
export function copyTable(data: {
  dbConfigId: number | string
  sourceInstance: string
  sourceSchema?: string
  sourceTable: string
  targetInstance: string
  targetSchema?: string
}) {
  return request({
    url: databaseUrl + 'copyTable',
    method: 'post',
    data,
    timeout: 0,
  })
}

/** 获取表 DDL */
export function getTableDDL(dbConfigId: any, instanceName: any, tableName: any) {
  return request({
    url:
      databaseUrl +
      'getTableDDL/' +
      dbConfigId +
      '/' +
      instanceName +
      '/' +
      tableName,
    method: 'get',
    timeout: 0,
  })
}

/**
 * 表详情：字段 / 索引 / DDL / 方言扩展属性。
 * 右键「查看表信息」每次直接请求数据库，不读取对象树或 SQL 补全的元数据缓存。
 * @author yanch
 */
export function getTableInfo(
  dbConfigId: number | string,
  instanceName: string,
  tableName: string,
) {
  return request({
    url:
      databaseUrl +
      'getTableInfo/' +
      encodeURIComponent(String(dbConfigId)) +
      '/' +
      encodeURIComponent(instanceName) +
      '/' +
      encodeURIComponent(tableName),
    method: 'get',
    timeout: 0,
  })
}

/**
 * 执行只读自由 SQL（可长时间运行；传 requestId 便于取消）。
 * 「打开表」和查询结果刷新每次执行数据库查询，结果集不进入元数据缓存。
 * @author yanch
 */
export function executeSql(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  maxRows?: number
  /** 与 cancelSql 配对 */
  requestId?: string
  /** 来源：manual / ai，写入 SQL 历史 */
  source?: string
}, opts?: { signal?: AbortSignal }) {
  return request({
    url: databaseUrl + 'executeSql',
    method: 'post',
    data,
    signal: opts?.signal,
    // 长查询：不走默认 10s；取消靠后端 Statement.cancel
    timeout: 0,
  })
}

/**
 * 选中多条 SQL 时一次提交，后台按语句分步执行并返回每一条的结果。
 * 某一条失败后停止，已成功的结果仍在 items 里。
 */
export function executeSqlBatch(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  maxRows?: number
  requestId?: string
  source?: string
}, opts?: { signal?: AbortSignal }) {
  return request({
    url: databaseUrl + 'executeSqlBatch',
    method: 'post',
    data,
    signal: opts?.signal,
    timeout: 0,
  })
}

/**
 * 可视化执行计划：普通 EXPLAIN 只出计划不执行；analyze=true 会真实执行（仅只读 SELECT），
 * 生产连接需先确认并带 confirmProd=true。requestId 与 cancelSql 配对可中途停止。
 */
export function explainPlan(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  analyze?: boolean
  confirmProd?: boolean
  requestId?: string
  source?: string
}, opts?: { signal?: AbortSignal }) {
  return request({
    url: databaseUrl + 'explainPlan',
    method: 'post',
    data,
    signal: opts?.signal,
    // 超时由服务端按普通 / ANALYZE / 生产分别控制
    timeout: 0,
  })
}

/** 取消正在执行的自由 SQL（服务端 kill/cancel） */
export function cancelSql(data: { requestId: string }) {
  return request({
    url: databaseUrl + 'cancelSql',
    method: 'post',
    data,
    timeout: 15_000,
  })
}

/**
 * 执行单条 DML（INSERT / UPDATE / DELETE）
 * 供查询结果行：修改 / 删除
 */
export function executeDml(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  source?: string
  requireSingleRow?: boolean
  sourceConnectionFingerprint?: string
}) {
  return request({
    url: databaseUrl + 'executeDml',
    method: 'post',
    data,
    timeout: 0,
  })
}

/** 执行单条受控 DDL（建删库/Schema/用户、删表、GRANT 等） */
export function executeDdl(data: {
  dbConfigId: number | string
  instanceName?: string
  /** DROP INDEX 等不携带表名的语法，用于后端核对索引归属与表级权限 */
  permissionTableName?: string
  sql: string
}) {
  return request({
    url: databaseUrl + 'executeDdl',
    method: 'post',
    data,
    timeout: 0,
  })
}

/**
 * 自由 SQL 导出 Excel：后台重新执行 SQL 后返回 xlsx（blob）
 * @author yanch
 */
export function exportSqlExcel(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  maxRows?: number
}) {
  return request({
    url: databaseUrl + 'exportExcel',
    method: 'post',
    responseType: 'blob',
    data,
    timeout: 0,
  })
}

/** 导出实例下全部表结构为 Excel（表名 + 列名/注释/类型/最大长度） */
export function exportTableSchemaExcel(data: {
  dbConfigId: number | string
  instanceName: string
}) {
  return request({
    url: databaseUrl + 'exportTableSchemaExcel',
    method: 'post',
    responseType: 'blob',
    data,
    timeout: 0,
  })
}

/**
 * 自由 SQL 导出 INSERT：后台重查后按库方言生成 .sql（blob）
 * @author yanch
 */
export function exportSqlInsert(data: {
  dbConfigId: number | string
  instanceName?: string
  sql: string
  tableName: string
  schemaName?: string
  maxRows?: number
}) {
  return request({
    url: databaseUrl + 'exportSqlInsert',
    method: 'post',
    responseType: 'blob',
    data,
    timeout: 0,
  })
}

/**
 * 表结构/数据 SQL 转储导出（blob .sql）
 * @author yanch
 */
export function exportSqlDump(data: {
  /** 用户指定引擎，纯净 SQL 仅使用 Java。 @author yanch */
  engine?: 'jdbc' | 'native'
  includeDatabaseObjects?: boolean;
  targetCollation?: string;
  pureSql?: boolean
  dbConfigId: number | string
  instanceName: string
  tableNames: string[]
  viewNames?: string[]
  procedureNames?: string[]
  functionNames?: string[]
  eventNames?: string[]
  triggerNames?: string[] | null
  mode?: 'structure' | 'data' | 'both'
  includeUseDatabase?: boolean
  includeCreateDatabase?: boolean
  foreignKeyChecks0?: boolean
  createBulkInsert?: boolean
  oneRowPerLine?: boolean
  includeDrop?: boolean
  includeVersionInfo?: boolean
  convertBlobToHex?: boolean
  maxRows?: number
}) {
  return request({
    url: databaseUrl + 'exportSqlDump',
    method: 'post',
    responseType: 'blob',
    responseReturn: 'raw',
    data,
    timeout: 0,
  })
}

/** 在同一数据库事务中执行一组 DML（联表结果单行编辑） */
export function executeDmlBatch(data: {
  dbConfigId: number | string
  instanceName?: string
  sqls: string[]
  parameters?: { value: unknown; jdbcType?: number; typeName?: string }[][]
  requireSingleRow?: boolean
  source?: string
  sourceConnectionFingerprint?: string
}) {
  return request({
    url: databaseUrl + 'executeDmlBatch',
    method: 'post',
    data,
    timeout: 0,
  })
}

export function getViews(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'views' }, () => request({
    url: databaseUrl + 'getViews/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

export function getProcedures(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'procedures' }, () => request({
    url: databaseUrl + 'getProcedures/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

export function getFunctions(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'functions' }, () => request({
    url: databaseUrl + 'getFunctions/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

export function getTriggers(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'triggers' }, () => request({
    url: databaseUrl + 'getTriggers/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

export function getEvents(dbConfigId: any, instanceName: any) {
  return withDatabaseMetadataCache({ dbConfigId, instanceName, resource: 'events' }, () => request({
    url: databaseUrl + 'getEvents/' + dbConfigId + '/' + instanceName,
    method: 'get',
    timeout: 0,
  }), true)
}

/**
 * 生成视图/过程/函数/触发器/事件的编辑脚本（后端按方言实现）
 * action: execute | create | alter | drop
 * objectKind: table | view | procedure | function | trigger | event（也可传复数）
 */
export function getObjectScript(data: {
  dbConfigId: number | string
  instanceName: string
  objectKind: string
  action: 'execute' | 'create' | 'alter' | 'drop' | string
  objectName?: string
}) {
  return request({
    url: databaseUrl + 'objectScript',
    method: 'post',
    data,
    timeout: 0,
  })
}
