<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import { ElMessage } from 'element-plus';

import { checkSliderCaptchaApi, getSliderCaptchaApi } from '#/api';

defineOptions({ name: 'SliderPuzzleCaptcha' });

const emit = defineEmits<{
  reset: [];
  success: [payload: { ticket: string; uuid: string }];
}>();

const loading = ref(false);
const checking = ref(false);
const passed = ref(false);
const failed = ref(false);
const uuid = ref('');
const bg = ref('');
const piece = ref('');
const canvasWidth = ref(320);
const canvasHeight = ref(160);
const offsetX = ref(0);
const dragging = ref(false);
const startClientX = ref(0);
const startOffset = ref(0);
const startTime = ref(0);

const pieceStyle = computed(() => ({
  transform: `translateX(${offsetX.value}px)`,
}));

const handleStyle = computed(() => ({
  transform: `translateX(${offsetX.value}px)`,
}));

const fillStyle = computed(() => ({
  width: `${Math.max(offsetX.value + 22, 22)}px`,
}));

const statusText = computed(() => {
  if (passed.value) return '验证通过';
  if (failed.value) return '验证失败，请重试';
  if (loading.value) return '拼图加载中';
  return '拖动滑块完成拼图';
});

function maxOffset() {
  return Math.max(canvasWidth.value - 44, 0);
}

async function loadPuzzle() {
  loading.value = true;
  passed.value = false;
  failed.value = false;
  offsetX.value = 0;
  emit('reset');
  try {
    const data = await getSliderCaptchaApi();
    uuid.value = data.uuid;
    bg.value = data.bg ? `data:image/png;base64,${data.bg}` : '';
    piece.value = data.piece ? `data:image/png;base64,${data.piece}` : '';
    canvasWidth.value = data.width || 320;
    canvasHeight.value = data.height || 160;
  } catch {
    bg.value = '';
    piece.value = '';
    ElMessage.error('验证码加载失败，请点击刷新');
  } finally {
    loading.value = false;
  }
}

function clientXOf(event: MouseEvent | TouchEvent) {
  if ('touches' in event) {
    return event.touches[0]?.clientX ?? event.changedTouches[0]?.clientX ?? 0;
  }
  return event.clientX;
}

function onDragStart(event: MouseEvent | TouchEvent) {
  if (passed.value || loading.value || checking.value || !bg.value) {
    return;
  }
  event.preventDefault();
  dragging.value = true;
  failed.value = false;
  startClientX.value = clientXOf(event);
  startOffset.value = offsetX.value;
  startTime.value = Date.now();
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onDragEnd);
  window.addEventListener('touchmove', onDragMove, { passive: false });
  window.addEventListener('touchend', onDragEnd);
}

function onDragMove(event: MouseEvent | TouchEvent) {
  if (!dragging.value) {
    return;
  }
  event.preventDefault();
  const next = startOffset.value + clientXOf(event) - startClientX.value;
  offsetX.value = Math.min(maxOffset(), Math.max(0, next));
}

async function onDragEnd() {
  if (!dragging.value) {
    return;
  }
  dragging.value = false;
  removeDragListeners();
  checking.value = true;
  try {
    const data = await checkSliderCaptchaApi({
      uuid: uuid.value,
      x: Math.round(offsetX.value),
      durationMs: Date.now() - startTime.value,
    });
    passed.value = true;
    emit('success', { ticket: data.ticket, uuid: uuid.value });
  } catch {
    failed.value = true;
    emit('reset');
    window.setTimeout(() => {
      void loadPuzzle();
    }, 450);
  } finally {
    checking.value = false;
  }
}

function removeDragListeners() {
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
  window.removeEventListener('touchmove', onDragMove);
  window.removeEventListener('touchend', onDragEnd);
}

onMounted(() => {
  void loadPuzzle();
});

onBeforeUnmount(() => {
  removeDragListeners();
});

defineExpose({ reload: loadPuzzle });
</script>

<template>
  <div class="slider-puzzle" :class="{ passed, failed }">
    <div
      class="slider-puzzle__stage"
      :style="{ width: `${canvasWidth}px`, height: `${canvasHeight}px` }"
    >
      <img v-if="bg" class="slider-puzzle__bg" :src="bg" alt="拼图背景" />
      <img
        v-if="piece"
        class="slider-puzzle__piece"
        :src="piece"
        alt="拼图滑块"
        :style="pieceStyle"
      />
      <button
        type="button"
        class="slider-puzzle__refresh"
        title="刷新拼图"
        :disabled="loading || checking"
        @click="loadPuzzle"
      >
        刷新
      </button>
    </div>
    <div
      class="slider-puzzle__track"
      :style="{ width: `${canvasWidth}px` }"
    >
      <div class="slider-puzzle__fill" :style="fillStyle"></div>
      <span class="slider-puzzle__text">{{ statusText }}</span>
      <button
        type="button"
        class="slider-puzzle__handle"
        :style="handleStyle"
        :disabled="passed || loading || checking"
        @mousedown="onDragStart"
        @touchstart="onDragStart"
      >
        {{ passed ? '✓' : '≫' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.slider-puzzle {
  width: 100%;
}

.slider-puzzle__stage {
  position: relative;
  overflow: hidden;
  background: hsl(var(--muted));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
}

.slider-puzzle__bg,
.slider-puzzle__piece {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  user-select: none;
}

.slider-puzzle__refresh {
  position: absolute;
  top: 8px;
  right: 8px;
  height: 24px;
  padding: 0 8px;
  font-size: 12px;
  color: #fff;
  cursor: pointer;
  background: rgb(8 16 28 / 55%);
  border: 0;
  border-radius: 999px;
}

.slider-puzzle__track {
  position: relative;
  height: 40px;
  margin-top: 10px;
  overflow: hidden;
  background: hsl(var(--muted));
  border: 1px solid hsl(var(--border));
  border-radius: 999px;
}

.slider-puzzle__fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: rgb(242 193 78 / 28%);
}

.slider-puzzle__text {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: hsl(var(--muted-foreground));
  pointer-events: none;
}

.slider-puzzle__handle {
  position: absolute;
  top: 3px;
  left: 3px;
  z-index: 1;
  width: 34px;
  height: 34px;
  font-size: 16px;
  color: #1a1400;
  cursor: grab;
  background: #f2c14e;
  border: 0;
  border-radius: 50%;
  box-shadow: 0 4px 10px rgb(242 193 78 / 28%);
}

.slider-puzzle.passed .slider-puzzle__handle {
  color: #fff;
  cursor: default;
  background: #3aa76d;
}

.slider-puzzle.failed .slider-puzzle__track {
  border-color: #d16b6b;
}

.slider-puzzle__handle:disabled {
  cursor: default;
}
</style>
