<script lang="ts" setup>
/**
 * 查询编辑器 Tabs
 * - 右键：关闭当前 / 关闭所有 / 关闭其他
 * - placement：top 横排 / left 竖排
 * - 横排页签过多时横向滚动，滚轮可左右滑动；最短宽度为原先 5 字宽度的三分之二
 * - 新建按钮固定在栏末尾，不随页签滚动
 * @author yanch
 */
import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';

import {
  isQueryTabDirty,
  type QueryTab,
} from '../../composables/useQueryTabs';
import type { QueryTabsPlacement } from '../../composables/useClientPreferences';

defineOptions({ name: 'QueryTabs' });

const props = withDefaults(
  defineProps<{
    tabs: QueryTab[];
    activeId: string;
    maxTabs: number;
    placement?: QueryTabsPlacement;
  }>(),
  { placement: 'top' },
);

const emit = defineEmits<{
  change: (id: string) => void;
  add: () => void;
  close: (id: string) => void;
  'close-all': () => void;
  'close-others': (keepId: string) => void;
  /** fromId 拖到 toId 之前；toId 空表示拖到末尾（+ 号前） */
  reorder: (fromId: string, toId: string | null) => void;
}>();

/** 只包页签列表，滚动发生在这里；+ 号留在外层不跟着滚 */
const barRef = ref<HTMLElement>();
const rootRef = ref<HTMLElement>();

const ctxMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  tabId: '' as string,
});

function tabTitle(t: QueryTab) {
  return isQueryTabDirty(t) ? `${t.title} *` : t.title;
}

const dragFromId = { current: '' as string };

function onTabDragStart(e: DragEvent, tab: QueryTab) {
  dragFromId.current = tab.id;
  try {
    e.dataTransfer?.setData('text/plain', tab.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  } catch {
    /* ignore */
  }
  (e.currentTarget as HTMLElement | null)?.classList.add('dragging');
}

function onTabDragEnd(e: DragEvent) {
  (e.currentTarget as HTMLElement | null)?.classList.remove('dragging');
  dragFromId.current = '';
  document
    .querySelectorAll('.query-tabs .q-tab.drag-over')
    .forEach((el) => el.classList.remove('drag-over'));
}

function onTabDragOver(e: DragEvent) {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  const el = e.currentTarget as HTMLElement | null;
  el?.classList.add('drag-over');
}

function onTabDragLeave(e: DragEvent) {
  (e.currentTarget as HTMLElement | null)?.classList.remove('drag-over');
}

function onTabDrop(e: DragEvent, toTab: QueryTab) {
  e.preventDefault();
  (e.currentTarget as HTMLElement | null)?.classList.remove('drag-over');
  const fromId =
    dragFromId.current || e.dataTransfer?.getData('text/plain') || '';
  if (!fromId || fromId === toTab.id) return;
  emit('reorder', fromId, toTab.id);
}

function onEndDrop(e: DragEvent) {
  e.preventDefault();
  const fromId =
    dragFromId.current || e.dataTransfer?.getData('text/plain') || '';
  if (!fromId) return;
  emit('reorder', fromId, null);
}

/**
 * 竖向滚轮转为横向滚动。页签已经完整放下时不拦截，避免挡住页面滚动。
 */
function onBarWheel(e: WheelEvent) {
  const el = barRef.value;
  if (!el || props.placement === 'left') return;
  if (el.scrollWidth <= el.clientWidth) return;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  if (e.deltaY === 0) return;
  e.preventDefault();
  el.scrollLeft += e.deltaY;
}

/** 标题被截断时才给出完整标签名；显示得下就不挂 tip。 */
function onTabMouseEnter(e: MouseEvent, tab: QueryTab) {
  const tabEl = e.currentTarget as HTMLElement | null;
  const titleEl = tabEl?.querySelector<HTMLElement>('.q-tab-title');
  if (!tabEl || !titleEl) return;
  const truncated = titleEl.scrollWidth - titleEl.clientWidth > 1;
  if (truncated) tabEl.setAttribute('title', tabTitle(tab));
  else tabEl.removeAttribute('title');
}

function onTabMouseLeave(e: MouseEvent) {
  (e.currentTarget as HTMLElement | null)?.removeAttribute('title');
}

/** 切换当前页签后滚进可视区，避免新开或点选后还要手动拖滚动条。 */
async function scrollActiveTabIntoView() {
  await nextTick();
  const active = barRef.value?.querySelector<HTMLElement>('.q-tab.active');
  active?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

function closeCtxMenu() {
  ctxMenu.visible = false;
  ctxMenu.tabId = '';
}

function onTabContextMenu(e: MouseEvent, tab: QueryTab) {
  e.preventDefault();
  e.stopPropagation();
  const pad = 8;
  const menuW = 220;
  const menuH = 120;
  let x = e.clientX;
  let y = e.clientY;
  if (x + menuW > window.innerWidth - pad) x = window.innerWidth - menuW - pad;
  if (y + menuH > window.innerHeight - pad) y = window.innerHeight - menuH - pad;
  ctxMenu.x = x;
  ctxMenu.y = y;
  ctxMenu.tabId = tab.id;
  ctxMenu.visible = true;
}

function onCloseCurrent() {
  const id = ctxMenu.tabId;
  closeCtxMenu();
  if (id) emit('close', id);
}

function onCloseAll() {
  closeCtxMenu();
  emit('close-all');
}

function onCloseOthers() {
  const id = ctxMenu.tabId;
  closeCtxMenu();
  if (id) emit('close-others', id);
}

function onDocMouseDown(e: MouseEvent) {
  if (!ctxMenu.visible) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest?.('.query-tabs-ctx-menu')) return;
  closeCtxMenu();
}

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown, true);
  // 整栏（含固定的 + 号）都能用滚轮横滑；passive: false 才能 preventDefault
  rootRef.value?.addEventListener('wheel', onBarWheel, { passive: false });
  void scrollActiveTabIntoView();
});
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown, true);
  rootRef.value?.removeEventListener('wheel', onBarWheel);
});

