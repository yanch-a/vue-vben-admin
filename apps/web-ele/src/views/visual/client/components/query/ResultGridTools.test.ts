import { createApp, h, nextTick, reactive } from 'vue';

import ElementPlus from 'element-plus';
import { afterEach, describe, expect, it } from 'vitest';

import { useClientPreferences } from '../../composables/useClientPreferences';
import ResultPanel from './ResultPanel.vue';

/**
 * 结果表筛选不能把列宽按筛后的行重算，否则输入框会被裁没。
 * 偏好开关要收起筛选和冻结，清除按钮只去掉筛选项。
 *
 * @author yanch
 */
describe('结果表筛选和冻结', () => {
  let close: (() => void) | undefined;

  afterEach(() => {
    close?.();
    document.body.innerHTML = '';
    useClientPreferences().preferences.hideResultFilterAndFreeze = false;
  });

  async function mount() {
    const result = reactive({
      columns: ['id', 'note'],
      rows: [
        { id: 1, note: 'abcdefghijklmnopqrstuvwxyz-keep-wide' },
        { id: 2, note: 'other' },
      ],
      rowCount: 2,
      sourceSql: 'SELECT id, note FROM t',
    });
    const props = reactive({
      visible: true,
      activeTab: 'result' as const,
      result,
      tableRef: { table: 't' },
      dbType: 'MY_SQL',
    });
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      render: () => h(ResultPanel, props),
    });
    app.use(ElementPlus);
    app.config.globalProperties.$tr = (text: unknown) => String(text);
    app.mount(host);
    close = () => app.unmount();
    await nextTick();
    await nextTick();
  }

  function noteHeader() {
    return [...document.querySelectorAll<HTMLElement>('.vrt-th')].find((element) =>
      element.querySelector('.vrt-col-name')?.textContent?.includes('note'),
    );
  }

  it('输入筛选后列宽不变，条件留在输入框里，清除后回到全部行', async () => {
    await mount();
    const before = Number.parseFloat(noteHeader()?.style.width || '0');
    expect(before).toBeGreaterThan(148);
    const input = noteHeader()?.querySelector<HTMLInputElement>('.vrt-filter-text');
    expect(input).toBeTruthy();
    input!.value = 'zzzz-not-in-rows';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    await nextTick();

    expect(noteHeader()?.querySelector<HTMLInputElement>('.vrt-filter-text')?.value).toBe(
      'zzzz-not-in-rows',
    );
    expect(Number.parseFloat(noteHeader()?.style.width || '0')).toBe(before);
    expect(document.body.textContent).toContain('筛选后');
    expect(document.querySelectorAll('.vrt-tr')).toHaveLength(0);

    const clear = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('清除所有筛选项'),
    );
    expect(clear?.disabled).toBe(false);
    clear!.click();
    await nextTick();
    await nextTick();
    expect(document.body.textContent).not.toContain('筛选后');
    expect(document.querySelectorAll('.vrt-tr').length).toBeGreaterThan(0);
    expect(noteHeader()?.querySelector<HTMLInputElement>('.vrt-filter-text')?.value).toBe('');
  });

  it('偏好隐藏冻结和筛选后不再显示筛选框和清除按钮', async () => {
    useClientPreferences().preferences.hideResultFilterAndFreeze = true;
    await mount();
    expect(document.querySelector('.vrt-filter-text')).toBeNull();
    expect(document.querySelector('.vrt-freeze')).toBeNull();
    expect(document.querySelector('.vrt-sort')).not.toBeNull();
    expect(document.body.textContent).not.toContain('清除所有筛选项');
  });
});
