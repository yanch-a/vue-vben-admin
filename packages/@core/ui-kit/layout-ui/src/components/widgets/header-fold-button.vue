<script setup lang="ts">
import { useSimpleLocale } from '@vben-core/composables';

import { HEADER_FOLD_RIGHT, HEADER_FOLD_SIZE } from './header-fold';

const collapsed = defineModel<boolean>('collapsed', { default: false });

/** 按钮边长和右边距，和顶栏给头像让出的宽度用同一份数字。 */
const foldSize = `${HEADER_FOLD_SIZE}px`;
const foldRight = `${HEADER_FOLD_RIGHT}px`;

const { $t } = useSimpleLocale();

function toggle() {
  collapsed.value = !collapsed.value;
}
</script>

<template>
  <!-- 挂在顶栏最右侧。展开时三角朝上，收起后朝下，方便把顶栏再拉出来。 -->
  <button
    type="button"
    data-layout-action="toggle-header"
    class="header-fold"
    :class="{ 'header-fold--collapsed': collapsed }"
    :aria-label="collapsed ? $t('common.expand-header') : $t('common.collapse-header')"
    :aria-expanded="!collapsed"
    :title="collapsed ? $t('common.expand-header') : $t('common.collapse-header')"
    @click.stop="toggle"
  >
    <span class="header-fold__caret" aria-hidden="true" />
  </button>
</template>

<style scoped>
.header-fold {
  position: absolute;
  right: v-bind(foldRight);
  display: flex;
  align-items: center;
  justify-content: center;
  width: v-bind(foldSize);
  height: v-bind(foldSize);
  padding: 0;
  color: hsl(var(--foreground) / 55%);
  cursor: pointer;
  background: hsl(var(--header));
  border: 1px solid hsl(var(--border));
  border-radius: 6px;
  box-shadow: 0 1px 2px hsl(var(--foreground) / 12%);
  transition:
    top 200ms ease,
    color 150ms ease;
}

.header-fold:hover,
.header-fold:focus-visible {
  color: hsl(var(--foreground));
}

.header-fold:focus-visible {
  outline: 2px solid hsl(var(--primary));
  outline-offset: 1px;
}

/* 朝上的小三角：表示可以把顶栏收上去 */
.header-fold__caret {
  width: 0;
  height: 0;
  border-right: 5px solid transparent;
  border-bottom: 6px solid currentColor;
  border-left: 5px solid transparent;
}

/* 收起后三角翻转向下，表示可以再展开 */
.header-fold--collapsed .header-fold__caret {
  border-top: 6px solid currentColor;
  border-bottom: 0;
}
</style>