watch(
  () => [props.activeId, props.tabs.length, props.placement] as const,
  () => {
    void scrollActiveTabIntoView();
  },
);
</script>

<template>
  <div
    ref="rootRef"
    class="query-tabs"
    :class="[`placement-${placement}`]"
  >
    <div
      ref="barRef"
      class="query-tabs-scroll"
    >
      <div
        v-for="t in tabs"
        :key="t.id"
        class="q-tab"
        :class="{ active: t.id === activeId, dirty: isQueryTabDirty(t) }"
        draggable="true"
        @click="emit('change', t.id)"
        @mouseenter="onTabMouseEnter($event, t)"
        @mouseleave="onTabMouseLeave"
        @contextmenu="onTabContextMenu($event, t)"
        @dragstart="onTabDragStart($event, t)"
        @dragend="onTabDragEnd"
        @dragover="onTabDragOver"
        @dragleave="onTabDragLeave"
        @drop="onTabDrop($event, t)"
      >
        <span v-if="t.id === activeId" class="active-marker" aria-hidden="true" />
        <span class="q-tab-title">{{ tabTitle(t) }}</span>
        <button type="button" class="close" @click.stop="emit('close', t.id)">
          ×
        </button>
      </div>
    </div>
    <button
      type="button"
      class="add"
      @dragover.prevent
      @drop="onEndDrop"
      :disabled="tabs.length >= maxTabs"
      :title="$tr('新建查询')"
      @click="emit('add')"
    >
      +
    </button>

    <Teleport to="body">
      <div
        v-show="ctxMenu.visible"
        class="query-tabs-ctx-menu"
        :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }"
        @click.stop
        @contextmenu.prevent
      >
        <div class="item item-with-kbd" @click="onCloseCurrent">
          <span>{{ $tr('关闭当前') }}</span>
          <span class="kbd">Ctrl+Q</span>
        </div>
        <div class="item" @click="onCloseAll">{{ $tr('关闭所有') }}</div>
        <div class="item" @click="onCloseOthers">{{ $tr('关闭其他') }}</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.query-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  background: var(--el-fill-color-lighter);
  flex-shrink: 0;
  min-width: 0;
}
.placement-top {
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  width: 100%;
  padding: 4px 8px 2px;
  border-bottom: 1px solid var(--el-border-color);
}
.placement-left {
  flex-direction: column;
  align-items: stretch;
  width: 100%;
  height: 100%;
  padding: 6px 0;
  border-right: none;
}
.query-tabs-scroll {
  display: flex;
  align-items: stretch;
  gap: 2px;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
}
.placement-top .query-tabs-scroll {
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}
.placement-top .query-tabs-scroll::-webkit-scrollbar {
  height: 8px;
}
.placement-top .query-tabs-scroll::-webkit-scrollbar-thumb {
  background: var(--el-border-color);
  border-radius: 4px;
}
.placement-top .query-tabs-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.placement-left .query-tabs-scroll {
  flex-direction: column;
  overflow-y: auto;
}
.q-tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px 8px;
  font-size: var(--vc-ui-font-size, 13px);
  cursor: pointer;
  border: 1px solid transparent;
  white-space: nowrap;
  /* 禁止被挤窄，最短宽度按原先 5 字宽度的三分之二 */
  flex: 0 0 auto;
  color: var(--el-text-color-regular);
  transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}
