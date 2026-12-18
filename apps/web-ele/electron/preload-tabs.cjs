const { contextBridge, ipcRenderer } = require('electron');

/**
 * 顶栏的受限接口。
 * 只允许切换、关闭服务端，以及调用主进程白名单里的菜单和窗口动作。
 *
 * @author yanch
 */
contextBridge.exposeInMainWorld(
  'lemonServerTabs',
  Object.freeze({
    activate: (id) => ipcRenderer.invoke('lemon-tabs:activate', id),
    add: () => ipcRenderer.invoke('lemon-tabs:add'),
    close: (id) => ipcRenderer.invoke('lemon-tabs:close', id),
    list: () => ipcRenderer.invoke('lemon-tabs:list'),
    /** 执行顶栏菜单或窗口按钮。动作名由主进程白名单校验。 */
    perform: (action) => ipcRenderer.invoke('lemon-chrome:perform', action),
    /** 菜单打开时把顶栏视图拉高到整窗，关闭后恢复，避免下拉被 40px 裁掉。 */
    setOverlayOpen: (open) => ipcRenderer.invoke('lemon-chrome:set-overlay', open === true),
    /** 订阅标签列表变化，返回取消订阅函数。 */
    onChanged: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('lemon-tabs:changed', handler);
      return () => ipcRenderer.removeListener('lemon-tabs:changed', handler);
    },
    /** 订阅应用主题。载荷是颜色对象，不再只是系统亮暗。 */
    onThemeChanged: (listener) => {
      const handler = (_event, theme) => listener(theme);
      ipcRenderer.on('lemon-shell:theme', handler);
      return () => ipcRenderer.removeListener('lemon-shell:theme', handler);
    },
    /** 订阅最大化 / 全屏，用来切换还原图标。 */
    onWindowState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('lemon-chrome:window-state', handler);
      return () => ipcRenderer.removeListener('lemon-chrome:window-state', handler);
    },
  }),
);
