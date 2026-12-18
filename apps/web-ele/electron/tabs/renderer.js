/**
 * 桌面顶栏。
 * 主菜单、最多 3 个服务和窗口按钮画在同一行；多出来的服务放进下拉。
 *
 * @author yanch
 */
const bridge = window.lemonServerTabs;
const menusElement = document.querySelector('#menus');
const serversElement = document.querySelector('#servers');
const moreButton = document.querySelector('#server-more');
const addButton = document.querySelector('#add-server');
const titleBar = document.querySelector('#titlebar');
const minimizeButton = document.querySelector('#win-min');
const maximizeButton = document.querySelector('#win-max');
const closeButton = document.querySelector('#win-close');
const popup = document.querySelector('#popup');
const popupBackdrop = document.querySelector('#popup-backdrop');
const popupPanel = document.querySelector('#popup-panel');

/** 顶栏直接露出的服务数量，其余进入下拉。 */
const VISIBLE_SERVER_LIMIT = 3;

const messages = {
  'en-US': {
    add: 'Connect server',
    close: 'Close',
    closeServer: 'Close current server',
    closeWindow: 'Close window',
    connect: 'Connect server…',
    devtools: 'Toggle developer tools',
    exportSession: 'Export temporary queries',
    file: 'File',
    forceReload: 'Force reload',
    fullscreen: 'Toggle full screen',
    importSession: 'Import temporary queries',
    maximize: 'Maximize',
    menus: 'Main menu',
    minimize: 'Minimize',
    more: 'More servers',
    next: 'Next server',
    previous: 'Previous server',
    quit: 'Quit',
    reload: 'Reload',
    restore: 'Restore',
    server: 'Server',
    servers: 'Servers',
    view: 'View',
    window: 'Window',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomReset: 'Actual size',
  },
  'zh-CN': {
    add: '连接服务端',
    close: '关闭',
    closeServer: '关闭当前服务端',
    closeWindow: '关闭窗口',
    connect: '连接服务端…',
    devtools: '开发者工具',
    exportSession: '导出临时查询记录',
    file: '文件',
    forceReload: '强制重新加载',
    fullscreen: '切换全屏',
    importSession: '导入临时查询记录',
    maximize: '最大化',
    menus: '主菜单',
    minimize: '最小化',
    more: '更多服务',
    next: '下一个服务端',
    previous: '上一个服务端',
    quit: '退出',
    reload: '重新加载',
    restore: '还原',
    server: '服务端',
    servers: '服务端',
    view: '视图',
    window: '窗口',
    zoomIn: '放大',
    zoomOut: '缩小',
    zoomReset: '实际大小',
  },
};

let currentText = messages['zh-CN'];
let currentPlatform = 'win32';
let overflowServers = [];
let openPopupKind = '';

/**
 * 选出顶栏上直接显示的服务。
 * 不超过 3 个；当前服务若落在窗口外，窗口会跟着它滑动，保证正在看的那个始终可见。
 */
function pickVisibleServers(tabs, activeId) {
  const list = Array.isArray(tabs) ? tabs : [];
  if (list.length <= VISIBLE_SERVER_LIMIT) {
    return { overflow: [], visible: list };
  }
  let activeIndex = list.findIndex((tab) => tab.id === activeId);
  if (activeIndex < 0) {
    activeIndex = 0;
  }
  let start = activeIndex - (VISIBLE_SERVER_LIMIT - 1);
  if (start < 0) {
    start = 0;
  }
  if (start + VISIBLE_SERVER_LIMIT > list.length) {
    start = list.length - VISIBLE_SERVER_LIMIT;
  }
  const visible = list.slice(start, start + VISIBLE_SERVER_LIMIT);
  const visibleIds = new Set(visible.map((tab) => tab.id));
  return {
    overflow: list.filter((tab) => !visibleIds.has(tab.id)),
    visible,
  };
}

/** macOS 用 ⌘，其它系统用 Ctrl。 */
function shortcut(combo) {
  const modifier = currentPlatform === 'darwin' ? '⌘' : 'Ctrl';
  return String(combo).replace('Ctrl', modifier);
}

