/**
 * 客户端顶栏许可证提示文案。
 *
 * 菜单栏空间有限：已授权时客户名称最多显示 5 个字，完整名称留给按钮悬停提示。
 * 授权弹窗仍使用接口返回的完整客户名，不受这里截断影响。
 *
 * @author yanch
 */

/** 顶栏许可证按钮后，客户名称最多显示的字数 */
export const LICENSE_TOOLBAR_CUSTOMER_NAME_MAX = 5;

/**
 * 按 Unicode 字符截取客户名称，避免把代理对拆开。
 * 超出上限时只保留前 maxChars 个字，不加省略号，保证顶栏宽度稳定。
 */
export function clipLicenseCustomerName(
  name: unknown,
  maxChars = LICENSE_TOOLBAR_CUSTOMER_NAME_MAX,
): string {
  const chars = Array.from(String(name ?? '').trim());
  if (chars.length <= maxChars) {
    return chars.join('');
  }
  return chars.slice(0, maxChars).join('');
}

/** 顶栏展示用：已授权，客户名最多 5 个字 */
export function formatLicensedToolbarHint(customer: unknown): string {
  const clipped = clipLicenseCustomerName(customer);
  return clipped ? `已授权：${clipped}` : '已授权';
}

/** 悬停提示用：保留完整客户名称 */
export function formatLicensedToolbarTitle(customer: unknown): string {
  const full = String(customer ?? '').trim();
  return full ? `已授权：${full}` : '已授权';
}
