const bridge = window.lemonServerTabs;
const tabsElement = document.querySelector('#tabs');
const addButton = document.querySelector('#add-server');
const collapseButton = document.querySelector('#toggle-collapse');
const expandButton = document.querySelector('#expand-bar');
const collapsedStrip = document.querySelector('#collapsed-strip');
const collapsedTabs = document.querySelector('#collapsed-tabs');
const collapsedLabel = document.querySelector('#collapsed-label');

const messages = {
  'en-US': {
    add: 'Connect server',
    close: 'Close',
    collapse: 'Hide server bar',
    expand: 'Show server bar',
    servers: 'Servers',
    switchServer: 'Switch server',
  },
  'zh-CN': {
    add: '连接服务端',
    close: '关闭',
    collapse: '隐藏服务端栏',
    expand: '显示服务端栏',
    servers: '服务端',
    switchServer: '切换服务端',
  },
};

/** 按主进程下发的语言刷新标签栏文案。 */
function applyLocale(locale) {
  const text = messages[locale] ?? messages['zh-CN'];
  document.documentElement.lang = locale === 'en-US' ? 'en' : 'zh-CN';
  addButton.title = text.add;
  addButton.setAttribute('aria-label', text.add);
  collapseButton.title = text.collapse;
  collapseButton.setAttribute('aria-label', text.collapse);
  expandButton.title = text.expand;
  expandButton.setAttribute('aria-label', text.expand);
  collapsedLabel.textContent = text.servers;
  collapsedTabs.setAttribute('aria-label', text.switchServer);
  return text;
}

/** 同步壳层亮/暗主题；主进程也会随 nativeTheme 推送 theme。 */
function applyTheme(theme) {
  const next =
    theme === 'light' || theme === 'dark'
      ? theme
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  document.documentElement.dataset.theme = next;
}

/**
 * 把当前标签滚进可视区。不用 scrollIntoView，避免把整页一起带动。
 * 标签已经完全可见时保持用户当前的横向滚动位置。
 */
function revealCollapsedTab(button) {
  const left = button.offsetLeft;
  const right = left + button.offsetWidth;
  if (left < collapsedTabs.scrollLeft) {
    collapsedTabs.scrollLeft = left;
  } else if (right > collapsedTabs.scrollLeft + collapsedTabs.clientWidth) {
    collapsedTabs.scrollLeft = right - collapsedTabs.clientWidth;
  }
}

/**
 * 收起后的细条列出每一个已连接环境。
 * 标签栏视图只有 24px，页内下拉菜单会被裁掉，所以这里直接做成可点击标签。
 */
function renderCollapsedTabs(payload, text) {
  const previousScroll = collapsedTabs.scrollLeft;
  collapsedTabs.replaceChildren();
  let activeButton = null;
  for (const tab of payload?.tabs ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'collapsed-tab';
    button.role = 'tab';
    button.title = `${tab.name}\n${tab.url}`;
    const selected = tab.id === payload.activeId;
    button.setAttribute('aria-selected', String(selected));
    button.addEventListener('click', () => {
      void bridge.activate(tab.id);
    });
    button.addEventListener('auxclick', (event) => {
      if (event.button === 1) {
        void bridge.close(tab.id);
      }
    });

    const name = document.createElement('span');
    name.className = 'collapsed-tab__name';
    name.textContent = tab.name || tab.url;
    button.append(name);
    collapsedTabs.append(button);
    if (selected) activeButton = button;
  }
  if (activeButton) {
    revealCollapsedTab(activeButton);
  } else {
    collapsedTabs.scrollLeft = previousScroll;
  }
  collapsedTabs.title = text.switchServer;
}

/** 同步折叠态到 DOM；真正高度由主进程调整 WebContentsView。 */
function applyCollapsed(nextCollapsed) {
  // 必须用本次入参。引用不存在的外层变量会让整次重绘抛错，标签画不出来，按钮也会被禁用。
  const collapsed = nextCollapsed === true;
  document.documentElement.classList.toggle('bar-collapsed', collapsed);
  collapseButton.setAttribute('aria-expanded', String(!collapsed));
  collapsedStrip.hidden = !collapsed;
}

/** 用当前已连接的服务端重绘标签，不销毁正在后台运行的业务页面。 */
function renderTabs(payload) {
  applyTheme(payload?.theme);
  const text = applyLocale(payload?.locale);
  applyCollapsed(payload?.collapsed === true);
  renderCollapsedTabs(payload, text);
  tabsElement.replaceChildren();
  for (const tab of payload?.tabs ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tab';
    button.role = 'tab';
    button.title = `${tab.name}\n${tab.url}`;
    button.setAttribute('aria-selected', String(tab.id === payload.activeId));
    button.addEventListener('click', () => {
      void bridge.activate(tab.id);
    });
    button.addEventListener('auxclick', (event) => {
      if (event.button === 1) {
        void bridge.close(tab.id);
      }
    });

    const name = document.createElement('span');
    name.className = 'tab__name';
    name.textContent = tab.name || tab.url;

    const close = document.createElement('span');
    close.className = 'tab__close';
    close.title = text.close;
    close.setAttribute('aria-label', text.close);
    close.textContent = '×';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      void bridge.close(tab.id);
    });

    button.append(name, close);
    tabsElement.append(button);
  }
}

async function setCollapsed(next) {
  if (!bridge?.setCollapsed) return;
  const payload = await bridge.setCollapsed(next === true);
  if (payload) {
    renderTabs(payload);
  }
}

addButton.addEventListener('click', () => {
  void bridge.add();
});

collapseButton.addEventListener('click', () => {
  void setCollapsed(true);
});

expandButton.addEventListener('click', () => {
  void setCollapsed(false);
});

/** 细条放不下多个环境时，滚轮纵向滑动改为横向翻页。 */
collapsedTabs.addEventListener(
  'wheel',
  (event) => {
    if (collapsedTabs.scrollWidth <= collapsedTabs.clientWidth) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    if (event.deltaY === 0) return;
    event.preventDefault();
    collapsedTabs.scrollLeft += event.deltaY;
  },
  { passive: false },
);

/** 重绘失败只记日志，不能把加号和折叠按钮禁用掉。 */
function renderTabsSafely(payload) {
  try {
    renderTabs(payload);
  } catch (error) {
    console.error('[tabs] 渲染服务端标签失败', error);
  }
}

if (!bridge) {
  addButton.disabled = true;
  collapseButton.disabled = true;
  expandButton.disabled = true;
} else {
  bridge.onChanged(renderTabsSafely);
  if (typeof bridge.onThemeChanged === 'function') {
    bridge.onThemeChanged((theme) => applyTheme(theme));
  }
  bridge.list().then(renderTabsSafely).catch((error) => {
    console.error('[tabs] 读取服务端标签失败', error);
    addButton.disabled = true;
    collapseButton.disabled = true;
    expandButton.disabled = true;
  });
}
