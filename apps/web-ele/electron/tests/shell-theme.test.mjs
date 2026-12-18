import assert from 'node:assert/strict';
import test from 'node:test';

import { cssColorToHex, sanitizeCssColor, sanitizeShellTheme } from '../shell-theme.mjs';

test('顶栏只接受 rgb 和 hsl，丢掉表达式', () => {
  assert.equal(sanitizeCssColor('rgb(28, 30, 35)'), 'rgb(28, 30, 35)');
  assert.equal(sanitizeCssColor('hsl(222.34deg 10.43% 12.27%)'), 'hsl(222.34 10.43% 12.27%)');
  assert.equal(sanitizeCssColor('expression(alert(1))'), '');
  assert.equal(sanitizeCssColor('url(https://example.com)'), '');
  assert.equal(sanitizeShellTheme({ background: 'javascript:alert(1)' }), null);
});

test('合法主题会补上缺省文字色，并转成窗口底色', () => {
  const theme = sanitizeShellTheme({
    mode: 'light',
    background: 'rgb(255, 255, 255)',
    primary: 'rgb(0, 112, 230)',
  });
  assert.equal(theme.mode, 'light');
  assert.equal(theme.background, 'rgb(255, 255, 255)');
  assert.equal(theme.primary, 'rgb(0, 112, 230)');
  assert.match(theme.foreground, /^rgb\(/);
  assert.equal(cssColorToHex('rgb(28, 30, 35)'), '#1c1e23');
});
