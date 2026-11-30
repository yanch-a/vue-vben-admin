import { useRouter } from 'vue-router';

import { useTabbarStore } from '@vben/stores';

/** 页面刷新按钮点击时执行，可在重挂载当前页之前更新当天缓存。 */
type PageRefreshListener = () => Promise<void> | void;

const pageRefreshListeners = new Set<PageRefreshListener>();

/**
 * 注册页面刷新前回调。顶栏刷新和标签栏刷新都会调用。
 * 返回取消注册的函数。
 */
export function onPageRefresh(listener: PageRefreshListener): () => void {
  pageRefreshListeners.add(listener);
  return () => {
    pageRefreshListeners.delete(listener);
  };
}

/**
 * 按注册顺序等待刷新前回调。
 * 单个回调失败只记录错误，不挡住后面的回调，也不取消页面重挂载。
 */
export async function runPageRefreshListeners(): Promise<void> {
  for (const listener of [...pageRefreshListeners]) {
    try {
      await listener();
    } catch (error) {
      console.error(error);
    }
  }
}

export function useRefresh() {
  const router = useRouter();
  const tabbarStore = useTabbarStore();

  async function refresh() {
    await runPageRefreshListeners();
    await tabbarStore.refresh(router);
  }

  return {
    refresh,
  };
}