/** 当前语言下的四个主菜单。动作 id 与主进程白名单一致。 */
function menuDefinitions() {
  const text = currentText;
  return [
    {
      id: 'file',
      label: text.file,
      items: [
        { action: 'export-session', label: text.exportSession },
        { action: 'import-session', label: text.importSession },
        { type: 'separator' },
        { action: 'quit', label: text.quit },
      ],
    },
    {
      id: 'server',
      label: text.server,
      items: [
        { action: 'connect-server', label: text.connect, shortcut: 'Ctrl+,' },
        { type: 'separator' },
        { action: 'next-server', label: text.next, shortcut: 'Ctrl+Tab' },
        { action: 'previous-server', label: text.previous, shortcut: 'Ctrl+Shift+Tab' },
        { action: 'close-server', label: text.closeServer, shortcut: 'Ctrl+F4' },
      ],
    },
    {
      id: 'view',
      label: text.view,
      items: [
        { action: 'reload', label: text.reload, shortcut: 'Ctrl+R' },
        { action: 'force-reload', label: text.forceReload, shortcut: 'Ctrl+Shift+R' },
        { type: 'separator' },
        { action: 'zoom-in', label: text.zoomIn, shortcut: 'Ctrl++' },
        { action: 'zoom-out', label: text.zoomOut, shortcut: 'Ctrl+-' },
        { action: 'zoom-reset', label: text.zoomReset, shortcut: 'Ctrl+0' },
        { type: 'separator' },
        { action: 'devtools', label: text.devtools, shortcut: 'F12' },
        { action: 'fullscreen', label: text.fullscreen, shortcut: 'F11' },
      ],
    },
    {
      id: 'window',
      label: text.window,
      items: [
        { action: 'minimize', label: text.minimize },
        { action: 'toggle-maximize', label: text.maximize },
        { type: 'separator' },
        { action: 'close-window', label: text.closeWindow, shortcut: 'Ctrl+Shift+W' },
      ],
    },
  ];
}

/** 把应用上报的主题写到顶栏变量上。非法颜色直接忽略。 */
function applyTheme(theme) {
  const root = document.documentElement;
  if (!theme || typeof theme !== 'object') {
    root.dataset.mode = theme === 'light' ? 'light' : 'dark';
    return;
  }
  root.dataset.mode = theme.mode === 'light' ? 'light' : 'dark';
  const variables = {
    accent: '--bar-accent',
    background: '--bar-bg',
    border: '--bar-border',
    foreground: '--bar-fg',
    muted: '--bar-muted',
    popover: '--popup-bg',
    popoverForeground: '--popup-fg',
    primary: '--bar-primary',
  };
  for (const [key, name] of Object.entries(variables)) {
    if (typeof theme[key] === 'string' && theme[key]) {
      root.style.setProperty(name, theme[key]);
    }
  }
}

/** 最大化后窗口按钮换成还原图标。 */
function applyWindowState(state) {
  const expanded = state?.maximized === true || state?.fullscreen === true;
  document.documentElement.classList.toggle('is-maximized', expanded);
  maximizeButton.title = expanded ? currentText.restore : currentText.maximize;
  maximizeButton.setAttribute('aria-label', maximizeButton.title);
}

function applyLocale(locale, platform) {
  currentText = messages[locale] ?? messages['zh-CN'];
  currentPlatform = platform === 'darwin' ? 'darwin' : platform || 'win32';
  document.documentElement.lang = locale === 'en-US' ? 'en' : 'zh-CN';
  menusElement.setAttribute('aria-label', currentText.menus);
  serversElement.setAttribute('aria-label', currentText.servers);
  addButton.title = currentText.add;
  addButton.setAttribute('aria-label', currentText.add);
  moreButton.title = currentText.more;
  moreButton.setAttribute('aria-label', currentText.more);
  minimizeButton.title = currentText.minimize;
  minimizeButton.setAttribute('aria-label', currentText.minimize);
  closeButton.title = currentText.closeWindow;
  closeButton.setAttribute('aria-label', currentText.closeWindow);
  applyWindowState({
    maximized: document.documentElement.classList.contains('is-maximized'),
  });
}

/** 让下拉面板对齐按钮，并尽量留在窗口里面。 */
function placePanel(anchor) {
  const left = anchor?.offsetLeft ?? 8;
  const width = popupPanel.offsetWidth || 232;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  popupPanel.style.left = `${Math.min(Math.max(8, left), maxLeft)}px`;
}

function closePopup() {
  openPopupKind = '';
  popup.hidden = true;
  popupPanel.replaceChildren();
  for (const button of menusElement.querySelectorAll('.menu-btn')) {
    button.setAttribute('aria-expanded', 'false');
  }
  moreButton.setAttribute('aria-expanded', 'false');
  void bridge?.setOverlayOpen?.(false);
}

/** 画出菜单项或溢出的服务列表。 */
function openPopup(kind, anchor, nodes) {
  openPopupKind = kind;
  popupPanel.replaceChildren(...nodes);
  popup.hidden = false;
  placePanel(anchor);
  void bridge?.setOverlayOpen?.(true);
}

