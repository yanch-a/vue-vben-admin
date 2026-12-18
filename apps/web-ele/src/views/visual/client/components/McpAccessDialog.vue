<script lang="ts" setup>
/**
 * 申请 MCP AppKey，并让管理员开关 INSERT / 更新删除 / DDL。
 * 明文密钥只在申请成功时出现一次。
 *
 * @author yanch
 */
import { computed, reactive, ref, watch } from 'vue';

import { ElMessage, ElMessageBox } from 'element-plus';

import {
  applyMcpAppKey,
  buildMcpEndpoint,
  getMcpPolicy,
  listMcpAppKeys,
  revokeMcpAppKey,
  saveMcpPolicy,
} from '#/api/visual/mcp';
import { baseURL } from '#/config';

const visible = defineModel<boolean>({ default: false });

const loading = ref(false);
const keys = ref<any[]>([]);
const freshKey = ref('');
const endpoint = computed(() =>
  buildMcpEndpoint(typeof window === 'undefined' ? '' : window.location.origin, baseURL),
);
const form = reactive({ name: '', expireDays: '' });
const policy = reactive({
  enabled: true,
  allowInsert: false,
  allowUpdateDelete: false,
  allowDdl: false,
  maxRows: 200,
  canManagePolicy: false,
});

watch(visible, (open) => {
  if (open) {
    freshKey.value = '';
    void load();
  }
});

async function load() {
  loading.value = true;
  try {
    const [keyRes, policyRes]: any[] = await Promise.all([
      listMcpAppKeys(),
      getMcpPolicy(),
    ]);
    keys.value = keyRes?.data || [];
    Object.assign(policy, policyRes?.data || {});
  } finally {
    loading.value = false;
  }
}

async function applyKey() {
  const name = form.name.trim();
  if (!name) {
    ElMessage.warning('请填写密钥名称');
    return;
  }
  const expireDays = form.expireDays.trim() ? Number(form.expireDays) : undefined;
  if (expireDays != null && (!Number.isFinite(expireDays) || expireDays <= 0)) {
    ElMessage.warning('有效天数请填写正整数，留空表示不过期');
    return;
  }
  const res: any = await applyMcpAppKey({ name, expireDays });
  freshKey.value = res?.data?.appKey || '';
  form.name = '';
  form.expireDays = '';
  ElMessage.success('AppKey 已生成，请立即复制。关闭后无法再查看明文');
  await load();
}

async function revoke(row: any) {
  try {
    await ElMessageBox.confirm(
      `停用「${row.name}」后，使用这把密钥的模型工具会立即无法访问。`,
      '停用 AppKey',
      { type: 'warning' },
    );
  } catch {
    return;
  }
  await revokeMcpAppKey(row.id);
  if (freshKey.value && String(freshKey.value).startsWith(row.keyPrefix || '---')) {
    freshKey.value = '';
  }
  ElMessage.success('已停用');
  await load();
}

async function savePolicy() {
  await saveMcpPolicy({
    enabled: policy.enabled,
    allowInsert: policy.allowInsert,
    allowUpdateDelete: policy.allowUpdateDelete,
    allowDdl: policy.allowDdl,
    maxRows: Number(policy.maxRows) || 200,
  });
  ElMessage.success('MCP 策略已保存');
  await load();
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制');
  } catch {
    ElMessage.warning('复制失败，请手动选择文本');
  }
}

function statusText(row: any) {
  if (Number(row.status) !== 1) return '已停用';
  if (row.expireTime && new Date(row.expireTime).getTime() < Date.now()) return '已过期';
  return '有效';
}
</script>

