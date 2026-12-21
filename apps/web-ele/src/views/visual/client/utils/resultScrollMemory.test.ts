import { describe, expect, it } from 'vitest';

import { recallResultScroll, rememberResultScroll } from './resultScrollMemory';

/**
 * 滚动记忆按结果对象隔离，切页互不影响。
 *
 * @author yanch
 */
describe('结果表滚动记忆', () => {
  it('同一结果能取回上次位置，另一份结果互不覆盖', () => {
    const first = { id: 'a' };
    const second = { id: 'b' };
    rememberResultScroll(first, 0, { left: 80, top: 32 });
    rememberResultScroll(second, 0, { left: 12, top: 0 });

    expect(recallResultScroll(first, 0)).toEqual({ left: 80, top: 32 });
    expect(recallResultScroll(second, 0)).toEqual({ left: 12, top: 0 });
    expect(recallResultScroll(first, 1)).toBeUndefined();
  });
});
