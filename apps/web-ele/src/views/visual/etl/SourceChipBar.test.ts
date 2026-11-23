import { createApp, h, nextTick, reactive } from 'vue';
import ElementPlus from 'element-plus';
import { afterEach, describe, expect, it } from 'vitest';
import type { EtlResource } from '#/api/visual/etl';
import SourceChipBar from './SourceChipBar.vue';

/** 标题旁数据源：一行放不下才出现展开，展开后不占工具栏高度。@author yanch */
describe('ETL source chip bar', () => {
  let unmount: (() => void) | undefined;
  afterEach(() => {
    unmount?.();
    unmount = undefined;
    document.body.innerHTML = '';
  });

  function source(name: string, instance = 'orders'): EtlResource {
    return { kind: 'database', bindingRef: 'local.db.1', displayName: name, instance };
  }

  function mount(resources: Array<[string, EtlResource]>) {
    const state = reactive({ resources, opened: 0 });
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      setup() {
        return () =>
          h(SourceChipBar, {
            resources: state.resources,
            onOpen: () => {
              state.opened += 1;
            },
          });
      },
    });
    app.use(ElementPlus);
    app.config.globalProperties.$tr = (text: unknown) => String(text);
    app.mount(host);
    unmount = () => app.unmount();
    return { host, state };
  }

  function button(label: string) {
    return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    );
  }

  /** 测试环境不算真实排版，直接改测量用的宽高。 */
  function stubRow(scrollWidth: number, clientWidth: number) {
    const row = document.querySelector<HTMLElement>('.source-chip-row');
    expect(row).toBeTruthy();
    Object.defineProperty(row, 'scrollWidth', { configurable: true, get: () => scrollWidth });
    Object.defineProperty(row, 'clientWidth', { configurable: true, get: () => clientWidth });
    return row!;
  }

  it('shows an add action when the workspace has no data source', async () => {
    const { state } = mount([]);
    await nextTick();
    expect(button('展开')).toBeUndefined();
    button('添加数据源')!.click();
    expect(state.opened).toBe(1);
  });

  it('keeps fitting chips on one line without an expand control', async () => {
    const { state } = mount([
      ['a', source('订单库')],
      ['b', source('数仓')],
    ]);
    await nextTick();
    stubRow(200, 200);
    state.resources = [...state.resources];
    await nextTick();
    expect(button('展开')).toBeUndefined();
    expect(document.querySelector('.source-chip-row.expanded')).toBeNull();
    button('订单库')!.click();
    expect(state.opened).toBe(1);
  });

  it('expands overflowing chips over the page and collapses again', async () => {
    const { state } = mount([
      ['a', source('订单库')],
      ['b', source('数仓')],
      ['c', source('日志库')],
    ]);
    await nextTick();
    stubRow(480, 120);
    state.resources = [...state.resources];
    await nextTick();

    const toggle = button('展开');
    expect(toggle).toBeDefined();
    expect(toggle!.getAttribute('aria-expanded')).toBe('false');
    toggle!.click();
    await nextTick();

    const row = document.querySelector('.source-chip-row')!;
    expect(row.classList.contains('expanded')).toBe(true);
    expect(button('收起')!.getAttribute('aria-expanded')).toBe('true');
    expect(row.textContent).toContain('日志库');

    button('收起')!.click();
    await nextTick();
    expect(row.classList.contains('expanded')).toBe(false);
    expect(button('展开')).toBeDefined();
    expect(state.opened).toBe(0);
  });

  it('collapses when the user clicks a chip, clicks outside, or presses Escape', async () => {
    const { state } = mount([
      ['a', source('订单库')],
      ['b', source('数仓')],
    ]);
    await nextTick();
    stubRow(480, 120);
    state.resources = [...state.resources];
    await nextTick();

    const row = () => document.querySelector('.source-chip-row')!;
    button('展开')!.click();
    await nextTick();
    button('订单库')!.click();
    await nextTick();
    expect(state.opened).toBe(1);
    expect(row().classList.contains('expanded')).toBe(false);

    button('展开')!.click();
    await nextTick();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await nextTick();
    expect(row().classList.contains('expanded')).toBe(false);

    button('展开')!.click();
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(row().classList.contains('expanded')).toBe(false);
  });
});
