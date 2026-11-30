import { createApp, nextTick } from 'vue';
import ElementPlus from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SqlDumpDialog from './SqlDumpDialog.vue';

const api = vi.hoisted(() => ({
  export: vi.fn(),
  download: vi.fn(),
  start: vi.fn(),
  started: vi.fn(),
  views: vi.fn(async () => [{ objectName: 'v_report' }]),
  procedures: vi.fn(async () => [{ objectName: 'p_cleanup' }]),
  functions: vi.fn(async () => [{ objectName: 'fn_total' }]),
  events: vi.fn(async () => [{ objectName: 'ev_nightly' }]),
  triggers: vi.fn(async () => [{ objectName: 'trg_ai' }]),
}));
vi.mock('#/api/visual/dbBackup', () => ({ startDbBackup: api.start }));
vi.mock('#/api/visual/database', () => ({
  getTables: async () => [{ tableName: 'parent' }, { tableName: 'child' }],
  getViews: api.views,
  getProcedures: api.procedures,
  getFunctions: api.functions,
  getEvents: api.events,
  getTriggers: api.triggers,
  exportSqlDump: api.export,
}));
vi.mock('#/utils/blobDownload', () => ({
  unwrapFileBlob: () => new Blob(['CREATE TABLE t(id INT);']),
  readBlobErrorMessage: async () => null,
  downloadBlobAsFile: api.download,
}));

