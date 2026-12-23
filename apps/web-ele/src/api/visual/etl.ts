/**
 * Lemon ETL 任务区 API 与协议类型。
 *
 * @author yanch
 */
import { adminUrl } from '#/config';
import request from '#/utils/request';

const url = `${adminUrl}/etlWorkspace/`;

/** 定时计划中单个工作区步骤（前置或本工作区）。 */
export interface EtlScheduleStep {
  workspaceId: string | number;
  publishedVersion: number;
  pipelineIds: string[];
  workspaceName?: string;
  latestPublishedVersion?: number;
  pipelines?: Array<{ id: string; name: string; enabled: boolean }>;
  latestPipelines?: Array<{ id: string; name: string; enabled: boolean }>;
  /** 前置工作区已删除或无权访问时为 true，需移除后才能保存。 */
  missing?: boolean;
}

/** 工作区独立定时计划，绑定已发布版本而非编辑中的草稿。 */
export interface EtlScheduleConfig {
  enabled: boolean;
  revision: number;
  publishedVersion: number;
  pipelineIds: string[];
  /** 前置工作区，按序先于本工作区执行；空则仅跑本工作区。 */
  preSteps: EtlScheduleStep[];
  mode: 'ONCE' | 'DAILY' | 'WEEKLY' | 'INTERVAL' | 'CRON';
  timeZone: string;
  cronExpression?: string;
  timeOfDay?: string;
  weekDays: number[];
  intervalMinutes?: number;
  runAt?: number;
}

/** 服务端计划状态和下一次时间，数组以持久化 JSON 返回。 */
export interface EtlScheduleRow extends Omit<
  EtlScheduleConfig,
  'pipelineIds' | 'weekDays' | 'preSteps'
> {
  workspaceId: string | number;
  pipelineIdsJson: string;
  stepsJson?: string;
  weekDaysJson: string;
  nextFireAt?: number;
}

/** 一次定时触发批次，可从运行 ID 跳转原任务与节点日志。 */
export interface EtlScheduleFire {
  id: string;
  publishedVersion: number;
  status: string;
  message?: string;
  scheduledAt: number;
  runIdsJson: string;
  jobsJson?: string;
  currentRunId?: string;
  nextIndex: number;
}

export interface EtlSchedulePeerWorkspace {
  id: string | number;
  workspaceName: string;
  publishedVersion: number;
  /** 打开定时页时不预加载，选中前置工作区后再取。 */
  latestPipelines?: Array<{ id: string; name: string; enabled: boolean }>;
}

export interface EtlScheduleDetail {
  schedule?: EtlScheduleRow;
  publishedVersion: number;
  pipelines: Array<{ id: string; name: string; enabled: boolean }>;
  latestPipelines: Array<{ id: string; name: string; enabled: boolean }>;
  /** 已保存的前置步骤视图（含任务选项）。 */
  preSteps?: EtlScheduleStep[];
  /** 可选用的其他已发布工作区。 */
  peerWorkspaces?: EtlSchedulePeerWorkspace[];
  recentFires: EtlScheduleFire[];
}

/** 当前用户工作区的计划和已发布任务选项。 */
export function getEtlSchedule(id: string | number) {
  return request({
    url: `${url}${encodeURIComponent(id)}/schedule`,
    method: 'get',
  });
}

/** 读取某个已发布版本的任务清单。打开定时页时不随全部工作区一起返回。 */
export function listEtlSchedulePipelines(id: string | number, version: number) {
  return request({
    url: `${url}${encodeURIComponent(id)}/schedule/pipelines`,
    method: 'get',
    params: { version },
  });
}

/** 直接读取运行详情，历史计划即使超出最近一百条也能查看节点日志。quiet 用于轮询，失败不弹全局错误。 */
export function getEtlRun(id: string, quiet = false) {
  return request({
    url: `${url}runs/${encodeURIComponent(id)}`,
    method: 'get',
    showErrorMessage: !quiet,
  });
}

