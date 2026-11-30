/**
 * 查询结果与 Excel 剪贴板互换：
 * - 结果 → TSV（含表头），可粘贴到 Excel
 * - Excel 剪贴板 → 行列（优先 text/plain TSV，必要时回退 HTML table）
 *
 * TSV 规则对齐 Excel：制表符分列、CRLF 分行，特殊字符加引号转义。
 *
 * @author yanch
 */

/**
 * 单个单元格转 TSV 字段：null/undefined → 空；含特殊字符则引号包裹
 */
function escapeTsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const text = value && typeof value === 'object' && '__lemonBinary' in value
    ? String((value as { __lemonBinary: unknown }).__lemonBinary)
    : typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Excel 粘贴：含 tab / 换行 / 双引号时需用双引号包裹，内部 " → ""
  if (/[\t\r\n"]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * 将结果行列转为 TSV 文本（第一行为表头），可直接粘贴到 Excel
 *
 * @param columns 列名（表头）
 * @param rows 数据行
 */
export function buildResultTsv(
  columns: string[],
  rows: Record<string, any>[],
): string {
  if (!columns.length) {
    return '';
  }
  const header = columns.map((c) => escapeTsvCell(c)).join('\t');
  const lines = rows.map((row) =>
    columns.map((col) => escapeTsvCell(row?.[col])).join('\t'),
  );
  return [header, ...lines].join('\r\n');
}

const RESULT_CELL_SELECTOR = '.vrt-td, .vrt-th';

function nodeElement(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

/**
 * 选区是否包住了整个单元格文本。
 * 双击或从格子一端拖到另一端时，选区常会冲出 span、落到块级 div 的边界上。
 */
function selectionCoversNode(range: Range, node: Node): boolean {
  const nodeRange = node.ownerDocument.createRange();
  try {
    nodeRange.selectNodeContents(node);
    return (
      range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0
    );
  } catch {
    return false;
  }
}

/**
 * 去掉浏览器在块级格子末尾多写的那一个换行。
 * 单元格原文自己以换行结尾时保留，只丢掉多出来的那个。
 *
 * @param selectedText 选区纯文本
 * @param cellText 选区结束位置所在格子的原文；无法对照时传 null
 */
export function stripResultCopyTrailingBreak(
  selectedText: string,
  cellText: string | null,
): string {
  if (!/[\r\n]$/.test(selectedText)) return selectedText;
  if (cellText != null && /[\r\n]$/.test(cellText)) return selectedText;
  return selectedText.replace(/\r?\n$/, '');
}

/**
 * 结果表里的选区 → 应写入剪贴板的纯文本。
 * 选区不在这张表里、或正在编辑输入框时返回 null，调用方不要改写剪贴板。
 * 整格选中时直接用格子原文，避免块级 div 在末尾多一个换行。
 */
export function plainTextFromResultSelection(
  root: HTMLElement,
  selection: Selection,
): string | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) {
    return null;
  }
  if (nodeElement(anchor)?.closest('input, textarea, [contenteditable="true"]')) {
    return null;
  }
  const selectedText = selection.toString();
  if (!selectedText) return null;

  const range = selection.getRangeAt(0);
  const startCell = nodeElement(range.startContainer)?.closest(RESULT_CELL_SELECTOR);
  const endCell = nodeElement(range.endContainer)?.closest(RESULT_CELL_SELECTOR);
  if (startCell && startCell === endCell) {
    const span = startCell.querySelector('.vrt-cell-text');
    const cellText = span?.textContent ?? '';
    if (span && selectionCoversNode(range, span)) return cellText;
    return stripResultCopyTrailingBreak(selectedText, cellText);
  }

  const endSpan = nodeElement(range.endContainer)?.closest('.vrt-cell-text');
  return stripResultCopyTrailingBreak(
    selectedText,
    endSpan?.textContent ?? null,
  );
}

const TYPING_TARGET_SELECTOR =
  'input, textarea, [contenteditable="true"], .monaco-editor';

/**
 * 光标是否在输入框、多行文本、可编辑单元格或 SQL 编辑器里。
 * 此时不要拦截 Ctrl+V，交给系统默认粘贴。
 */
export function isTypingTarget(target: EventTarget | null | undefined): boolean {
  if (!target) return false;
  const el =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (!el) return false;
  if (el.closest(TYPING_TARGET_SELECTOR)) return true;
  const html = el as HTMLElement;
  if (html.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

export interface NewRowPasteInterceptContext {
  visible?: boolean;
  editMode: boolean;
  hasNewRows: boolean;
  resultFocused: boolean;
  activeTab?: string;
  saving?: boolean;
  target?: EventTarget | null;
  activeElement?: EventTarget | null;
}

/**
 * 是否应拦截并处理「把 Excel 数据粘贴到新增行」。
 * 仅表格编辑模式、已经点过添加行、结果区已聚焦、且光标不在输入框内。
 */
export function shouldInterceptNewRowPaste(
  ctx: NewRowPasteInterceptContext,
): boolean {
  if (ctx.visible === false) return false;
  if (!ctx.editMode || !ctx.hasNewRows || !ctx.resultFocused) return false;
  if (ctx.saving) return false;
  if (ctx.activeTab && ctx.activeTab !== 'result') return false;
  if (isTypingTarget(ctx.target) || isTypingTarget(ctx.activeElement)) {
    return false;
  }
  return true;
}

function isEmptyGridRow(row: string[]): boolean {
  return row.every((cell) => cell === '');
}

/** 去掉 Excel 在末尾多写的空行，不影响中间的空单元格 */
function dropTrailingEmptyRows(rows: string[][]): string[][] {
  let end = rows.length;
  while (end > 0 && isEmptyGridRow(rows[end - 1]!)) end -= 1;
  return end === rows.length ? rows : rows.slice(0, end);
}

/**
 * 解析 Excel / 电子表格常用的 text/plain TSV。
 * 支持引号包裹、单元格内换行、"" 转义；末尾换行不产生空行。
 * 单行无 Tab 视为一行一列。空字符串返回空数组。
 */
export function parseTsv(text: string): string[][] {
  if (!text) return [];
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!s) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  let inQuotes = false;

  while (i < s.length) {
    const c = s[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += c;
      i += 1;
      continue;
    }
    if (c === '"' && cell === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (c === '\t') {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (c === '\r' || c === '\n') {
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
      if (c === '\r' && s[i + 1] === '\n') i += 2;
      else i += 1;
      continue;
    }
    cell += c;
    i += 1;
  }

  if (inQuotes || cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return dropTrailingEmptyRows(rows);
}

function htmlCellText(cell: Element): string {
  const clone = cell.cloneNode(true) as Element;
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return (clone.textContent || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

/**
 * 从 text/html 里抽出第一张 table 的行列。解析失败或没有表格时返回 null。
 */
export function parseHtmlTable(html: string): string[][] | null {
  if (!html || !html.includes('<')) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return null;
    const rows: string[][] = [];
    const tableRows = (table as HTMLTableElement).rows;
    for (let r = 0; r < tableRows.length; r++) {
      const tr = tableRows[r]!;
      const cells: string[] = [];
      for (let c = 0; c < tr.cells.length; c++) {
        cells.push(htmlCellText(tr.cells[c]!));
      }
      if (cells.length) rows.push(cells);
    }
    const cleaned = dropTrailingEmptyRows(rows);
    return cleaned.length ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * 解析 Excel 剪贴板。优先 text/plain TSV，必要时回退 HTML table。
 * 空内容或无法解析时返回空数组。
 */
export function parseExcelClipboard(
  plain?: string | null,
  html?: string | null,
): string[][] {
  const tsv = plain ? parseTsv(plain) : [];
  if (tsv.length) return tsv;
  const fromHtml = html ? parseHtmlTable(html) : null;
  return fromHtml ?? [];
}

/**
 * 按当前表格字段顺序把剪贴板行列映射成记录。
 * 不按表头名字匹配；多出的列丢掉，不足的字段为 null。
 * skipColumns 仍占位（Excel 第 i 列对应表格第 i 列），只是不写入该字段。
 */
export function mapGridToColumnRecords(
  grid: string[][],
  columns: string[],
  skipColumns?: ReadonlySet<string>,
): Record<string, string | null>[] {
  if (!columns.length) return [];
  return grid.map((cells) => {
    const row: Record<string, string | null> = {};
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i]!;
      if (skipColumns?.has(col)) {
        row[col] = null;
        continue;
      }
      const raw = cells[i];
      row[col] = raw == null || raw === '' ? null : raw;
    }
    return row;
  });
}
