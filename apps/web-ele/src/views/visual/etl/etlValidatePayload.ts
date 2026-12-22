import type { EtlPipeline, EtlWorkspaceDocument } from '#/api/visual/etl';

/**
 * 单任务校验只提交当前任务、全部资源和变量。
 * 其它任务和画布布局不参与这次检查，避免运行/预览前反复上传整份工作区。
 */
export function buildEtlValidateDocument(
  document: EtlWorkspaceDocument,
  pipelineId?: string,
): EtlWorkspaceDocument {
  if (!pipelineId) return document;
  const pipeline = (document.pipelines || []).find((item) => item.id === pipelineId);
  if (!pipeline) return document;
  const slimPipeline: EtlPipeline = {
    id: pipeline.id,
    name: pipeline.name,
    enabled: pipeline.enabled !== false,
    databaseContextRef: pipeline.databaseContextRef,
    dependsOn: pipeline.dependsOn || [],
    nodes: pipeline.nodes || [],
    edges: pipeline.edges || [],
    execution: pipeline.execution,
  };
  return {
    formatVersion: document.formatVersion || '1.0',
    workspace: document.workspace,
    resources: document.resources || {},
    variables: document.variables || {},
    pipelines: [slimPipeline],
  };
}

/** 序列化校验请求体。没有 pipelineId 时仍提交完整工作区，供保存和发布使用。 */
export function buildEtlValidateJson(
  document: EtlWorkspaceDocument,
  pipelineId?: string,
): string {
  return JSON.stringify(buildEtlValidateDocument(document, pipelineId));
}
