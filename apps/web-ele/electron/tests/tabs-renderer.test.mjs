import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const rendererPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../tabs/renderer.js',
);

/**
 * 标签栏脚本直接操作 DOM，这里只补它实际用到的节点能力。
 * 用来锁定“重绘抛错后按钮被禁用、当前服务画不出来”。
 */
class FakeElement {
  constructor(id = '') {
    this.id = id;
    this.children = [];
    this.attributes = new Map();
    const classNames = new Set();
    this.classNames = classNames;
    // 直接挂在实例上。vm 里用 getter 时 this 会指向包装对象，类名会写丢。
    this.classList = {
      contains(name) {
        return classNames.has(name);
      },
      toggle(name, force) {
        if (force) classNames.add(name);
        else classNames.delete(name);
      },
    };
    this.listeners = new Map();
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.title = '';
    this.textContent = '';
    this.className = '';
    this.type = '';
    this.role = '';
    this.lang = '';
    this.scrollLeft = 0;
    this.clientWidth = 240;
    this.offsetLeft = 0;
    this.offsetWidth = 80;
    const style = {};
    style.setProperty = (name, value) => {
      style[name] = value;
    };
    this.style = style;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => {
      if (selector === '.menu-btn' && node.className === 'menu-btn') {
        found.push(node);
      }
      for (const child of node.children ?? []) {
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  click() {
    for (const listener of this.listeners.get('click') ?? []) {
      listener({ button: 0, preventDefault() {}, stopPropagation() {} });
    }
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  querySelector(selector) {
    if (selector.startsWith('#') && this.id === selector.slice(1)) {
      return this;
    }
    for (const child of this.children) {
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

/** 等标签栏脚本里的异步重绘跑完。只排微任务不够，主进程桥的 Promise 还要再过一轮。 */
function flushView() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** 在隔离上下文里执行真实标签栏脚本，并注入可控的主进程桥。 */
function loadRenderer(bridge) {
  const documentElement = new FakeElement();
  const body = new FakeElement();
  const titlebar = new FakeElement('titlebar');
  const menus = new FakeElement('menus');
  const servers = new FakeElement('servers');
  const moreButton = new FakeElement('server-more');
  const addButton = new FakeElement('add-server');
  const drag = new FakeElement('drag');
  const minimizeButton = new FakeElement('win-min');
  const maximizeButton = new FakeElement('win-max');
  const closeButton = new FakeElement('win-close');
  const popup = new FakeElement('popup');
  const popupBackdrop = new FakeElement('popup-backdrop');
  const popupPanel = new FakeElement('popup-panel');
  moreButton.hidden = true;
  popup.hidden = true;
  titlebar.append(menus, servers, moreButton, addButton, drag, minimizeButton, maximizeButton, closeButton);
  popup.append(popupBackdrop, popupPanel);
  body.append(titlebar, popup);

  const document = {
    documentElement,
    addEventListener() {},
    createElement: () => new FakeElement(),
    querySelector: (selector) => body.querySelector(selector),
  };
  const sandbox = {
    console,
    document,
    window: {
      innerWidth: 1200,
      lemonServerTabs: bridge,
      matchMedia: () => ({ matches: false }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(rendererPath, 'utf8'), sandbox, {
    filename: rendererPath,
  });
  return {
    addButton,
    documentElement,
    menus,
    moreButton,
    popup,
    popupPanel,
    servers,
  };
}

/** 取服务按钮里的名称。 */
function serverName(button) {
  return button?.children.find((node) => node.className === 'server__name')?.textContent;
}

test('顶栏画出当前服务和主菜单，加号保持可点', async () => {
  const calls = [];
  let notify = () => {};
  const payload = {
    activeId: 'prod',
    locale: 'zh-CN',
    platform: 'win32',
    tabs: [{ id: 'prod', name: '生产库', url: 'http://127.0.0.1:7806/lmdb' }],
    theme: { mode: 'light', background: 'rgb(255, 255, 255)', foreground: 'rgb(15, 23, 42)' },
  };
  const view = loadRenderer({
    activate: async (id) => calls.push(['activate', id]),
    close: async (id) => calls.push(['close', id]),
    list: async () => payload,
    onChanged: (listener) => {
      notify = listener;
    },
    onThemeChanged: () => {},
    perform: async (action) => calls.push(['perform', action]),
  });

  await flushView();

  assert.equal(serverName(view.servers.children[0]), '生产库');
  assert.equal(view.servers.children.length, 1);
  assert.equal(view.moreButton.hidden, true);
  assert.equal(view.addButton.disabled, false);
  assert.equal(view.menus.children[0].textContent, '文件');
  assert.equal(view.documentElement.dataset.mode, 'light');
  assert.equal(view.documentElement.style['--bar-bg'], 'rgb(255, 255, 255)');

  view.addButton.click();
  await flushView();
  assert.deepEqual(calls, [['perform', 'connect-server']]);

  view.menus.children[0].click();
  assert.equal(view.popup.hidden, false);
  assert.equal(view.popupPanel.children[0].children[0].textContent, '导出临时查询记录');

  notify({
    ...payload,
    activeId: 'test',
    tabs: [{ id: 'test', name: '测试库', url: 'http://localhost/lmdb' }],
  });
  assert.equal(serverName(view.servers.children[0]), '测试库');
  assert.equal(view.addButton.disabled, false);
  assert.equal(view.popup.hidden, true);
});

test('超过 3 个服务时只露出包含当前服务的 3 个，其余进下拉', async () => {
  const tabs = [
    { id: 'a', name: '甲', url: 'http://a/lmdb' },
    { id: 'b', name: '乙', url: 'http://b/lmdb' },
    { id: 'c', name: '丙', url: 'http://c/lmdb' },
    { id: 'd', name: '丁', url: 'http://d/lmdb' },
  ];
  const view = loadRenderer({
    activate: async () => {},
    close: async () => {},
    list: async () => ({ activeId: 'd', locale: 'zh-CN', platform: 'win32', tabs, theme: { mode: 'dark' } }),
    onChanged: () => {},
    onThemeChanged: () => {},
    perform: async () => {},
  });

  await flushView();

  const visible = view.servers.children.map((button) => serverName(button));
  assert.deepEqual(visible, ['乙', '丙', '丁']);
  assert.equal(view.moreButton.hidden, false);
  assert.equal(view.moreButton.textContent, '+1');

  view.moreButton.click();
  assert.equal(view.popup.hidden, false);
  assert.equal(view.popupPanel.children[0].children[0].textContent, '甲');
  assert.equal(view.popupPanel.children[0].children[1].textContent, 'http://a/lmdb');
});
