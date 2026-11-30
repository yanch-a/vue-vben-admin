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
  const tabs = new FakeElement('tabs');
  const addButton = new FakeElement('add-server');
  const collapseButton = new FakeElement('toggle-collapse');
  const collapsedStrip = new FakeElement('collapsed-strip');
  const collapsedTabs = new FakeElement('collapsed-tabs');
  const collapsedLabel = new FakeElement('collapsed-label');
  const expandButton = new FakeElement('expand-bar');
  collapsedStrip.hidden = true;
  body.append(
    tabs,
    addButton,
    collapseButton,
    collapsedStrip,
    collapsedTabs,
    collapsedLabel,
    expandButton,
  );

  const document = {
    documentElement,
    createElement: () => new FakeElement(),
    querySelector: (selector) => body.querySelector(selector),
  };
  const sandbox = {
    console,
    document,
    window: {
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
    collapseButton,
    collapsedStrip,
    collapsedTabs,
    documentElement,
    expandButton,
    tabs,
  };
}

/** 取标签按钮里的服务名。 */
function tabName(button) {
  return button?.children.find((node) => node.className === 'tab__name' || node.className === 'collapsed-tab__name')
    ?.textContent;
}

test('服务端标签能画出当前服务，加号和折叠按钮保持可点', async () => {
  const calls = [];
  let notify = () => {};
  const payload = {
    activeId: 'prod',
    collapsed: false,
    locale: 'zh-CN',
    tabs: [{ id: 'prod', name: '生产库', url: 'http://127.0.0.1:7806/lmdb' }],
    theme: 'light',
  };
  const view = loadRenderer({
    activate: async (id) => calls.push(['activate', id]),
    add: async () => calls.push(['add']),
    close: async (id) => calls.push(['close', id]),
    list: async () => payload,
    onChanged: (listener) => {
      notify = listener;
    },
    onThemeChanged: () => {},
    setCollapsed: async (collapsed) => {
      calls.push(['setCollapsed', collapsed]);
      return { ...payload, collapsed };
    },
  });

  await flushView();

  assert.equal(tabName(view.tabs.children[0]), '生产库');
  assert.equal(view.addButton.disabled, false);
  assert.equal(view.collapseButton.disabled, false);
  assert.equal(view.documentElement.classNames.has('bar-collapsed'), false);

  view.addButton.click();
  view.collapseButton.click();
  await flushView();

  assert.deepEqual(calls, [['add'], ['setCollapsed', true]]);
  assert.equal(view.documentElement.classNames.has('bar-collapsed'), true);
  assert.equal(view.collapseButton.attributes.get('aria-expanded'), 'false');
  assert.equal(view.collapsedStrip.hidden, false);
  assert.equal(tabName(view.collapsedTabs.children[0]), '生产库');
  assert.equal(view.expandButton.disabled, false);

  notify({
    ...payload,
    activeId: 'test',
    tabs: [{ id: 'test', name: '测试库', url: 'http://localhost/lmdb' }],
  });
  assert.equal(tabName(view.tabs.children[0]), '测试库');
  assert.equal(view.addButton.disabled, false);
});
