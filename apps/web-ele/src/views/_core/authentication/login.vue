<script lang="ts" setup>
import type { FormInstance, FormRules } from 'element-plus';

import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';

import {
  ElButton,
  ElCheckbox,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
} from 'element-plus';

import {
  getCaptchaEnabledApi,
  getPolicyByTypeApi,
  resetPasswordBySmsApi,
  sendForgotPasswordCodeApi,
} from '#/api';
import { useAuthStore } from '#/store';
import { branding, resolveAssetUrl } from '#/store/branding';

import SliderPuzzleCaptcha from './SliderPuzzleCaptcha.vue';

defineOptions({ name: 'Login' });

const PRIVACY_AGREED_CACHE_KEY = 'privacy_policy_agreed';

const authStore = useAuthStore();

type LoginType = 'admin' | 'member';

const formRef = ref<FormInstance>();
const forgotFormRef = ref<FormInstance>();
const loginType = ref<LoginType>('member');
const loading = ref(false);
const passwordVisible = ref(false);

const form = reactive({
  username: '',
  password: '',
  code: '',
  uuid: '',
});

const captchaEnabled = ref(true);
const captchaPassed = ref(false);
const captchaDialogVisible = ref(false);

const privacyAgreed = ref(false);
const policyDialogVisible = ref(false);
const policyLoading = ref(false);
const currentPolicy = ref<any>(null);

const forgotDialogVisible = ref(false);
const forgotSubmitting = ref(false);
const forgotSendCodeLoading = ref(false);
const forgotCountdown = ref(0);
const forgotForm = reactive({
  phoneNumber: '',
  code: '',
  newPassword: '',
  confirmPassword: '',
});

let forgotTimer: null | ReturnType<typeof setInterval> = null;

const rules = computed<FormRules>(() => ({
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, message: '密码不能少于6位', trigger: 'blur' },
  ],
}));

const forgotRules: FormRules = {
  phoneNumber: [
    { required: true, message: '请输入手机号', trigger: 'blur' },
    {
      pattern: /^1[3-9]\d{9}$/,
      message: '手机号格式不正确',
      trigger: 'blur',
    },
  ],
  code: [{ required: true, message: '请输入短信验证码', trigger: 'blur' }],
  newPassword: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, message: '密码至少6位', trigger: 'blur' },
  ],
  confirmPassword: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    {
      validator: (_r, value, callback) => {
        if (value !== forgotForm.newPassword) {
          callback(new Error('两次密码不一致'));
        } else {
          callback();
        }
      },
      trigger: 'blur',
    },
  ],
};