/** 通过真实表单控件检查引擎选择、纯净选项和默认全量导出。 @author yanch */
describe('数据库导出选项', () => {
  let unmount: (() => void) | undefined;
  afterEach(() => { unmount?.(); document.body.innerHTML = ''; vi.clearAllMocks(); });

  /** 首次打开即加载表清单，使用真实 Element Plus 控件和用户事件。 */
  async function mount(preselectedTables: string[] = [], background = false) {
    api.export.mockResolvedValue({});
    const host = document.createElement('div'); document.body.append(host);
    const app = createApp(SqlDumpDialog, { modelValue: true, dbConfigId: 1, instanceName: 'source', dbType: 'MY_SQL', preselectedTables, background, onStarted: api.started });
    app.use(ElementPlus); app.config.globalProperties.$tr = (text: unknown) => String(text);
    app.mount(host); unmount = () => app.unmount();
    for (let i = 0; i < 8; i += 1) {
      await nextTick();
      await Promise.resolve();
    }
  }

  /** 点击标签内的原生控件，触发 v-model 而不直接修改组件内部状态。 */
  async function choose(label: string) {
    const item = [...document.querySelectorAll('label')].find((element) => element.textContent?.includes(label));
    expect(item).toBeDefined(); item!.querySelector<HTMLInputElement>('input')!.click();
    await nextTick();
  }

  async function toggleGroup(title: string) {
    const item = [...document.querySelectorAll('.obj-group-head label')].find((element) =>
      (element.textContent || '').includes(title),
    );
    expect(item).toBeDefined();
    item!.querySelector<HTMLInputElement>('input')!.click();
    await nextTick();
  }

  /** 从页脚发起导出并等待下载 Promise。 */
  async function submit() {
    const button = [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === '导出');
    expect(button).toBeDefined(); button!.click(); await nextTick(); await nextTick();
  }

  it('Java 默认导出全部行，不包含源库切换命令', async () => {
    await mount(); await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({ engine: 'jdbc', maxRows: 0, includeUseDatabase: false, tableNames: ['parent', 'child'] }));
    expect(api.download).toHaveBeenCalled();
  });

  it('用户可显式选择客户端，纯净模式切回 Java 并清除冲突选项', async () => {
    await mount(); await choose('官方客户端'); await submit();
    expect(api.export).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'native', pureSql: false }));
    await choose('纯净 SQL'); await submit();
    expect(api.export).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'jdbc', pureSql: true, includeDrop: false, foreignKeyChecks0: false, includeVersionInfo: false }));
  });

  it('单表入口只导出指定表，无法匹配时不会误导出全库', async () => {
    await mount(['child']); await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({ tableNames: ['child'] }));
    unmount?.(); await mount(['missing']); await submit();
    expect(api.export).toHaveBeenCalledTimes(1);
  });

  it('库级导出提交后台任务并交给进度面板，不阻塞等待整个文件', async () => {
    api.start.mockResolvedValue({ taskId: 'export123', status: 'PENDING' });
    await mount([], true); await choose('纯净 SQL'); await submit();
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ engine: 'jdbc', instanceName: 'source',
      options: expect.objectContaining({ pureSql: true, maxRows: 0, tableNames: ['parent', 'child'], fileName: 'source_dump.sql' }) }));
    expect(api.started).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'export123' }));
    expect(api.export).not.toHaveBeenCalled(); expect(api.download).not.toHaveBeenCalled();
  });

  it('库级标准导出明确包含附属对象，选择部分表后不会扩大范围', async () => {
    api.start.mockResolvedValue({ taskId: 'scope123', status: 'PENDING' });
    await mount([], true); await submit();
    expect(api.start).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ includeDatabaseObjects: true }),
    }));
    await choose('parent'); await submit();
    expect(api.start).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ includeDatabaseObjects: false, tableNames: ['child'] }),
    }));
  });

  it('目录全选控件可清空和重新勾选，提交列表不包含目录本身', async () => {
    await mount(); await toggleGroup('表'); await submit();
    expect(api.export).not.toHaveBeenCalled();
    await toggleGroup('表'); await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({ tableNames: ['parent', 'child'] }));
  });

  it('官方客户端按类型分组列出视图和程序对象，子项相对分组标题缩进并可折叠', async () => {
    await mount();
    expect(document.body.textContent).not.toContain('v_report');
    await choose('官方客户端');
    await nextTick();
    expect(document.body.textContent).toContain('视图');
    expect(document.body.textContent).toContain('存储过程');
    expect(document.body.textContent).toContain('函数');
    expect(document.body.textContent).toContain('事件');
    expect(document.body.textContent).toContain('触发器');
    const views = [...document.querySelectorAll('.obj-group')].find((group) =>
      group.querySelector('.obj-group-head')?.textContent?.includes('视图'),
    ) as HTMLElement;
    expect(views).toBeTruthy();
    const children = views.querySelector('.obj-children') as HTMLElement;
    expect(children.textContent).toContain('v_report');
    expect(children.className).toContain('obj-children');
    const caret = views.querySelector<HTMLButtonElement>('.obj-caret');
    expect(caret?.getAttribute('aria-expanded')).toBe('true');
    caret!.click();
    await nextTick();
    expect(caret?.getAttribute('aria-expanded')).toBe('false');
    expect(children.style.display === 'none' || getComputedStyle(children).display === 'none').toBe(true);
  });

  it('官方客户端把勾选的视图和例程交给导出接口，取消勾选的类型不会带上', async () => {
    await mount();
    await choose('官方客户端');
    await nextTick();
    await toggleGroup('存储过程');
    await toggleGroup('事件');
    await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({
      engine: 'native',
      tableNames: ['parent', 'child'],
      viewNames: ['v_report'],
      procedureNames: [],
      functionNames: ['fn_total'],
      eventNames: [],
      triggerNames: null,
    }));
  });

  it('只勾选触发器时不能提交，并提示需要同时选择表或视图', async () => {
    await mount();
    await choose('官方客户端');
    await nextTick();
    await toggleGroup('表');
    await toggleGroup('视图');
    await toggleGroup('存储过程');
    await toggleGroup('函数');
    await toggleGroup('事件');
    await submit();
    expect(api.export).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('触发器需随表或视图一起导出，请至少再选择一张表或一个视图');
  });

  it('触发器分组只有整组勾选，不能单独勾选某一个', async () => {
    await mount();
    await choose('官方客户端');
    await nextTick();
    const triggers = [...document.querySelectorAll('.obj-group')].find((group) =>
      group.querySelector('.obj-group-head')?.textContent?.includes('触发器'),
    ) as HTMLElement;
    expect(triggers).toBeTruthy();
    expect(triggers.querySelector('.obj-children')?.textContent).toContain('官方客户端只能整组包含或排除触发器');
    expect(triggers.querySelectorAll('.obj-children input[type="checkbox"]').length).toBe(0);
    await toggleGroup('触发器');
    await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({
      triggerNames: [],
    }));
  });

  it('仅数据模式不导出触发器，取消表和视图时也不再提示触发器', async () => {
    await mount();
    await choose('官方客户端');
    await nextTick();
    await choose('仅数据');
    await nextTick();
    expect(document.body.textContent).not.toContain('触发器需随表或视图一起导出');
    const triggerGroup = [...document.querySelectorAll('.obj-group')].find((group) =>
      group.querySelector('.obj-group-head')?.textContent?.includes('触发器'),
    );
    expect(triggerGroup).toBeUndefined();
    await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'data',
      triggerNames: [],
    }));
    await toggleGroup('表');
    await toggleGroup('视图');
    await nextTick();
    expect(document.body.textContent).toContain('请至少选择一个要备份的对象');
    expect(document.body.textContent).not.toContain('触发器需随表或视图一起导出');
    const button = [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === '导出');
    expect(button?.disabled).toBe(true);
  });

  it('视图清单加载失败时不能提交，并说明可能缺少对象', async () => {
    api.views.mockRejectedValueOnce(new Error('network'));
    await mount();
    await choose('官方客户端');
    await nextTick();
    expect(document.body.textContent).toContain('视图清单加载失败，导出可能缺少这些对象，请关闭后重试');
    const button = [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === '导出');
    expect(button?.disabled).toBe(true);
    await submit();
    expect(api.export).not.toHaveBeenCalled();
  });

  it('触发器清单加载失败时不会被当成跳过触发器', async () => {
    api.triggers.mockRejectedValueOnce(new Error('network'));
    await mount();
    await choose('官方客户端');
    await nextTick();
    expect(document.body.textContent).toContain('触发器清单加载失败，将随表导出全部触发器');
    await submit();
    expect(api.export).toHaveBeenCalledWith(expect.objectContaining({
      engine: 'native',
      tableNames: ['parent', 'child'],
      triggerNames: null,
    }));
  });
});
