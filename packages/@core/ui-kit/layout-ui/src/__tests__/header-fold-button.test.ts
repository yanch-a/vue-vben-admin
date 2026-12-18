import type { App } from 'vue';

import { createApp, defineComponent, h, nextTick, ref } from 'vue';

import { afterEach, describe, expect, it } from 'vitest';

import HeaderFoldButton from '../components/widgets/header-fold-button.vue';
import VbenLayout from '../vben-layout.vue';

let activeApp: App | undefined;

afterEach(() => {
  activeApp?.unmount();
  activeApp = undefined;
  document.body.innerHTML = '';
});

function mount(render: () => ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const Consumer = defineComponent(() => render);
  activeApp = createApp(Consumer);
  activeApp.mount(host);
}

describe('顶栏收起小三角', () => {
  it('点击后在收起和展开之间切换，三角方向跟着变', async () => {
    const collapsed = ref(false);
    mount(
      () =>
        h(HeaderFoldButton, {
          collapsed: collapsed.value,
          'onUpdate:collapsed': (value: boolean) => {
            collapsed.value = value;
          },
        }),
    );

    const button = document.querySelector<HTMLButtonElement>(
      '[data-layout-action="toggle-header"]',
    );
    expect(button).toBeTruthy();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(button?.getAttribute('aria-label')).toBe('收起顶栏');
    expect(button?.classList.contains('header-fold--collapsed')).toBe(false);

    button?.click();
    await nextTick();

    expect(collapsed.value).toBe(true);
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-label')).toBe('展开顶栏');
    expect(button?.classList.contains('header-fold--collapsed')).toBe(true);

    button?.click();
    await nextTick();
    expect(collapsed.value).toBe(false);
    expect(button?.classList.contains('header-fold--collapsed')).toBe(false);
  });

  it('顶栏显示时在右侧，头像一侧留出空隙，全屏布局不显示', async () => {
    const hidden = ref(false);
    const visible = ref(true);
    const layout = ref('sidebar-nav');
    mount(
      () =>
        h(VbenLayout, {
          headerHeight: 50,
          headerHidden: hidden.value,
          headerVisible: visible.value,
          layout: layout.value,
          sidebarLogoVisible: false,
          'onUpdate:headerHidden': (value: boolean) => {
            hidden.value = value;
          },
        }),
    );

    const button = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-layout-action="toggle-header"]',
      );

    expect(button()?.style.top).toBe('15px');
    expect(document.querySelector('header')?.style.paddingRight).toBe('36px');

    button()?.click();
    await nextTick();
    expect(hidden.value).toBe(true);
    expect(button()?.style.top).toBe('8px');
    expect(button()?.getAttribute('aria-expanded')).toBe('false');

    visible.value = false;
    await nextTick();
    expect(button()).toBeNull();

    visible.value = true;
    layout.value = 'full-content';
    await nextTick();
    expect(button()).toBeNull();
  });
});