function readPrivacyAgreedCache() {
  try {
    return localStorage.getItem(PRIVACY_AGREED_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

function savePrivacyAgreedCache(agreed: boolean) {
  try {
    if (agreed) {
      localStorage.setItem(PRIVACY_AGREED_CACHE_KEY, '1');
    } else {
      localStorage.removeItem(PRIVACY_AGREED_CACHE_KEY);
    }
  } catch {
    // ignore
  }
}

function switchLoginType(type: LoginType) {
  loginType.value = type;
}

function resetCaptchaTicket() {
  captchaPassed.value = false;
  form.code = '';
  form.uuid = '';
}

async function handleCaptchaSuccess(payload: { ticket: string; uuid: string }) {
  form.uuid = payload.uuid;
  form.code = payload.ticket;
  captchaPassed.value = true;
  // 先让用户看到通过状态，再关弹窗并提交登录。
  await new Promise((resolve) => window.setTimeout(resolve, 280));
  captchaDialogVisible.value = false;
  await submitLogin();
}

function openCaptchaDialog() {
  resetCaptchaTicket();
  captchaDialogVisible.value = true;
}

function handleCaptchaDialogClosed() {
  if (!captchaPassed.value) {
    resetCaptchaTicket();
  }
}

async function loadCaptchaSwitch() {
  try {
    const data = await getCaptchaEnabledApi();
    captchaEnabled.value = data?.enabled !== false;
  } catch {
    captchaEnabled.value = true;
  }
}

async function handleLogin() {
  if (!privacyAgreed.value) {
    ElMessage.warning('请先阅读并同意隐私政策');
    return;
  }

  try {
    await formRef.value?.validateField(['username', 'password']);
  } catch {
    return;
  }

  if (captchaEnabled.value && !captchaPassed.value) {
    openCaptchaDialog();
    return;
  }

  await submitLogin();
}

async function submitLogin() {
  try {
    loading.value = true;
    savePrivacyAgreedCache(true);
    const payload = {
      username: form.username,
      password: form.password,
      code: form.code,
      uuid: form.uuid,
    };
    if (loginType.value === 'admin') {
      await authStore.authLogin(payload);
    } else {
      await authStore.memberLogin(payload);
    }
  } catch {
    // 登录失败后票据已作废，下次提交重新弹窗验证。
    resetCaptchaTicket();
  } finally {
    loading.value = false;
  }
}

async function showPolicyDialog(policyType: string) {
  try {
    policyLoading.value = true;
    policyDialogVisible.value = true;
    currentPolicy.value = await getPolicyByTypeApi(policyType);
  } catch {
    policyDialogVisible.value = false;
  } finally {
    policyLoading.value = false;
  }
}

async function handleSendForgotCode() {
  if (!/^1[3-9]\d{9}$/.test(forgotForm.phoneNumber)) {
    ElMessage.warning('请输入正确手机号');
    return;
  }
  try {
    forgotSendCodeLoading.value = true;
    await sendForgotPasswordCodeApi(forgotForm.phoneNumber);
    ElMessage.success('验证码已发送');
    forgotCountdown.value = 60;
    forgotTimer = setInterval(() => {
      forgotCountdown.value -= 1;
      if (forgotCountdown.value <= 0 && forgotTimer) {
        clearInterval(forgotTimer);
        forgotTimer = null;
      }
    }, 1000);
  } finally {
    forgotSendCodeLoading.value = false;
  }
}

async function handleForgotSubmit() {
  try {
    await forgotFormRef.value?.validate();
  } catch {
    return;
  }
  try {
    forgotSubmitting.value = true;
    await resetPasswordBySmsApi({
      phoneNumber: forgotForm.phoneNumber,
      code: forgotForm.code,
      newPassword: forgotForm.newPassword,
    });
    ElMessage.success('密码重置成功，请登录');
    forgotDialogVisible.value = false;
  } finally {
    forgotSubmitting.value = false;
  }
}

onMounted(() => {
  privacyAgreed.value = readPrivacyAgreedCache();
  void loadCaptchaSwitch();
});

onBeforeUnmount(() => {
  if (forgotTimer) clearInterval(forgotTimer);
});
</script>

<template>
  <div class="lemon-login">
    <div class="lemon-login__card">
      <div class="lemon-login__mobile-brand">
        <img
          v-if="branding.logo"
          alt="logo"
          class="lemon-login__mobile-logo"
          :src="resolveAssetUrl(branding.logo)"
        />
        <strong>{{ branding.accountMark || 'lemonDbClient' }}</strong>
      </div>
      <p class="lemon-login__hello">{{ $tr(branding.welcome || '欢迎回来') }}</p>
      <h1 class="lemon-login__title">{{ $tr('登录数据工作台') }}</h1>
      <p class="lemon-login__hint">
        {{ $tr(loginType === 'admin' ? '管理员账号进入系统配置' : '会员账号进入查询与智能体') }}
      </p>

      <div class="lemon-login__tabs" role="tablist">
        <button
          type="button"
          :class="{ active: loginType === 'member' }"
          @click="switchLoginType('member')"
        >
          {{ $tr('会员') }}
        </button>
        <button
          type="button"
          :class="{ active: loginType === 'admin' }"
          @click="switchLoginType('admin')"
        >
          {{ $tr('管理员') }}
        </button>
      </div>

      <ElForm
        ref="formRef"
        :model="form"
        :rules="rules"
        size="large"
        @keyup.enter="handleLogin"
      >
        <ElFormItem prop="username">
          <ElInput
            v-model.trim="form.username"
            :placeholder="$tr('请输入用户名')"
            clearable
          />
        </ElFormItem>
        <ElFormItem prop="password">
          <ElInput
            v-model.trim="form.password"
            :type="passwordVisible ? 'text' : 'password'"
            :placeholder="$tr('请输入密码')"
            clearable
            show-password
          />
        </ElFormItem>
        <div
          v-if="loginType === 'member'"
          class="lemon-login__extra"
        >
          <ElButton type="primary" link @click="forgotDialogVisible = true">
            {{ $tr('忘记密码？') }}
          </ElButton>
        </div>

        <div class="privacy">
          <ElCheckbox v-model="privacyAgreed">
            {{ $tr('我已阅读并同意') }}
            <a @click.prevent="showPolicyDialog('privacy_policy')">{{ $tr('隐私政策') }}</a>
            {{ $tr('与') }}
            <a @click.prevent="showPolicyDialog('user_agreement')">{{ $tr('用户协议') }}</a>
          </ElCheckbox>
        </div>

        <ElButton
          type="primary"
          class="submit"
          :loading="loading || authStore.loginLoading"
          @click="handleLogin"
        >
          {{ $tr('进入工作台') }}
        </ElButton>
      </ElForm>
    </div>

    <ElDialog
      v-model="captchaDialogVisible"
      :title="$tr('安全验证')"
      width="368px"
      align-center
      append-to-body
      destroy-on-close
      :close-on-click-modal="false"
      @closed="handleCaptchaDialogClosed"
    >
      <div class="captcha-dialog-body">
        <SliderPuzzleCaptcha
          @reset="resetCaptchaTicket"
          @success="handleCaptchaSuccess"
        />
      </div>
    </ElDialog>

    <ElDialog
      v-model="policyDialogVisible"
      :title="currentPolicy?.title || '政策'"
      width="640px"
    >
      <div v-loading="policyLoading" class="policy-content" v-html="currentPolicy?.content || ''"></div>
    </ElDialog>

    <ElDialog
      v-model="forgotDialogVisible"
      :title="$tr('找回密码')"
      width="420px"
      destroy-on-close
    >
      <ElForm
        ref="forgotFormRef"
        :model="forgotForm"
        :rules="forgotRules"
        label-position="top"
      >
        <ElFormItem :label="$tr('手机号')" prop="phoneNumber">
          <ElInput v-model.trim="forgotForm.phoneNumber" maxlength="11" />
        </ElFormItem>
        <ElFormItem :label="$tr('验证码')" prop="code">
          <div class="sms-row">
            <ElInput v-model.trim="forgotForm.code" maxlength="6" />
            <ElButton
              :disabled="forgotCountdown > 0"
              :loading="forgotSendCodeLoading"
              @click="handleSendForgotCode"
            >
              {{
                forgotCountdown > 0
                  ? `${forgotCountdown}s`
                  : $tr('获取验证码')
              }}
            </ElButton>
          </div>
        </ElFormItem>
        <ElFormItem :label="$tr('新密码')" prop="newPassword">
          <ElInput
            v-model.trim="forgotForm.newPassword"
            type="password"
            show-password
          />
        </ElFormItem>
        <ElFormItem :label="$tr('确认密码')" prop="confirmPassword">
          <ElInput
            v-model.trim="forgotForm.confirmPassword"
            type="password"
            show-password
          />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="forgotDialogVisible = false">{{ $tr('取消') }}</ElButton>
        <ElButton
          type="primary"
          :loading="forgotSubmitting"
          @click="handleForgotSubmit"
        >
          {{ $tr('重置密码') }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.lemon-login {
  width: 100%;
  max-width: 400px;
}

.lemon-login__mobile-brand {
  display: none;
  gap: 8px;
  align-items: center;
  margin-bottom: 18px;
  font-size: 16px;
}

.lemon-login__mobile-logo {
  width: 28px;
  height: 28px;
}

@media (max-width: 959px) {
  .lemon-login__mobile-brand {
    display: flex;
  }
}

.lemon-login__hello {
  margin: 0 0 6px;
  font-size: 13px;
  color: hsl(var(--muted-foreground));
}

.lemon-login__title {
  margin: 0;
  font-size: 26px;
  font-weight: 680;
  letter-spacing: -0.02em;
}

.lemon-login__hint {
  margin: 8px 0 22px;
  font-size: 13px;
  color: hsl(var(--muted-foreground));
}

.lemon-login__tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 4px;
  margin-bottom: 18px;
  background: hsl(var(--muted));
  border-radius: 12px;
}

.lemon-login__tabs button {
  height: 36px;
  font-size: 14px;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 9px;
}

.lemon-login__tabs button.active {
  font-weight: 650;
  color: #1a1400;
  background: #f2c14e;
  box-shadow: 0 4px 12px rgb(242 193 78 / 28%);
}

.sms-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.captcha-dialog-body {
  display: flex;
  justify-content: center;
  padding: 4px 0 8px;
}

.lemon-login__extra {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
}

.privacy {
  margin: 4px 0 16px;
  font-size: 13px;
}

.privacy a {
  color: hsl(var(--primary));
  cursor: pointer;
}

.submit {
  width: 100%;
  height: 42px;
  font-weight: 650;
}

.policy-content {
  max-height: 60vh;
  overflow: auto;
  line-height: 1.7;
}
</style>
