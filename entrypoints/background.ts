export default defineBackground(() => {
  // 点击扩展图标时打开侧边栏。Firefox 用 sidebar_action，无此 API，静默跳过。
  const sidePanel = (browser as any).sidePanel;
  if (sidePanel?.setPanelBehavior) {
    sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch(() => {});
  }
});
