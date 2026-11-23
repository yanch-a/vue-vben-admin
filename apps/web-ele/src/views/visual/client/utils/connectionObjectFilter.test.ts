import { describe, expect, it } from 'vitest';

import {
  connectionObjectFilterText,
  forgetClosedConnectionObjectFilters,
  rememberConnectionObjectFilter,
} from './connectionObjectFilter';

/**
 * 对象树搜索词只属于当前连接会话。
 *
 * @author yanch
 */
describe('连接对象树搜索词', () => {
  it('两条连接各自保留搜索词，读不到对方的值', () => {
    const filters: Record<string, string> = {};
    rememberConnectionObjectFilter(filters, 'sess-a', 'orders');
    rememberConnectionObjectFilter(filters, 'sess-b', 'users');
    expect(connectionObjectFilterText(filters, 'sess-a')).toBe('orders');
    expect(connectionObjectFilterText(filters, 'sess-b')).toBe('users');
    expect(connectionObjectFilterText(filters, 'sess-new')).toBe('');
    expect(connectionObjectFilterText(filters, null)).toBe('');
  });

  it('清空当前连接的搜索词不影响其它连接', () => {
    const filters: Record<string, string> = {};
    rememberConnectionObjectFilter(filters, 'sess-a', 'orders');
    rememberConnectionObjectFilter(filters, 'sess-b', 'users');
    rememberConnectionObjectFilter(filters, 'sess-a', '');
    expect(connectionObjectFilterText(filters, 'sess-a')).toBe('');
    expect(connectionObjectFilterText(filters, 'sess-b')).toBe('users');
  });

  it('关闭连接后不再保留它的搜索词', () => {
    const filters: Record<string, string> = { 'sess-a': 'orders', 'sess-b': 'users' };
    forgetClosedConnectionObjectFilters(filters, ['sess-b']);
    expect(connectionObjectFilterText(filters, 'sess-a')).toBe('');
    expect(connectionObjectFilterText(filters, 'sess-b')).toBe('users');
  });
});
