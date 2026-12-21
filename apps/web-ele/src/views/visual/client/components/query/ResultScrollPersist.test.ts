import { createApp, h, nextTick, reactive } from 'vue';

import ElementPlus from 'element-plus';
import { afterEach, describe, expect, it } from 'vitest';

import ResultPanel from './ResultPanel.vue';

/**
 * 切查询页、进出表格编辑后，结果区应停在上次滚动位置。
 *
 * @author yanch
 */
describe('结果表滚动位置保持', () => {
  let close: (() => void) | undefined;

  afterEach(() => {
    close?.();
    document.body.innerHTML = '';
  });

  function wideResult(tag: string) {
    return {
      columns: ['id', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
      rows: [
        {
          id: 1,
          c1: `${tag}-aaaaaaaa`,
          c2: `${tag}-bbbbbbbb`,
          c3: `${tag}-cccccccc`,
          c4: `${tag}-dddddddd`,
          c5: `${tag}-eeeeeeee`,
          c6: `${tag}-ffffffff`,
        },
      ],
      rowCount: 1,
      sourceSql: `SELECT * FROM ${tag}`,
    };
  }

  async function mount(result: Record<string, unknown>) {
    const props = reactive({
      visible: true,
      activeTab: 'result' as const,
      result,
      tableRef: { table: 't' },
      primaryKeys: ['id'],
      primaryKeysReady: true,
      dbType: 'MY_SQL',
    });
    const host = document.createElement('div');
    host.style.width = '240px';
    host.style.height = '180px';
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
    return props;
  }

  function scrollBox() {
    return document.querySelector<HTMLElement>('.vrt-scroll');
  }

  async function scrollRight(left: number) {
    const box = scrollBox();
    expect(box).toBeTruthy();
    box!.scrollLeft = left;
    box!.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(box!.scrollLeft).toBe(left);
  }

  async function settle() {
    await nextTick();
    await nextTick();
    await nextTick();
  }

  it('切到另一份结果再切回来，横向滚动停在原处', async () => {
    const first = wideResult('tabA');
    const second = wideResult('tabB');
    const props = await mount(first);
    await scrollRight(80);

    props.result = second;
    await settle();
    expect(scrollBox()?.scrollLeft || 0).toBe(0);

    props.result = first;
    await settle();
    expect(scrollBox()?.scrollLeft).toBe(80);
  });

  it('进入和退出表格编辑都不把滚动条拽回起点', async () => {
    const props = await mount(wideResult('edit'));
    await scrollRight(64);

    const enter = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('表格编辑'),
    );
    expect(enter).toBeTruthy();
    enter!.click();
    await settle();
    expect(document.body.textContent).toContain('退出编辑');
    expect(scrollBox()?.scrollLeft).toBe(64);

    const exit = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('退出编辑'),
    );
    expect(exit).toBeTruthy();
    exit!.click();
    await settle();
    expect(scrollBox()?.scrollLeft).toBe(64);
    expect(props.result).toBeTruthy();
  });

  it('同一查询页重新查出新结果时回到左上角', async () => {
    const props = await mount(wideResult('old'));
    await scrollRight(48);

    props.result = wideResult('new');
    await settle();
    expect(scrollBox()?.scrollLeft || 0).toBe(0);
  });
});
