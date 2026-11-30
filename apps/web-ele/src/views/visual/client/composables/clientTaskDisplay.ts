/** 后台任务显示规则，导出窗口与悬浮面板共用，避免两处进度和文件格式不一致。 @author yanch */
export interface TransferDisplayTask {
  status: string;
  total: number;
  done: number;
  engine?: string;
  phase?: string;
  /** 服务端按等分表进度算出的百分比 */
  progressPercent?: number;
  current?: string;
  currentRows?: number;
  currentTableTotal?: number;
  currentTableInFlight?: boolean;
  plannedRows?: number;
  progressRows?: number;
}

/** 只有成功或部分成功这类终态才能显示 100%；失败/取消不超过 99%。表写完后还可能需要压缩和关闭文件。 */
export function taskPercent(task: TransferDisplayTask): number {
  if (task.status === 'SUCCESS' || task.status === 'PARTIAL') return 100;
  if (typeof task.progressPercent === 'number' && Number.isFinite(task.progressPercent)) {
    const value = Math.max(0, Math.round(task.progressPercent));
    return Math.min(99, value);
  }
  if (!task.total || task.total < 0) return 0;
  const value = Math.max(0, Math.round((task.done / task.total) * 100));
  return Math.min(99, value);
}

/** 官方工具没有可测的 SQL/表总数；压缩也没有表进度，显示持续动画和阶段文字。 */
export function taskIndeterminate(task: TransferDisplayTask): boolean {
  return (task.status === 'PENDING' || task.status === 'RUNNING')
    && (!task.total || task.engine === 'NATIVE' || task.phase === 'PACKING');
}

/** 当前正在处理第几张表（1-based）。运行中且表未完成时显示 i/N。 */
export function tablePosition(task: TransferDisplayTask): { index: number; total: number } {
  const total = task.total || 0;
  if (!total) return { index: 0, total: 0 };
  const running = task.status === 'PENDING' || task.status === 'RUNNING';
  const onTable =
    !!task.currentTableInFlight || (!!task.current && running && (task.done || 0) < total);
  const index = onTable ? Math.min(total, (task.done || 0) + 1) : Math.min(total, task.done || 0);
  return { index, total };
}

/**
 * 当前表行进度。统计成功时给出总数；失败时只保留已处理行数。
 * 兼容旧任务里按全部表汇总的 plannedRows。
 */
export function tableRowProgress(task: TransferDisplayTask): {
  done: number;
  total: number;
  known: boolean;
} | null {
  if (task.currentTableInFlight) {
    const known = typeof task.currentTableTotal === 'number' && task.currentTableTotal >= 0;
    return {
      done: task.currentRows || 0,
      total: known ? task.currentTableTotal || 0 : 0,
      known,
    };
  }
  if (task.plannedRows) {
    return { done: task.progressRows || 0, total: task.plannedRows, known: true };
  }
  return null;
}

/** 按真实文件扩展名展示，Mongo archive 和达梦 DMP 不能标为 SQL。 */
export function backupFormat(fileName?: string, zipped?: boolean): string {
  if (zipped || fileName?.toLowerCase().endsWith('.zip')) return 'ZIP';
  const extension = fileName?.split('.').pop()?.toLowerCase();
  const formats: Record<string, string> = { archive: 'MongoDB Archive', dmp: 'DMP', js: 'JavaScript', sql: 'SQL' };
  return extension ? formats[extension] || extension.toUpperCase() : '准备中';
}

/** 显示已经写出的文件大小，官方工具没有总进度时仍有可观察的反馈。 */
export function transferSize(bytes?: number): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

const PHASE_LABELS: Record<string, string> = {
  PREPARING: '准备中',
  STRUCTURE: '写入结构',
  EXPORTING: '导出中',
  PACKING: '正在压缩',
  FINISHED: '已完成',
};

/** 备份阶段用中文说明，避免只显示 PREPARING 这类内部值。 */
export function phaseLabel(phase?: string): string {
  if (!phase) return '';
  return PHASE_LABELS[phase] || phase;
}

/** 进行中的官方导出从 0 秒开始显示耗时，让用户能看出任务仍在跑。 */
export function durationText(ms?: number, running = false): string {
  if (ms == null || ms < 0) return '';
  if (!running && ms < 1000) return '';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}
