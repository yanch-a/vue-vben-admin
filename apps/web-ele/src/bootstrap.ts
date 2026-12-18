import { createApp, nextTick, watch, watchEffect } from 'vue';

import { registerAccessDirective } from '@vben/access';
import { registerLoadingDirective } from '@vben/common-ui';
import { onPageRefresh } from '@vben/hooks';
import { flushPreferences, preferences } from '@vben/preferences';
import { initStores, useAccessStore } from '@vben/stores';
import '@vben/styles';
import '@vben/styles/ele';

import { useTitle } from '@vueuse/core';
import ElementPlus from 'element-plus';
import { ElLoading } from 'element-plus';

import { $t, setupI18n } from '#/locales';
import { setupElementPlusI18nBridge } from '#/locales/element-plus-i18n';
import { translateUiText } from '#/locales/ui-text';

import { initComponentAdapter } from './adapter/component';
import { initSetupVbenForm } from './adapter/form';
import App from './app.vue';
import { setupAdminPlusCompat } from './compat/admin-plus';
import { registerPermissionsDirective } from './compat/permissions';
import { registerVabComponents } from './compat/vab';
import {
  bindDesktopShellThemeRequests,
  publishDesktopShellTheme,
  setDesktopAuthenticated,
  setDesktopLocale,
} from './desktop/runtime';
import { router } from './router';
import { branding } from './store/branding';

// 全局注册 Element Plus 时，unplugin-element-plus 不会按需注入组件样式，需全量引入
import 'element-plus/dist/index.css';
import './compat/admin-plus-page.css';

// 顶栏和标签栏的刷新都先重新协商传输加密，再重挂载当前页。
onPageRefresh(async () => {
  const { refreshTransportEncryptionSettings } = await import('#/api/request');
  await refreshTransportEncryptionSettings();
});

async function bootstrap(namespace: string) {
  // 初始化组件适配器
  await initComponentAdapter();

  // 初始化表单组件
  await initSetupVbenForm();

  // // 设置弹窗的默认配置
  // setDefaultModalProps({
  //   fullscreenButton: false,
  // });
  // // 设置抽屉的默认配置
  // setDefaultDrawerProps({
  //   zIndex: 2000,
  // });
  const app = createApp(App);

  // 原版 Options API 页面依赖全局注册的 Element Plus 组件
  app.use(ElementPlus);

  // 注册Element Plus提供的v-loading指令
  app.directive('loading', ElLoading.directive);

  // 注册Vben提供的v-loading和v-spinning指令
  registerLoadingDirective(app, {
    loading: false, // Vben提供的v-loading指令和Element Plus提供的v-loading指令二选一即可，此处false表示不注册Vben提供的v-loading指令
    spinning: 'spinning',
  });

  // admin-plus 兼容：$baseMessage / $baseConfirm、v-permissions、vab-* 组件
  setupAdminPlusCompat(app);
  registerPermissionsDirective(app);
  registerVabComponents(app);

  // 国际化 i18n 配置
  await setupI18n(app);

  // 兼容存量业务页面中的静态文字，并统一处理 Element Plus 动态反馈文案。
  app.config.globalProperties.$tr = translateUiText;
  setupElementPlusI18nBridge();
  await setDesktopLocale(preferences.app.locale);

  // 动态菜单由后端按请求语言返回；切换语言后刷新一次，确保菜单与响应语言同步。
  // 刷新前必须等待偏好设置落盘，否则会中断 150ms 的防抖保存并恢复成默认中文。
  watch(
    () => preferences.app.locale,
    async (locale, previousLocale) => {
      if (previousLocale && locale !== previousLocale) {
        await Promise.all([
          flushPreferences(),
          setDesktopLocale(locale),
        ]);
        window.location.reload();
      }
    },
  );

  // 配置 pinia-tore
  await initStores(app, { namespace });

  // 用实际恢复出的令牌修正客户端登录标记，兼容升级前已有的登录缓存。
  await setDesktopAuthenticated(Boolean(useAccessStore().accessToken));

  // 安装权限指令
  registerAccessDirective(app);

  // 初始化 tippy
  const { initTippy } = await import('@vben/common-ui/es/tippy');
  initTippy(app);

  // 配置路由及路由守卫
  app.use(router);

  // 配置Motion插件
  const { MotionPlugin } = await import('@vben/plugins/motion');
  app.use(MotionPlugin);

  // 动态更新标题（优先使用后台配置的 browserTitle）
  watchEffect(() => {
    if (preferences.app.dynamicTitle) {
      const routeTitle = router.currentRoute.value.meta?.title;
      const appTitle =
        branding.browserTitle || preferences.app.name || 'Lemon';
      const pageTitle =
        (routeTitle ? `${$t(routeTitle)} - ` : '') + appTitle;
      useTitle(pageTitle);
    }
  });

  // 桌面顶栏不在 Vue 页面里，主题一变就把顶栏背景色推给壳层。
  if (window.lemonDesktop?.isDesktop) {
    bindDesktopShellThemeRequests();
    const pushShellTheme = () => {
      void nextTick(() => publishDesktopShellTheme());
    };
    watch(
      () => [
        preferences.theme.builtinType,
        preferences.theme.colorPrimary,
        preferences.theme.mode,
        preferences.theme.semiDarkHeader,
      ],
      pushShellTheme,
    );
    // 登录后主布局才出现，顶栏颜色要以那一块为准再送一次。
    watch(() => router.currentRoute.value.fullPath, pushShellTheme);
  }

  app.mount('#app');
  if (window.lemonDesktop?.isDesktop) {
    void nextTick(() => publishDesktopShellTheme());
  }
}

export { bootstrap };
