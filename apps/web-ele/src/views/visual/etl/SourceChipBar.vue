<script setup lang="ts">
/**
 * 标题旁的数据源胶囊。
 * 默认只占一行，放不下的部分裁掉；点「展开」后在原位置向下铺开，盖住下方内容，不把工作区挤出视口。
 * @author yanch
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { EtlResource } from '#/api/visual/etl';

const props = defineProps<{
  resources: Array<[string, EtlResource]>;
}>();
const emit = defineEmits<{
  /** 点击某个数据源，或在还没有数据源时点击「添加数据源」。 */
  open: [];
}>();

const bar = ref<HTMLElement>();
/** 用来量一行能不能放下；展开时脱离文档流，不能拿它的宽度判断是否溢出。 */
const track = ref<HTMLElement>();
const row = ref<HTMLElement>();
const expanded = ref(false);
const overflow = ref(false);
let observer: ResizeObserver | undefined;

/**
 * 收起状态下，内容宽度比可视宽度多出 1px 以上才算放不下。
 * 1px 用来避开亚像素取整造成的误展开。
 */
function measure() {
  if (expanded.value) return;
  const el = row.value;
  // 数据源被清空时行节点会卸掉，这时不能沿用上一次的溢出结果。
  if (!el) {
    overflow.value = false;
    return;
  }
  // 宽度还没算出来时先不动，等轨道尺寸变化后再量，避免误显示展开按钮。
  if (el.clientWidth <= 0) return;
  overflow.value = el.scrollWidth > el.clientWidth + 1;
}

function onPointerDown(event: Event) {
  const target = event.target;
  if (target instanceof Node && bar.value?.contains(target)) return;
  collapse();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') collapse();
}

/** 等打开这次点击冒泡结束后再监听，避免同一次点击立刻把面板关掉。 */
function expand() {
  expanded.value = true;
  nextTick(() => {
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeydown);
  });
}

function collapse() {
  if (!expanded.value) return;
  expanded.value = false;
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('keydown', onKeydown);
  nextTick(() => measure());
}

function toggle() {
  if (expanded.value) collapse();
  else expand();
}

/** 打开数据源设置时顺手收起，避免面板还盖在弹窗后面。 */
function openSource() {
  collapse();
  emit('open');
}

watch(
  // 同时盯住数组本身和显示名：换一份列表，或只改别名，都要重新判断能不能排进一行。
  () =>
    [
      props.resources,
      props.resources
        .map(([key, source]) => `${key}\0${source.displayName || ''}`)
        .join('\n'),
    ] as const,
  () => measure(),
  { flush: 'post' },
);

onMounted(() => {
  measure();
  const target = track.value;
  if (!target || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(() => measure());
  observer.observe(target);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div ref="bar" class="source-chip-bar">
    <div v-if="resources.length" ref="track" class="source-chip-track">
      <div
        ref="row"
        class="source-chip-row"
        :class="{ expanded, 'is-overflow': overflow && !expanded }"
      >
        <button
          v-for="[key, source] in resources"
          :key="key"
          type="button"
          class="source-chip"
          :title="`${source.displayName} · ${source.instance || $tr('待绑定')}`"
          @click="openSource"
        >
          {{ source.displayName }}
        </button>
      </div>
    </div>
    <el-button
      v-if="overflow || expanded"
      class="source-chip-toggle"
      link
      type="primary"
      size="small"
      :aria-expanded="expanded"
      @click="toggle"
    >
      {{ expanded ? $tr('收起') : $tr('展开') }}
    </el-button>
    <el-button
      v-else-if="!resources.length"
      link
      type="primary"
      size="small"
      @click="openSource"
    >
      {{ $tr('添加数据源') }}
    </el-button>
  </div>
</template>

<style scoped>
.source-chip-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
}
.source-chip-track {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
}
.source-chip-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  min-width: 0;
  overflow: hidden;
  flex-wrap: nowrap;
}
/* 展开层相对轨道定位，高度不计入工具栏，因此不会把下方工作区顶出去。 */
.source-chip-row.expanded {
  position: absolute;
  z-index: 1;
  top: 0;
  left: 0;
  right: 0;
  width: auto;
  height: auto;
  max-height: 168px;
  overflow: auto;
  flex-wrap: wrap;
  align-content: flex-start;
  box-sizing: border-box;
  padding: 6px;
  background: var(--el-bg-color-overlay, var(--el-bg-color));
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
}
.source-chip-row.is-overflow {
  mask-image: linear-gradient(90deg, #000 calc(100% - 16px), transparent);
}
.source-chip {
  flex: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--el-border-color);
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}
.source-chip:hover {
  border-color: var(--el-color-primary-light-5);
  color: var(--el-color-primary);
}
.source-chip-toggle {
  flex: none;
}
</style>