/** 保存后由后台调度，不需要浏览器保持打开。 */
export function saveEtlSchedule(id: string | number, data: EtlScheduleConfig) {
  return request({
    url: `${url}${encodeURIComponent(id)}/schedule`,
    method: 'post',
    data,
  });
}

/** 独立暂停，不重置已经过去的一次性规则。 */
export function pauseEtlSchedule(id: string | number, revision: number) {
  return request({
    url: `${url}${encodeURIComponent(id)}/schedule/pause`,
    method: 'post',
    data: { revision },
  });
}

/** 纯时间预览，不改变计划或触发同步。 */
export function previewEtlSchedule(data: EtlScheduleConfig) {
  return request({ url: `${url}schedule/preview`, method: 'post', data });
}

/** 工作区失败通知开关；渠道 Webhook 在用户级消息渠道中维护。 */
export interface EtlNotifyConfig {
  enabled: boolean;
  onFailure: boolean;
  /** 雪花 ID 用字符串，避免 JS 精度丢失。 */
  channelIds: Array<string | number>;
  revision: number;
}

export interface NotifyChannelRow {
  id: number | string;
  channelType: 'WECOM' | 'DINGTALK' | 'FEISHU' | string;
  channelName: string;
  enabled: boolean;
  webhookUrl: string;
  /** 机器人安全关键词；发送时若正文没有会自动补上 */
  keyword?: string;
  secretConfigured?: boolean;
}

export interface EtlNotifyDetail {
  notify?: {
    workspaceId: number | string;
    enabled: boolean;
    onFailure: boolean;
    channelIdsJson: string;
    revision: number;
  };
  channels: NotifyChannelRow[];
}

export function getEtlNotify(id: string | number) {
  return request({
    url: `${url}${encodeURIComponent(id)}/notify`,
    method: 'get',
  });
}

export function saveEtlNotify(id: string | number, data: EtlNotifyConfig) {
  return request({
    url: `${url}${encodeURIComponent(id)}/notify`,
    method: 'post',
    data,
  });
}

/** 在 EtlWorkspace:notify 权限下维护渠道，无需单独授予 NotifyChannel。 */
export interface EtlNotifyChannelSave {
  id?: number | string;
  channelType: 'WECOM' | 'DINGTALK' | 'FEISHU';
  channelName: string;
  enabled: boolean;
  webhookUrl: string;
  /** 空字符串表示清空；不传表示不修改 */
  keyword?: string;
  secretInput?: string;
  /** 清空已存加签密钥 */
  clearSecret?: boolean;
}

export function saveEtlNotifyChannel(data: EtlNotifyChannelSave) {
  return request({ url: `${url}notify/channels`, method: 'post', data });
}

export function deleteEtlNotifyChannel(channelId: string | number) {
  return request({
    url: `${url}notify/channels/${encodeURIComponent(channelId)}`,
    method: 'delete',
  });
}

export function testEtlNotifyChannel(channelId: string | number) {
  return request({
    url: `${url}notify/channels/${encodeURIComponent(channelId)}/test`,
    method: 'post',
    data: {},
  });
}

export interface EtlResource {
  kind: 'database' | string;
  bindingRef: string;
  displayName?: string;
  dbConfigId?: number | string;
  databaseTypeHint?: string;
  instance?: string;
  schema?: string;
  family?: string;
  dbType?: string;
  canWriteData?: boolean;
  /** Kettle 候选只含无凭据的库名提示，不是已授权绑定。 */
  instanceHint?: string;
}

export interface EtlNode {
  id: string;
  name?: string;
  type: string;
  typeVersion: number;
  resourceRef?: string;
  enabled?: boolean;
  config: Record<string, any>;
}

export interface EtlEdge {
  /** 由参数/输入引用生成的连线，引用改变时可自动移除。 */
  generated?: boolean;
  source: string;
  sourcePort?: string;
  target: string;
  targetPort?: string;
  enabled?: boolean;
}

export interface EtlPipeline {
  id: string;
  name: string;
  enabled: boolean;
  databaseContextRef?: string;
  dependsOn: string[];
  nodes: EtlNode[];
  edges: EtlEdge[];
  execution?: Record<string, any>;
  ui?: Record<string, any>;
}

