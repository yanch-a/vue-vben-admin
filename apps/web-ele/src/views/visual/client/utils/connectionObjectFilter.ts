/**
 * 左侧对象树的搜索词按连接会话隔离。
 * 刷新只使用当前这条连接自己的关键字；新开或切换连接不会带上别的连接正在搜的内容。
 *
 * @author yanch
 */

/** 读取某条连接会话的对象树搜索词。没有会话或尚未输入时为空。 */
export function connectionObjectFilterText(
  filters: Readonly<Record<string, string>>,
  sessionId: number | string | null | undefined,
): string {
  if (sessionId == null || String(sessionId) === '') return '';
  return filters[String(sessionId)] ?? '';
}

/** 记下当前连接的搜索词。清空时删掉记录，避免空字符串残留到下次打开。 */
export function rememberConnectionObjectFilter(
  filters: Record<string, string>,
  sessionId: number | string | null | undefined,
  value: string,
): void {
  if (sessionId == null || String(sessionId) === '') return;
  const key = String(sessionId);
  const text = String(value ?? '');
  if (!text) {
    delete filters[key];
    return;
  }
  filters[key] = text;
}

/** 连接关闭后丢掉它的搜索词，避免会话 ID 复用时带出旧关键字。 */
export function forgetClosedConnectionObjectFilters(
  filters: Record<string, string>,
  openSessionIds: Array<number | string>,
): void {
  const alive = new Set(openSessionIds.map((id) => String(id)));
  for (const key of Object.keys(filters)) {
    if (!alive.has(key)) delete filters[key];
  }
}