.placement-top .q-tab {
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  /* 原最短宽度 calc(5em + 60px) 缩短三分之一，长标题再截断 */
  min-width: calc((5em + 60px) * 2 / 3);
  max-width: 16em;
}
.placement-left .q-tab {
  border-right: none;
  border-radius: 0 4px 4px 0;
  margin-right: 0;
  padding: 8px 10px 8px 12px;
}
.q-tab:hover:not(.active) {
  background: var(--el-fill-color);
}
.q-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  /* 标题最短宽度随页签一起缩短三分之一 */
  min-width: calc(5em * 2 / 3);
  flex: 1 1 auto;
}
.q-tab.dragging {
  opacity: 0.55;
}
.q-tab.drag-over {
  outline: 1px dashed var(--el-color-primary);
}
.q-tab {
  user-select: none;
}
/* 主题主色高亮当前查询页签 */
.q-tab.active {
  background: color-mix(in srgb, var(--el-color-primary) 16%, var(--el-bg-color));
  border-color: var(--el-color-primary-light-5);
  color: var(--el-color-primary);
  font-weight: 600;
  box-shadow: inset 0 -3px 0 0 var(--el-color-primary);
  z-index: 1;
}
.placement-left .q-tab.active {
  box-shadow: inset -3px 0 0 0 var(--el-color-primary);
  border-right-color: transparent;
}
.active-marker {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-color-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-primary) 28%, transparent);
}
.q-tab.dirty .q-tab-title {
  color: var(--el-color-warning);
}
.q-tab.active.dirty .q-tab-title {
  color: var(--el-color-warning);
}
.close,
.add {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}
.q-tab.active .close {
  color: var(--el-color-primary);
}
.add {
  padding: 4px 8px;
  font-size: 18px;
  flex: 0 0 auto;
  align-self: center;
}
.placement-left .add {
  margin-top: 4px;
}
.add:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>

<style>
.query-tabs-ctx-menu {
  position: fixed;
  z-index: 4000;
  min-width: 140px;
  padding: 4px 0;
  background: var(--el-bg-color-overlay);
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  box-shadow: var(--el-box-shadow-light);
  color: var(--el-text-color-primary);
  font-size: var(--vc-ui-font-size, 13px);
}
.query-tabs-ctx-menu .item {
  padding: 8px 14px;
  cursor: pointer;
  white-space: nowrap;
}
.query-tabs-ctx-menu .item-with-kbd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
}
.query-tabs-ctx-menu .kbd {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.query-tabs-ctx-menu .item:hover {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
</style>