export interface EtlWorkspaceDocument {
  formatVersion: '1.0';
  workspace: { id: string; name: string; description?: string };
  resources: Record<string, EtlResource>;
  variables: Record<string, any>;
  pipelines: EtlPipeline[];
  extensions?: Record<string, any>;
}

export interface EtlWorkspaceRow {
  id: number | string;
  userId?: number | string;
  workspaceName: string;
  description?: string;
  draftJson?: string;
  revision: number;
  publishedVersion: number;
  status: 'DRAFT' | 'PUBLISHED';
  /** 当前用户是所有者还是被邀请的编辑者。旧数据可能没有该字段。 */
  accessRole?: 'OWNER' | 'EDITOR';
  createTime?: string;
  updateTime?: string;
  updateBy?: string;
  /** 本次「保存为新版本」留下的历史版本号。普通保存没有。 */
  historyVersion?: number;
}

/** 轮询结果。changed 为 false 时没有 draftJson。 */
export interface EtlWorkspaceSync {
  revision: number;
  changed: boolean;
  updateBy?: string;
  updateTime?: string;
  workspaceName?: string;
  description?: string;
  draftJson?: string;
  accessRole?: 'OWNER' | 'EDITOR';
}

export interface EtlMember {
  userId: number | string;
  userName: string;
  nickName?: string;
  role: 'OWNER' | 'EDITOR';
}

export interface EtlValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  pipelineCount: number;
  nodeCount: number;
}

export interface KettleImportResult {
  sourceType: 'KTR' | 'KJB';
  workspaceJson: string;
  convertedCount: number;
  partialCount: number;
  unsupportedCount: number;
  warnings: string[];
  connections: Array<{
    resourceRef: string;
    name: string;
    databaseType: string;
    instanceHint: string;
  }>;
  tasks: Array<{
    id: string;
    name: string;
    nodeCount: number;
    status: 'READY' | 'REVIEW' | 'DISABLED';
    issues: string[];
  }>;
}

/** 查询当前用户的任务区，列表不携带大 JSON。 */
export function listEtlWorkspaces() {
  return request({ url: `${url}list`, method: 'get' });
}

/** 保存当前用户拖动后的工作区顺序（从上到下的 ID），返回排好序的列表。只影响自己看到的顺序。 */
export function saveEtlWorkspaceOrder(ids: Array<number | string>) {
  return request({ url: `${url}order`, method: 'post', data: { ids } });
}

/** 获取任务区完整草稿。大工作区 JSON 可能超过默认 10 秒。 */
export function getEtlWorkspace(id: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}`,
    method: 'get',
    timeout: 0,
  });
}

/** 查看服务端版本是否前进。未变化时不下载草稿。 */
export function syncEtlWorkspace(id: number | string, revision: number) {
  return request({
    url: `${url}${encodeURIComponent(id)}/sync`,
    method: 'get',
    params: { revision },
    showErrorMessage: false,
  });
}

/** 工作区协同成员，含所有者。 */
export function listEtlMembers(id: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/members`,
    method: 'get',
  });
}

