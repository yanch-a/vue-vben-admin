/**
 * 桌面顶栏主题。
 * 颜色只接受渲染进程读到的 rgb/hsl，避免把任意 CSS 写进壳层。
 *
 * @author yanch
 */

/** 应用默认深色顶栏，对应设计令牌 --header: 222.34deg 10.43% 12.27%。 */
export const DEFAULT_SHELL_THEME = Object.freeze({
  mode: 'dark',
  background: 'rgb(28, 30, 35)',
  foreground: 'rgb(242, 242, 242)',
  muted: 'rgb(161, 161, 170)',
  accent: 'rgb(46, 48, 53)',
  border: 'rgb(54, 55, 60)',
  primary: 'rgb(0, 112, 230)',
  popover: 'rgb(36, 36, 36)',
  popoverForeground: 'rgb(248, 250, 252)',
});

const COLOR_KEYS = [
  'background',
  'foreground',
  'muted',
  'accent',
  'border',
  'primary',
  'popover',
  'popoverForeground',
];

/**
 * 校验单个颜色。只保留浏览器计算出的 rgb/rgba/hsl，丢掉表达式和其它函数。
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeCssColor(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text || text.length > 80) {
    return '';
  }

  const rgb = text.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i,
  );
  if (rgb) {
    const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (channels.some((channel) => channel > 255)) {
      return '';
    }
    if (rgb[4] !== undefined && Number(rgb[4]) > 1) {
      return '';
    }
    return text;
  }

  const hsl = text.match(/^hsl\(\s*([\d.]+)(?:deg)?\s+([\d.]+)%\s+([\d.]+)%\s*\)$/i);
  if (!hsl) {
    return '';
  }
  if (Number(hsl[2]) > 100 || Number(hsl[3]) > 100) {
    return '';
  }
  return `hsl(${hsl[1]} ${hsl[2]}% ${hsl[3]}%)`;
}

/**
 * 整理渲染进程上报的主题。背景色不合法时整份丢弃。
 * @param {unknown} value
 * @returns {typeof DEFAULT_SHELL_THEME | null}
 */
export function sanitizeShellTheme(value) {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const background = sanitizeCssColor(value.background);
  if (!background) {
    return null;
  }
  const theme = {
    mode: value.mode === 'light' ? 'light' : 'dark',
    background,
  };
  for (const key of COLOR_KEYS) {
    if (key === 'background') {
      continue;
    }
    theme[key] = sanitizeCssColor(value[key]) || DEFAULT_SHELL_THEME[key];
  }
  return theme;
}

/**
 * 把 rgb/rgba 转成 Electron 窗口底色需要的 #rrggbb。
 * @param {string} color
 * @returns {string}
 */
export function cssColorToHex(color) {
  const rgb = String(color ?? '').match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (!rgb) {
    return '';
  }
  return `#${[rgb[1], rgb[2], rgb[3]]
    .map((channel) => Number(channel).toString(16).padStart(2, '0'))
    .join('')}`;
}
