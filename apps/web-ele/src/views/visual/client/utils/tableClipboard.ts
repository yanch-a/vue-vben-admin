/**
 * 对象树里的表复制粘贴。
 * 这里只记住源表，真正的建表和插数在粘贴时由数据库服务器完成。
 *
 * @author yanch
 */

export interface CopiedTable {
  dbConfigId: string | number
  instanceName: string
  schemaName?: string
  /** 裸表名。限定名里的 schema 由 schemaName 另传，避免后端拼成 schema.schema.table。 */
  tableName: string
  label: string
}

export interface PasteTarget {
  instanceName: string
  schemaName?: string
}

let copied: CopiedTable | null = null

export function rememberCopiedTable(table: CopiedTable) {
  copied = {
    dbConfigId: table.dbConfigId,
    instanceName: table.instanceName,
    schemaName: table.schemaName || '',
    tableName: table.tableName,
    label: table.label || table.tableName,
  }
}

export function readCopiedTable(): CopiedTable | null {
  return copied ? { ...copied } : null
}

/** 测试或连接关闭时清掉，避免粘贴到下一条连接。 */
export function clearCopiedTable() {
  copied = null
}

/**
 * 对象树节点上的表名可能是 schema.table。已经另有 schema 时只留最后一段。
 */
export function bareTableName(schemaName: string | undefined, tableName: string | undefined) {
  const raw = String(tableName || '').trim()
  const schema = String(schemaName || '').trim()
  if (!raw) return ''
  if (schema && raw.toLowerCase().startsWith(`${schema.toLowerCase()}.`)) {
    return raw.slice(schema.length + 1)
  }
  return raw
}

/**
 * 粘贴目标。右键 Tables 用该文件夹所在的库；快捷键用当前选中节点，没有选中时用编辑器当前库。
 */
export function resolvePasteTarget(input: {
  node?: {
    nodeType?: string
    objectKind?: string
    instanceName?: string
    schemaName?: string
    name?: string
  } | null
  activeInstance?: string
  activeSchema?: string
}): PasteTarget | null {
  const node = input.node
  const instanceName = String(node?.instanceName || '').trim()
  if (instanceName) {
    const schemaName = node?.nodeType === 'schema'
      ? (node.schemaName || node.name || '')
      : (node?.schemaName || '')
    return { instanceName, schemaName }
  }
  const activeInstance = String(input.activeInstance || '').trim()
  if (!activeInstance) return null
  return {
    instanceName: activeInstance,
    schemaName: input.activeSchema || '',
  }
}