/** 所有者按登录账号邀请可编辑成员。 */
export function addEtlMember(id: number | string, userName: string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/members`,
    method: 'post',
    data: { userName },
  });
}

/** 所有者移除成员，不改草稿内容。 */
export function removeEtlMember(id: number | string, userId: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
    method: 'delete',
  });
}

/** 新建任务区。 */
export function createEtlWorkspace(data: {
  workspaceName: string;
  description?: string;
  draftJson?: string;
}) {
  return request({ url: `${url}create`, method: 'post', data, timeout: 0 });
}

/** 工作区只使用权限过滤后的轻量连接目录。 */
export function listEtlSources() {
  return request({ url: `${url}sources`, method: 'get' });
}
/** 返回扁平实例列表，已经按当前用户的实例授权过滤。 */
export function listEtlInstances(id: number | string) {
  return request({
    url: `${url}sources/${encodeURIComponent(id)}/instances`,
    method: 'get',
    timeout: 0,
  });
}
/** 返回指定实例的授权对象目录，包含真实 schema 与 qualifiedName。 */
export function listEtlTables(id: number | string, instance: string) {
  return request({
    url: `${url}sources/${encodeURIComponent(id)}/tables`,
    method: 'get',
    params: { instance },
    timeout: 0,
  });
}
/** 表字段元数据（对应后端 DbFieldVO）。 */
export interface EtlTableField {
  fieldName: string;
  displayName?: string;
  dataType?: string;
  length?: number | null;
  scale?: number | null;
  isPrimary?: boolean;
  autoIncrement?: boolean;
  isNullable?: boolean;
  defaultValue?: string | null;
  description?: string | null;
  orderNum?: number | null;
}
/** 单表结构（对应后端 DbTableInfoVO）。 */
export interface EtlTableInfo {
  tableName?: string;
  instanceName?: string;
  schemaName?: string | null;
  description?: string | null;
  tableType?: string | null;
  ddl?: string | null;
  columns: EtlTableField[];
  indexes?: unknown[];
  foreignKeys?: unknown[];
  properties?: Record<string, string>;
}
/**
 * 读取已授权单表结构，走 ETL 自有数据源权限（EtlWorkspace:list），
 * 避免仅有 ETL 权限的用户跨调 /admin/dataBaseOperate/* 被 403 拦截。
 * table：MySQL/SQLite 为裸表名；PG/Oracle/SQL Server 可传 schema.table。
 */
export function getEtlTableInfo(
  id: number | string,
  instance: string,
  table: string,
  schema?: string,
) {
  return request({
    url: `${url}sources/${encodeURIComponent(id)}/tableInfo`,
    method: 'get',
    params: schema ? { instance, table, schema } : { instance, table },
    timeout: 0,
  });
}
/** 从 tableInfo 响应中取出字段数组，兼容已解包与 { data } 两种形态。 */
export function etlTableInfoColumns(response: unknown): Array<Record<string, any>> {
  const body = response as any;
  const info = body && typeof body === 'object' && Array.isArray(body.columns) ? body : body?.data;
  return Array.isArray(info?.columns) ? info.columns : [];
}
/** 查询步骤预览：json 应为当前任务精简文档（含上游步骤/资源/变量），只读执行必要上游，不运行写入。timeout 为 0 表示不按浏览器请求时长掐断慢查询。 */
export function previewEtlStep(
  json: string,
  pipelineId: string,
  nodeId: string,
  signal?: AbortSignal,
  requestId?: string,
) {
  return request({
    url: `${url}preview`,
    method: 'post',
    data: { json, pipelineId, nodeId, requestId },
    timeout: 0,
    signal,
  });
}
/** Cancel in-flight preview; pairs with previewEtlStep requestId + AbortSignal. */
export function cancelEtlPreview(requestId: string) {
  return request({
    url: `${url}preview/cancel`,
    method: 'post',
    data: { requestId },
    showErrorMessage: false,
  });
}
/** 执行已保存的 SQL 工作流。 */
export function executeEtlWorkflow(
  id: number | string,
  pipelineId: string,
  revision: number,
) {
  return request({
    url: `${url}${encodeURIComponent(id)}/pipelines/${encodeURIComponent(pipelineId)}/execute`,
    method: 'post',
    data: { revision },
    timeout: 0,
  });
}
/** 最近的工作区运行记录。列表已去掉配置快照，但仍给足时间，避免大工作区偶发慢查询被 10 秒掐断。 */
export function listEtlRuns(id: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/runs`,
    method: 'get',
    timeout: 0,
    showErrorMessage: false,
  });
}

/** 分页获取任务/节点事件，长任务不一次下载全部日志。 */
export function listEtlRunLogs(id: string, page: number, nodeId?: string) {
  return request({
    url: `${url}runs/${encodeURIComponent(id)}/logs`,
    method: 'get',
    params: { page, size: 50, nodeId },
    showErrorMessage: false,
  });
}
/** 请求取消执行。 */
export function cancelEtlRun(id: string) {
  return request({
    url: `${url}runs/${encodeURIComponent(id)}/cancel`,
    method: 'post',
  });
}

