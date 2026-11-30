import { describe, expect, it } from 'vitest';

import {
  buildResultTsv,
  isTypingTarget,
  mapGridToColumnRecords,
  parseExcelClipboard,
  parseHtmlTable,
  parseTsv,
  plainTextFromResultSelection,
  shouldInterceptNewRowPaste,
  stripResultCopyTrailingBreak,
} from './resultClipboard';

describe('结果集复制去掉末尾换行', () => {
  it('只去掉原文里没有的那一个末尾换行', () => {
    expect(stripResultCopyTrailingBreak('hello\n', 'hello')).toBe('hello');
    expect(stripResultCopyTrailingBreak('hello\r\n', 'hello')).toBe('hello');
    expect(stripResultCopyTrailingBreak('a\nb\n', 'b')).toBe('a\nb');
    expect(stripResultCopyTrailingBreak('hello\n', 'hello\n')).toBe('hello\n');
    expect(stripResultCopyTrailingBreak('hello', 'hello')).toBe('hello');
  });

  it('整格选中时用格子原文，不带块边界多出来的换行', () => {
    const root = document.createElement('div');
    root.className = 'vrt-scroll';
    root.innerHTML =
      '<div class="vrt-td"><span class="vrt-cell-text">hello</span>\n</div>';
    document.body.appendChild(root);
    const cell = root.querySelector('.vrt-td')!;
    const range = document.createRange();
    range.selectNodeContents(cell);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(plainTextFromResultSelection(root, selection)).toBe('hello');
    root.remove();
    selection.removeAllRanges();
  });

  it('单元格内容本身以换行结尾时保留', () => {
    const root = document.createElement('div');
    root.className = 'vrt-scroll';
    root.innerHTML = '<div class="vrt-td"><span class="vrt-cell-text"></span></div>';
    document.body.appendChild(root);
    const span = root.querySelector('.vrt-cell-text')!;
    span.textContent = 'hello\n';
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(plainTextFromResultSelection(root, selection)).toBe('hello\n');
    root.remove();
    selection.removeAllRanges();
  });

  it('编辑框里的选区不改写', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="vrt-td"><input class="vrt-editor" value="hello" /></div>';
    document.body.appendChild(root);
    const input = root.querySelector('input')!;
    input.focus();
    input.setSelectionRange(0, 5);
    const selection = window.getSelection()!;
    expect(plainTextFromResultSelection(root, selection)).toBeNull();
    root.remove();
  });
});

describe('Excel 剪贴板 TSV / HTML 解析', () => {
  it('解析多行多列 TSV，并忽略末尾换行', () => {
    expect(parseTsv('a\tb\tc\r\n1\t2\t3\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    expect(parseTsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('解析带引号和内部换行的单元格，并还原转义引号', () => {
    const tsv = `"hello\nworld"\t"say ""hi"""\r\nnext\tcol`;
    expect(parseTsv(tsv)).toEqual([
      ['hello\nworld', 'say "hi"'],
      ['next', 'col'],
    ]);
  });

  it('单行无 Tab 视为一行一列；空内容返回空数组', () => {
    expect(parseTsv('just text')).toEqual([['just text']]);
    expect(parseTsv('')).toEqual([]);
    expect(parseTsv('\r\n')).toEqual([]);
    expect(parseTsv('\t\t\r\n')).toEqual([]);
  });

  it('列数多于或少于字段时按位置对应，不按表头匹配', () => {
    const grid = parseTsv('Alice\t18\textra\r\nBob\r\n');
    const rows = mapGridToColumnRecords(grid, ['name', 'age']);
    expect(rows).toEqual([
      { name: 'Alice', age: '18' },
      { name: 'Bob', age: null },
    ]);
  });

  it('跳过不可写列时仍按表格列位置占位，不把后续值左移', () => {
    const rows = mapGridToColumnRecords(
      [['1', 'expr', 'ok']],
      ['id', 'score', 'name'],
      new Set(['score']),
    );
    expect(rows).toEqual([{ id: '1', score: null, name: 'ok' }]);
  });

  it('与 buildResultTsv 往返时能还原含特殊字符的单元格（含表头行）', () => {
    const tsv = buildResultTsv(
      ['name', 'note'],
      [{ name: 'a\tb', note: 'line1\nline2' }],
    );
    expect(parseTsv(tsv)).toEqual([
      ['name', 'note'],
      ['a\tb', 'line1\nline2'],
    ]);
  });

  it('优先解析 text/plain TSV，必要时回退 HTML table', () => {
    const html = `
      <table>
        <tr><td>from-html</td><td>x</td></tr>
      </table>`;
    expect(parseExcelClipboard('plain\tvalue\r\n', html)).toEqual([
      ['plain', 'value'],
    ]);
    expect(parseExcelClipboard('', html)).toEqual([['from-html', 'x']]);
    expect(parseExcelClipboard('   \r\n', html)).toEqual([['   ']]);
    expect(parseExcelClipboard('', '<p>not a table</p>')).toEqual([]);
  });

  it('HTML 表格保留单元格内换行，并解码空格实体', () => {
    const html =
      '<table><tr><td>a<br>b</td><td>x&nbsp;y</td></tr></table>';
    expect(parseHtmlTable(html)).toEqual([['a\nb', 'x y']]);
  });
});

describe('新增行粘贴拦截条件', () => {
  const ready = {
    editMode: true,
    hasNewRows: true,
    resultFocused: true,
    activeTab: 'result',
  };

  it('编辑模式且已添加行、结果区聚焦、光标不在输入框时才拦截', () => {
    expect(shouldInterceptNewRowPaste(ready)).toBe(true);
  });

  it('未进入编辑、未添加行、未聚焦结果区或正在保存时不拦截', () => {
    expect(shouldInterceptNewRowPaste({ ...ready, editMode: false })).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, hasNewRows: false })).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, resultFocused: false })).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, saving: true })).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, activeTab: 'messages' })).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, visible: false })).toBe(false);
  });

  it('光标在 input / textarea / 可编辑单元格 / Monaco 内不拦截', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const holder = document.createElement('div');
    holder.innerHTML = '<div class="vrt-td"><input class="vrt-editor" /></div>';
    const editor = holder.querySelector('input');
    const monaco = document.createElement('div');
    monaco.className = 'monaco-editor';
    const monacoChild = document.createElement('textarea');
    monaco.appendChild(monacoChild);
    document.body.append(input, textarea, holder, monaco);

    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(textarea)).toBe(true);
    expect(isTypingTarget(editor)).toBe(true);
    expect(isTypingTarget(monacoChild)).toBe(true);
    expect(
      shouldInterceptNewRowPaste({ ...ready, target: input }),
    ).toBe(false);
    expect(
      shouldInterceptNewRowPaste({ ...ready, activeElement: editor }),
    ).toBe(false);
    expect(
      shouldInterceptNewRowPaste({ ...ready, target: monacoChild }),
    ).toBe(false);

    const cell = document.createElement('div');
    cell.className = 'vrt-td';
    expect(isTypingTarget(cell)).toBe(false);
    expect(shouldInterceptNewRowPaste({ ...ready, target: cell })).toBe(true);

    input.remove();
    textarea.remove();
    holder.remove();
    monaco.remove();
  });
});
