/**
 * 顶栏右侧收起按钮的尺寸和间距。
 * 头像那一组会按同样的预留宽度向左让开，避免和三角叠在一起。
 */
export const HEADER_FOLD_SIZE = 20;
export const HEADER_FOLD_RIGHT = 8;
export const HEADER_FOLD_GAP = 8;

/** 顶栏右侧留给小三角的宽度：按钮本身、右边距，再加一点空隙。 */
export const HEADER_FOLD_RESERVE =
  HEADER_FOLD_RIGHT + HEADER_FOLD_SIZE + HEADER_FOLD_GAP;
