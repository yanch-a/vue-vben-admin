import { describe, expect, it } from 'vitest'

import {
  bareTableName,
  clearCopiedTable,
  readCopiedTable,
  rememberCopiedTable,
  resolvePasteTarget,
} from './tableClipboard'

describe('表复制粘贴', () => {
  it('记住源表，并在另有 schema 时去掉限定名前缀', () => {
    clearCopiedTable()
    rememberCopiedTable({
      dbConfigId: 1,
      instanceName: 'app',
      schemaName: 'sales',
      tableName: bareTableName('sales', 'sales.orders'),
      label: 'orders',
    })
    expect(readCopiedTable()).toMatchObject({
      instanceName: 'app',
      schemaName: 'sales',
      tableName: 'orders',
    })
  })

  it('右键 Tables 粘贴到该文件夹所在的库', () => {
    expect(resolvePasteTarget({
      node: { nodeType: 'folder', objectKind: 'tables', instanceName: 'demo', schemaName: 'dbo' },
      activeInstance: 'other',
    })).toEqual({ instanceName: 'demo', schemaName: 'dbo' })
  })

  it('没有选中节点时粘贴到编辑器当前库', () => {
    expect(resolvePasteTarget({
      activeInstance: 'app',
      activeSchema: 'public',
    })).toEqual({ instanceName: 'app', schemaName: 'public' })
  })
})
