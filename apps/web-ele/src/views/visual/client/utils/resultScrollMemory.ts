/**
 * 查询结果表的滚动位置。
 * 结果面板在切查询页时会复用同一张虚拟表，编辑模式也会换成另一份行副本。
 * 按结果对象记住横向、纵向位置，切回来或进出编辑时才能回到上次浏览处。
 *
 * @author yanch
 */

export interface ResultScrollPosition {
  left: number;
  top: number;
}

/** key 是结果对象本身；同一对象被替换成新查询后，旧位置会随 WeakMap 一起释放。 */
const memory = new WeakMap<object, Map<number, ResultScrollPosition>>();

function slotOf(key: object, slot: number) {
  let slots = memory.get(key);
  if (!slots) {
    slots = new Map();
    memory.set(key, slots);
  }
  return slots;
}

/** 记下某份结果（或多结果里的某一条）当前滚动位置。 */
export function rememberResultScroll(
  key: object,
  slot: number,
  position: ResultScrollPosition,
) {
  slotOf(key, slot).set(slot, {
    left: Number.isFinite(position.left) ? position.left : 0,
    top: Number.isFinite(position.top) ? position.top : 0,
  });
}

/** 取出上次滚动位置；从未浏览过则返回空，调用方回到左上角。 */
export function recallResultScroll(
  key: object,
  slot: number,
): ResultScrollPosition | undefined {
  const saved = memory.get(key)?.get(slot);
  return saved ? { left: saved.left, top: saved.top } : undefined;
}
