import { createApp, h, nextTick } from 'vue';
import ElementPlus, { ElMessageBox } from 'element-plus';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  redisConnections: vi.fn(),
  getRedisDatabases: vi.fn(),
  scanRedisKeys: vi.fn(),
  getRedisKey: vi.fn(),
  deleteRedisKey: vi.fn(),
  deleteRedisDirectory: vi.fn(),
  saveRedisConnection: vi.fn(),
  deleteRedisConnection: vi.fn(),
  testRedisConnection: vi.fn(),
  getRedisInfo: vi.fn(),
  saveRedisKey: vi.fn(),
  updateRedisKeyMeta: vi.fn(),
  executeRedisCommand: vi.fn(),
  listRedisGrants: vi.fn(),
  replaceRedisGrants: vi.fn(),
  searchRedisGrantCandidates: vi.fn(),
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({ back: vi.fn() }),
}));
vi.mock('@vben/common-ui', () => ({
  Page: { name: 'Page', template: '<div class="page-stub"><slot /></div>' },
}));
vi.mock('#/api/visual/redisConsole', () => api);
vi.mock('#/api/visual/vq', () => ({
  listMemberUserGroups: vi.fn().mockResolvedValue({ data: [] }),
}));
vi.mock('#/locales/ui-text', () => ({
  translateUiText: (text: string) => text,
}));

import RedisConsole from './index.vue';

/** 等待连接、库统计和键列表的异步加载结束。 */
async function flushUi() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function keyNode(label: string) {
  return [...document.querySelectorAll('.key-tree-node')].find((node) =>
    node.textContent?.includes(label),
  ) as HTMLElement | undefined;
}

/**
 * 右键键节点弹出删除菜单后，左键另一个键必须收起菜单。
 * 叶子点击会 stopPropagation，不能只依赖冒泡阶段的 document click。
 * @author yanch
 */
describe('Redis 键右键删除菜单', () => {
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    api.redisConnections.mockResolvedValue({
      data: [{
        id: 1,
        connectionName: '本地 Redis',
        mode: 'STANDALONE',
        hostName: '127.0.0.1',
        port: 6379,
        databaseCount: 16,
        writable: true,
        manageable: true,
        valueCharset: 'UTF-8',
        displayMode: 'TEXT',
      }],
    });
    api.getRedisDatabases.mockResolvedValue({
      data: [{ database: 0, keyCount: 2 }],
    });
    api.scanRedisKeys.mockResolvedValue({
      data: {
        keys: [
          { key: 'user:1', keyBase64: 'dXNlcjox', type: 'STRING', ttlSeconds: -1 },
          { key: 'user:2', keyBase64: 'dXNlcjoy', type: 'STRING', ttlSeconds: -1 },
        ],
      },
    });
    api.getRedisKey.mockImplementation(async (_id: number, _db: number, keyBase64: string) => ({
      data: {
        key: keyBase64 === 'dXNlcjoy' ? 'user:2' : 'user:1',
        keyBase64,
        type: 'STRING',
        ttlSeconds: -1,
        value: 'ok',
      },
    }));
  });

  afterEach(() => {
    unmount?.();
    document.body.innerHTML = '';
  });

  async function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({ render: () => h(RedisConsole) });
    app.use(ElementPlus);
    app.config.globalProperties.$tr = (text: unknown) => String(text);
    app.mount(host);
    unmount = () => app.unmount();
    await flushUi();
    await vi.waitFor(() => {
      expect(keyNode('user:1')).toBeTruthy();
      expect(keyNode('user:2')).toBeTruthy();
    });
  }

  it('左键其他键后删除菜单消失', async () => {
    await mount();
    keyNode('user:1')!.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 80,
    }));
    await nextTick();
    expect(document.querySelector('.key-menu')?.textContent).toContain('删除键');

    keyNode('user:2')!.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 48,
      clientY: 120,
    }));
    await nextTick();
    expect(document.querySelector('.key-menu')).toBeNull();
  });

  it('点击删除按钮仍能打开确认框', async () => {
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    api.deleteRedisKey.mockResolvedValue({ data: true });
    await mount();
    keyNode('user:1')!.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 80,
    }));
    await nextTick();
    const deleteButton = document.querySelector('.key-menu button') as HTMLButtonElement;
    expect(deleteButton?.textContent).toContain('删除键');
    deleteButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flushUi();
    expect(confirm).toHaveBeenCalled();
    expect(api.deleteRedisKey).toHaveBeenCalled();
    confirm.mockRestore();
  });
});
