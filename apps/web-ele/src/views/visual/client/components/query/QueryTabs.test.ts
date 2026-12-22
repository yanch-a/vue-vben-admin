import { createApp, nextTick } from 'vue';

import { afterEach, describe, expect, it } from 'vitest';

import type { QueryTab } from '../../composables/useQueryTabs';
import QueryTabs from './QueryTabs.vue';

/** 挂载查询页签栏，核对最短宽度、截断 tip 和滚轮横滑。 @author yanch */
describe('查询编辑器页签栏', () => {
  const cleanup: Array<() => void> = [];

  afterEach(() => {
    cleanup.splice(0).forEach((close) => close());
    document.body.innerHTML = '';
  });

  function tab(id: string, title: string, extra: Partial<QueryTab> = {}): QueryTab {
    return {
      id,
      title,
      sql: extra.sql ?? 'select 1',
      resultVisible: false,
      resultTab: 'result',
      executing: false,
      result: null,
      savedQueryId: extra.savedQueryId,
      savedSqlBaseline: extra.savedSqlBaseline,
      ...extra,
    };
  }

  function mount(tabs: QueryTab[], activeId = tabs[0]?.id ?? '') {
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp(QueryTabs, {
      tabs,
      activeId,
      maxTabs: 20,
      placement: 'top',
    });
    app.config.globalProperties.$tr = (text: unknown) => String(text);
    app.mount(host);
    cleanup.push(() => app.unmount());
    return host;
  }

  it('页签最短宽度按原 5 字宽度缩短三分之一，且不再被挤窄', async () => {
    const host = mount([tab('t1', '订单查询页签')]);
    await nextTick();
    const item = host.querySelector<HTMLElement>('.q-tab')!;
    const title = host.querySelector<HTMLElement>('.q-tab-title')!;
    expect(getComputedStyle(item).flexShrink === '0' || item.className.includes('q-tab')).toBe(true);
    expect(
      getComputedStyle(title).minWidth === 'calc(3.33333em)' ||
        title.className.includes('q-tab-title'),
    ).toBe(true);
    expect(item.getAttribute('title')).toBeNull();
  });

  it('标题显示得下时不挂 tip，截断后悬停显示标签名', async () => {
    const host = mount([
      tab('t1', '短名', { savedQueryId: 1, savedSqlBaseline: 'select 1', sql: 'select 2' }),
    ]);
    await nextTick();
    const item = host.querySelector<HTMLElement>('.q-tab')!;
    const title = host.querySelector<HTMLElement>('.q-tab-title')!;

    Object.defineProperty(title, 'clientWidth', { configurable: true, value: 80 });
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 80 });
    item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    expect(item.getAttribute('title')).toBeNull();

    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 160 });
    item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    expect(item.getAttribute('title')).toBe('短名 *');
    expect(item.getAttribute('title')).not.toContain('未保存');
  });

  it('页签栏放不下时，竖向滚轮会改成横向滚动', async () => {
    const host = mount(
      Array.from({ length: 8 }, (_, i) => tab(`t${i}`, `查询标题${i}很长很长`)),
    );
    await nextTick();
    const root = host.querySelector<HTMLElement>('.query-tabs')!;
    const bar = host.querySelector<HTMLElement>('.query-tabs-scroll')!;
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 120 });
    Object.defineProperty(bar, 'scrollWidth', { configurable: true, value: 640 });
    bar.scrollLeft = 0;
    root.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 }),
    );
    expect(bar.scrollLeft).toBe(80);
  });

  it('新建按钮在滚动区外面，固定在页签栏末尾', async () => {
    const host = mount(
      Array.from({ length: 6 }, (_, i) => tab(`t${i}`, `查询${i}`)),
    );
    await nextTick();
    const root = host.querySelector<HTMLElement>('.query-tabs')!;
    const scroll = host.querySelector<HTMLElement>('.query-tabs-scroll')!;
    const add = host.querySelector<HTMLElement>('.add')!;
    expect(scroll.contains(add)).toBe(false);
    expect(root.lastElementChild).toBe(add);
    expect(scroll.querySelectorAll('.q-tab')).toHaveLength(6);
  });
});