<template>
  <ElDialog v-model="visible" :title="$tr('MCP 接入')" width="760px" append-to-body>
    <div v-loading="loading" class="mcp-access">
      <p class="hint">
        {{ $tr('每个用户都可以申请 AppKey。模型工具用这把密钥调用时，权限与你在客户端中的权限相同。没有权限的库、表和 ETL 不会返回，也不能执行。可用 create_connection 新建属于你的数据库连接并拿回 connectionId，再用 query_sql 只读查数。') }}
      </p>
      <div class="endpoint">
        <span>{{ $tr('MCP 地址') }}</span>
        <ElInput :model-value="endpoint" readonly />
        <ElButton @click="copyText(endpoint)">{{ $tr('复制') }}</ElButton>
      </div>
      <p class="hint">
        {{ $tr('模型工具如果不在这台浏览器里，请把地址改成它能访问到的数据库服务，例如 http://服务器:7806/lmdb/mcp。请求头使用 Authorization: Bearer AppKey。') }}
      </p>

      <ElAlert
        v-if="freshKey"
        type="warning"
        :closable="false"
        show-icon
        class="fresh"
        :title="$tr('这是唯一一次显示明文 AppKey，请立即复制保存')"
      >
        <div class="fresh-key">
          <code>{{ freshKey }}</code>
          <ElButton size="small" type="primary" @click="copyText(freshKey)">{{ $tr('复制密钥') }}</ElButton>
        </div>
      </ElAlert>

      <div class="apply">
        <ElInput v-model="form.name" maxlength="64" :placeholder="$tr('密钥名称，例如 Cursor')" />
        <ElInput v-model="form.expireDays" :placeholder="$tr('有效天数，可空')" />
        <ElButton type="primary" @click="applyKey">{{ $tr('申请 AppKey') }}</ElButton>
      </div>

      <ElTable :data="keys" size="small" :empty-text="$tr('还没有 AppKey')">
        <ElTableColumn prop="name" :label="$tr('名称')" min-width="120" />
        <ElTableColumn prop="keyPrefix" :label="$tr('前缀')" width="140" />
        <ElTableColumn :label="$tr('状态')" width="90">
          <template #default="{ row }">{{ $tr(statusText(row)) }}</template>
        </ElTableColumn>
        <ElTableColumn prop="expireTime" :label="$tr('过期时间')" min-width="160" />
        <ElTableColumn prop="lastUsedAt" :label="$tr('最近使用')" min-width="160" />
        <ElTableColumn :label="$tr('操作')" width="90">
          <template #default="{ row }">
            <ElButton
              v-if="Number(row.status) === 1"
              link
              type="danger"
              @click="revoke(row)"
            >
              {{ $tr('停用') }}
            </ElButton>
          </template>
        </ElTableColumn>
      </ElTable>

      <div class="policy">
        <h4>{{ $tr('敏感操作') }}</h4>
        <p class="hint">
          {{ $tr('默认不允许 INSERT、UPDATE、DELETE 和 DDL（大模型想改数必须由管理员在此打开对应开关，且你对该库本身有写权限）。新建连接 create_connection 不受这些写入开关限制，但演示模式下仍会拦截。写入语句也可在客户端里手动执行。') }}
        </p>
        <template v-if="policy.canManagePolicy">
          <div class="switches">
            <span>{{ $tr('启用 MCP') }}</span>
            <ElSwitch v-model="policy.enabled" />
            <span>{{ $tr('允许插入') }}</span>
            <ElSwitch v-model="policy.allowInsert" />
            <span>{{ $tr('允许更新删除') }}</span>
            <ElSwitch v-model="policy.allowUpdateDelete" />
            <span>{{ $tr('允许 DDL') }}</span>
            <ElSwitch v-model="policy.allowDdl" />
          </div>
          <div class="rows">
            <span>{{ $tr('单次最多行数') }}</span>
            <ElInputNumber v-model="policy.maxRows" :min="1" :max="2000" />
            <ElButton type="primary" @click="savePolicy">{{ $tr('保存策略') }}</ElButton>
          </div>
        </template>
        <p v-else class="hint">
          {{
            policy.allowInsert || policy.allowUpdateDelete || policy.allowDdl
              ? $tr('管理员已放开部分写入。你自己没有写权限的库仍然不能执行。')
              : $tr('当前策略为只读。写入开关只有管理员可以修改。')
          }}
        </p>
      </div>
    </div>
  </ElDialog>
</template>

<style scoped>
.mcp-access {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.hint {
  margin: 0;
  color: var(--el-text-color-secondary);
  line-height: 1.5;
}
.endpoint,
.apply,
.switches,
.rows {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.endpoint .el-input,
.apply .el-input {
  flex: 1;
  min-width: 180px;
}
.fresh-key {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}
.fresh-key code {
  flex: 1;
  word-break: break-all;
}
.policy h4 {
  margin: 0 0 6px;
}
</style>
