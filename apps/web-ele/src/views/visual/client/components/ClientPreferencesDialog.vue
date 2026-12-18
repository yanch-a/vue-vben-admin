<script lang="ts" setup>
/**
 * 客户端偏好设置
 * @author yanch
 */
import type { QueryTabsPlacement } from '../composables/useClientPreferences';
import { useClientPreferences } from '../composables/useClientPreferences';

defineOptions({ name: 'ClientPreferencesDialog' });

const visible = defineModel<boolean>({ default: false });

const props = defineProps<{
  queryTabsPlacement: QueryTabsPlacement;
}>();

const emit = defineEmits<{
  'update:queryTabsPlacement': [QueryTabsPlacement];
}>();

const {
  sqlEditorFontSize,
  uiFontSize,
  aiChatFontSize,
  hideTableComments,
  compactConnectionTitle,
  hideResultFilterAndFreeze,
  SQL_FONT_MIN,
  SQL_FONT_MAX,
  UI_FONT_MIN,
  UI_FONT_MAX,
  AI_FONT_MIN,
  AI_FONT_MAX,
} = useClientPreferences();
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="$tr('偏好设置')"
    width="560px"
    destroy-on-close
    append-to-body
  >
    <ElForm label-width="130px">
      <ElFormItem :label="$tr('查询页签位置')">
        <ElRadioGroup
          :model-value="props.queryTabsPlacement"
          @update:model-value="
            (v: string | number | boolean | undefined) =>
              emit(
                'update:queryTabsPlacement',
                v === 'left' ? 'left' : 'top',
              )
          "
        >
          <ElRadio value="top">{{ $tr('上方（默认）') }}</ElRadio>
          <ElRadio value="left">{{ $tr('左侧竖排') }}</ElRadio>
        </ElRadioGroup>
      </ElFormItem>
      <ElFormItem :label="$tr('SQL 编辑器字号')">
        <div class="font-size-row">
          <ElSlider
            v-model="sqlEditorFontSize"
            :min="SQL_FONT_MIN"
            :max="SQL_FONT_MAX"
            :step="1"
            class="font-size-slider"
          />
          <ElInputNumber
            v-model="sqlEditorFontSize"
            :min="SQL_FONT_MIN"
            :max="SQL_FONT_MAX"
            :step="1"
            controls-position="right"
            class="font-size-input"
          />
          <span class="font-size-unit">px</span>
        </div>
        <div class="font-size-hint">{{ $tr('仅作用于查询区 Monaco SQL 编辑器') }}</div>
      </ElFormItem>
      <ElFormItem :label="$tr('界面字号')">
        <div class="font-size-row">
          <ElSlider
            v-model="uiFontSize"
            :min="UI_FONT_MIN"
            :max="UI_FONT_MAX"
            :step="1"
            class="font-size-slider"
          />
          <ElInputNumber
            v-model="uiFontSize"
            :min="UI_FONT_MIN"
            :max="UI_FONT_MAX"
            :step="1"
            controls-position="right"
            class="font-size-input"
          />
          <span class="font-size-unit">px</span>
        </div>
        <div class="font-size-hint">
          {{ $tr('工具栏、对象树、页签、结果区、弹窗等；不含右上角框架「全局字号」') }}
        </div>
      </ElFormItem>
      <ElFormItem :label="$tr('AI 对话字号')">
        <div class="font-size-row">
          <ElSlider
            v-model="aiChatFontSize"
            :min="AI_FONT_MIN"
            :max="AI_FONT_MAX"
            :step="1"
            class="font-size-slider"
          />
          <ElInputNumber
            v-model="aiChatFontSize"
            :min="AI_FONT_MIN"
            :max="AI_FONT_MAX"
            :step="1"
            controls-position="right"
            class="font-size-input"
          />
          <span class="font-size-unit">px</span>
        </div>
        <div class="font-size-hint">{{ $tr('AI 助手浮窗消息、输入区、SQL 卡片与任务栏') }}</div>
      </ElFormItem>
      <ElFormItem :label="$tr('连接页签')">
        <ElCheckbox v-model="compactConnectionTitle">{{ $tr('精简链接标题') }}</ElCheckbox>
        <div class="font-size-hint">
          {{ $tr('勾选后连接栏只显示连接名称。环境用页签左上角的小标记表示，不占用标题位置，悬停仍可看到环境、类型和主机') }}
        </div>
      </ElFormItem>
      <ElFormItem :label="$tr('结果表')">
        <ElCheckbox v-model="hideResultFilterAndFreeze">{{ $tr('隐藏冻结和筛选') }}</ElCheckbox>
        <div class="font-size-hint">
          {{ $tr('勾选后结果表不显示列筛选和冻结。已经填写的筛选和冻结会去掉，排序仍可点击列名切换') }}
        </div>
      </ElFormItem>
      <ElFormItem :label="$tr('对象树')">
        <ElCheckbox v-model="hideTableComments">{{ $tr('隐藏表备注') }}</ElCheckbox>
        <div class="font-size-hint">
          {{ $tr('默认显示「表名 (注释)」。勾选后左侧表列表只显示表名，不再带括号和备注') }}
        </div>
      </ElFormItem>
    </ElForm>
    <template #footer>
      <ElButton type="primary" @click="visible = false">{{ $tr('确定') }}</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.font-size-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}

.font-size-slider {
  flex: 1;
  margin-right: 4px;
}

.font-size-input {
  width: 110px;
}

.font-size-unit {
  color: var(--el-text-color-secondary);
  font-size: var(--vc-ui-font-size, 13px);
}

.font-size-hint {
  margin-top: 4px;
  line-height: 1.4;
  color: var(--el-text-color-secondary);
  font-size: var(--vc-ui-font-size-sm, 12px);
}
</style>
