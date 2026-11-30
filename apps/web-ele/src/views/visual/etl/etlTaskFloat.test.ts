import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  KeepAlive,
  Teleport,
  createApp,
  defineComponent,
  h,
  nextTick,
  ref,
  onActivated,
  onDeactivated,
} from 'vue';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * 页面被 KeepAlive 缓存时，Teleport 到 body 的节点不会跟着页面移走。
 * 悬浮盘必须在页面失活时自己从 body 上卸掉，回到本页再挂上。
 */
describe('ETL task float leaves with the page', () => {
  let unmount: (() => void) | undefined;

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    document.body.innerHTML = '';
  });

  function mountFloat(hideWhenInactive: boolean) {
    const page = ref<'etl' | 'other'>('etl');
    const OtherPage = defineComponent({
      name: 'OtherPage',
      setup() {
        return () => h('div', { class: 'other-page' }, 'other');
      },
    });
    const EtlPage = defineComponent({
      name: 'EtlFloatPage',
      setup() {
        const pageActive = ref(true);
        onActivated(() => {
          pageActive.value = true;
        });
        onDeactivated(() => {
          pageActive.value = false;
        });
        return () =>
          h(Teleport, { to: 'body' }, [
            hideWhenInactive && !pageActive.value
              ? null
              : h('div', { class: 'task-float' }, 'float'),
          ]);
      },
    });
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      setup() {
        return () =>
          h(KeepAlive, null, {
            default: () => (page.value === 'etl' ? h(EtlPage) : h(OtherPage)),
          });
      },
    });
    app.mount(host);
    unmount = () => app.unmount();
    return page;
  }

  async function settled() {
    for (let i = 0; i < 4; i += 1) await nextTick();
  }

  it('keeps a body teleport visible after the cached page is left', async () => {
    const page = mountFloat(false);
    await settled();
    expect(document.querySelector('.task-float')).toBeTruthy();
    page.value = 'other';
    await settled();
    expect(document.querySelector('.other-page')).toBeTruthy();
    expect(document.querySelector('.task-float')).toBeTruthy();
  });

  it('removes the float while another page is active and restores it on return', async () => {
    const page = mountFloat(true);
    await settled();
    expect(document.querySelector('.task-float')).toBeTruthy();
    page.value = 'other';
    await settled();
    expect(document.querySelector('.task-float')).toBeNull();
    page.value = 'etl';
    await settled();
    expect(document.querySelector('.task-float')).toBeTruthy();
  });

  it('gates the task float template on the page being active', () => {
    const source = readFileSync(
      join(process.cwd(), 'apps/web-ele/src/views/visual/etl/index.vue'),
      'utf8',
    );
    expect(source).toContain(
      'v-if="etlPageActive && stepsView !== \'canvas\' && editorMode !== \'json\' && !taskFloat.docked"',
    );
    expect(source).toContain('hideTaskFloatForInactivePage');
  });
});