export interface EtlConnectionOption {
  id: string;
  name: string;
  dbType: string;
  family: string;
  instanceKind: string;
  canWriteData: boolean;
}

export interface EtlRun {
  id: string;
  /** 发起人；旁观者取消权限要和后端对照这个字段 */
  userId?: number | string;
  pipelineId: string;
  pipelineName: string;
  revision: number;
  status: string;
  stepsJson: string;
  message: string;
  startedAt: number;
  finishedAt?: number;
  cancelRequested: boolean;
}

/** 保存时可选留下的历史快照。列表不含配置正文。 */
export interface EtlHistoryVersion {
  id: string | number;
  workspaceId?: string | number;
  userId?: string | number;
  versionNo: number;
  remark?: string;
  createBy?: string;
  createTime?: string;
}

/** 使用 revision 乐观锁保存草稿。saveAsVersion 为 true 时额外留下可切换的历史快照。 */
export function saveEtlWorkspace(data: {
  id: number | string;
  workspaceName: string;
  description?: string;
  draftJson: string;
  revision: number;
  saveAsVersion?: boolean;
  versionRemark?: string;
}) {
  /** timeout 为 0：保存会上传整份草稿并在服务端再校验，不能按默认 10 秒掐断。 */
  return request({ url: `${url}save`, method: 'post', data, timeout: 0 });
}

/** 当前工作区的历史快照，新的在前。 */
export function listEtlHistory(id: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/history`,
    method: 'get',
  });
}

/** 用历史快照替换当前草稿。revision 对不上时服务端直接失败。 */
export function restoreEtlHistory(
  id: number | string,
  historyId: string | number,
  revision: number,
) {
  return request({
    url: `${url}${encodeURIComponent(id)}/history/${encodeURIComponent(historyId)}/restore`,
    method: 'post',
    data: { revision },
  });
}

/**
 * 复制成自己的新工作区。
 * draftJson 有值时用这份未保存内容，否则复制服务端已保存的草稿。
 */
export function copyEtlWorkspace(
  id: number | string,
  data: { workspaceName?: string; draftJson?: string },
) {
  return request({
    url: `${url}${encodeURIComponent(id)}/copy`,
    method: 'post',
    data,
  });
}

/** 对页面、JSON 或 AI 产生的候选配置执行相同的服务端校验。 */
/** pipelineId 有值时只校验该任务，保存和发布不传，仍检查整个工作区。 */
/** timeout 为 0：大工作区 JSON 加密和校验可能超过默认 10 秒，不能按普通接口掐断。 */
export function validateEtlWorkspace(json: string, pipelineId?: string) {
  return request({
    url: `${url}validate`,
    method: 'post',
    data: pipelineId ? { json, pipelineId } : { json },
    timeout: 0,
  });
}

/**
 * 异步发布：立即返回运行实例（pipelineId=__publish__）。
 * 前端轮询日志查看预检进度；预检通过后才落库版本。
 */
export function publishEtlWorkspace(id: number | string) {
  return request({
    url: `${url}${encodeURIComponent(id)}/publish`,
    method: 'post',
    timeout: 0,
    showErrorMessage: false,
  });
}

/** 从服务端已保存的 revision 运行一个 Pipeline，页面不直接提交数据库复制参数。 */
export function runEtlPipeline(
  id: number | string,
  pipelineId: string,
  revision: number,
) {
  return request({
    url: `${url}${encodeURIComponent(id)}/pipelines/${encodeURIComponent(pipelineId)}/run`,
    method: 'post',
    data: { revision },
    timeout: 0,
  });
}

/** 逻辑删除任务区。 */
export function deleteEtlWorkspace(id: number | string) {
  return request({ url: `${url}${encodeURIComponent(id)}`, method: 'delete' });
}

/** 上传单个 Kettle 文件并返回候选 JSON，不自动保存。 */
export function importKettleFile(file: File) {
  const data = new FormData();
  data.append('file', file);
  return request({
    url: `${url}import/kettle`,
    method: 'post',
    data,
    timeout: 0,
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}