function menuItem(item) {
  if (item.type === 'separator') {
    const separator = document.createElement('div');
    separator.className = 'menu__separator';
    separator.setAttribute('role', 'separator');
    return separator;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu__item';
  button.setAttribute('role', 'menuitem');
  const label = document.createElement('span');
  label.className = 'menu__label';
  label.textContent = item.label;
  button.append(label);
  if (item.shortcut) {
    const key = document.createElement('span');
    key.className = 'menu__key';
    key.textContent = shortcut(item.shortcut);
    button.append(key);
  }
  button.addEventListener('click', () => {
    closePopup();
    void bridge?.perform?.(item.action);
  });
  return button;
}

function toggleMenu(menu, anchor) {
  if (openPopupKind === menu.id) {
    closePopup();
    return;
  }
  anchor.setAttribute('aria-expanded', 'true');
  for (const button of menusElement.querySelectorAll('.menu-btn')) {
    if (button !== anchor) {
      button.setAttribute('aria-expanded', 'false');
    }
  }
  moreButton.setAttribute('aria-expanded', 'false');
  openPopup(menu.id, anchor, menu.items.map((item) => menuItem(item)));
}

function renderMenus() {
  const openId = openPopupKind;
  menusElement.replaceChildren();
  for (const menu of menuDefinitions()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu-btn';
    button.dataset.menu = menu.id;
    button.textContent = menu.label;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', String(openId === menu.id));
    button.addEventListener('click', () => toggleMenu(menu, button));
    // 已经打开某个菜单时，移到相邻菜单上就直接切换，和 IDEA 的菜单栏一样。
    button.addEventListener('mouseenter', () => {
      if (openPopupKind && openPopupKind !== 'servers' && openPopupKind !== menu.id) {
        toggleMenu(menu, button);
      }
    });
    menusElement.append(button);
  }
}

function serverButton(tab, selected) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'server';
  button.role = 'tab';
  button.title = `${tab.name}\n${tab.url}`;
  button.setAttribute('aria-selected', String(selected));
  button.addEventListener('click', () => {
    void bridge?.activate?.(tab.id);
  });
  button.addEventListener('auxclick', (event) => {
    if (event.button === 1) {
      void bridge?.close?.(tab.id);
    }
  });

  const name = document.createElement('span');
  name.className = 'server__name';
  name.textContent = tab.name || tab.url;

  const close = document.createElement('span');
  close.className = 'server__close';
  close.title = currentText.close;
  close.setAttribute('aria-label', currentText.close);
  close.textContent = '×';
  close.addEventListener('click', (event) => {
    event.stopPropagation();
    void bridge?.close?.(tab.id);
  });

  button.append(name, close);
  return button;
}

function overflowItem(tab) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu__server';
  button.setAttribute('role', 'menuitem');
  button.title = tab.url || '';
  const name = document.createElement('span');
  name.className = 'menu__server-name';
  name.textContent = tab.name || tab.url;
  const url = document.createElement('span');
  url.className = 'menu__server-url';
  url.textContent = tab.url || '';
  button.append(name, url);
  button.addEventListener('click', () => {
    closePopup();
    void bridge?.activate?.(tab.id);
  });
  return button;
}

function toggleOverflow() {
  if (openPopupKind === 'servers') {
    closePopup();
    return;
  }
  for (const button of menusElement.querySelectorAll('.menu-btn')) {
    button.setAttribute('aria-expanded', 'false');
  }
  moreButton.setAttribute('aria-expanded', 'true');
  const count = overflowServers.length;
  moreButton.textContent = count > 0 ? `+${count}` : '';
  openPopup('servers', moreButton, overflowServers.map((tab) => overflowItem(tab)));
}

function renderServers(payload) {
  const picked = pickVisibleServers(payload?.tabs, payload?.activeId);
  overflowServers = picked.overflow;
  serversElement.replaceChildren();
  for (const tab of picked.visible) {
    serversElement.append(serverButton(tab, tab.id === payload?.activeId));
  }
  const count = overflowServers.length;
  moreButton.hidden = count === 0;
  moreButton.textContent = count > 0 ? `+${count}` : '';
}

function renderChrome(payload) {
  applyTheme(payload?.theme);
  applyLocale(payload?.locale, payload?.platform);
  closePopup();
  renderMenus();
  renderServers(payload);
}

function perform(action) {
  closePopup();
  void bridge?.perform?.(action);
}

addButton.addEventListener('click', () => {
  perform('connect-server');
});
moreButton.addEventListener('click', () => {
  toggleOverflow();
});
minimizeButton.addEventListener('click', () => perform('minimize'));
maximizeButton.addEventListener('click', () => perform('toggle-maximize'));
closeButton.addEventListener('click', () => perform('close-window'));
popupBackdrop.addEventListener('click', () => closePopup());

titleBar.addEventListener('dblclick', (event) => {
  // 点在按钮上时不把双击当成最大化，避免关掉服务时误触窗口。
  if (event.target?.closest?.('button')) {
    return;
  }
  perform('toggle-maximize');
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !popup.hidden) {
    closePopup();
  }
});

if (!bridge) {
  addButton.disabled = true;
  moreButton.disabled = true;
} else {
  bridge.onChanged((payload) => {
    try {
      renderChrome(payload);
    } catch (error) {
      console.error('[tabs] 渲染顶栏失败', error);
    }
  });
  if (typeof bridge.onThemeChanged === 'function') {
    bridge.onThemeChanged((theme) => applyTheme(theme));
  }
  if (typeof bridge.onWindowState === 'function') {
    bridge.onWindowState((state) => applyWindowState(state));
  }
  bridge.list().then(renderChrome).catch((error) => {
    console.error('[tabs] 读取顶栏状态失败', error);
    addButton.disabled = true;
    moreButton.disabled = true;
  });
}
