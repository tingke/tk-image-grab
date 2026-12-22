export default defineBackground(() => {
  // 点击扩展图标时打开侧边栏。Firefox 用 sidebar_action，无此 API，静默跳过。
  const sidePanel = (browser as any).sidePanel;
  if (sidePanel?.setPanelBehavior) {
    sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch(() => {});
  }

  // ---- 归档文件名强制 ----
  // qpic 等图床会在响应头里带 Content-Disposition: filename="0.jpeg"，
  // Chromium 用它覆盖 downloads.download() 传入的 filename 参数，且把
  // ImageGrab/<文件夹>/ 子目录一起丢弃，导致文件平铺进下载根目录。
  // 侧边栏在发起下载前把 url → 归档路径 的映射发过来，这里在文件名
  // 确定阶段强制改回。
  const STORE_KEY = 'downloadNames';
  const nameByUrl = new Map<string, string>();
  let namesLoaded = false;

  const session = (browser.storage as any).session as
    | undefined
    | {
        get: (key: string) => Promise<Record<string, unknown>>;
        set: (value: Record<string, unknown>) => Promise<void>;
      };

  async function loadNames(): Promise<void> {
    if (!session)
      return;
    try {
      const stored = await session.get(STORE_KEY);
      const names = stored?.[STORE_KEY] as Record<string, string> | undefined;
      if (names)
        for (const [url, filename] of Object.entries(names))
          nameByUrl.set(url, filename);
    }
    catch {}
    finally {
      namesLoaded = true;
    }
  }

  // Service worker 随时可能被回收重启，映射同时落一份 storage.session，
  // 重启后先从那里恢复，保证整批下载进行到一半也不丢映射。
  void loadNames();

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const data = msg as { type?: string; names?: Record<string, string> };
    if (data?.type !== 'imagegrab:register-names' || !data.names)
      return;
    for (const [url, filename] of Object.entries(data.names))
      nameByUrl.set(url, filename);
    session?.set({ [STORE_KEY]: Object.fromEntries(nameByUrl) }).catch(
      () => {},
    );
  });

  const downloadsApi = browser.downloads as any;
  if (typeof downloadsApi?.onDeterminingFilename?.addListener !== 'function')
    return; // Firefox 无此事件，靠 download() 的 filename 参数兜底

  downloadsApi.onDeterminingFilename.addListener(
    (
      item: { url?: string; finalUrl?: string; filename?: string },
      suggest: (s: { filename?: string; conflictAction?: string }) => void,
    ) => {
      const filename = (item.url ? nameByUrl.get(item.url) : undefined)
        ?? (item.finalUrl ? nameByUrl.get(item.finalUrl) : undefined);
      if (filename) {
        suggest({ filename, conflictAction: 'uniquify' });
        return true;
      }
      if (!namesLoaded) {
        // 映射恢复还在进行中：等它完成后要么强制改名，要么按默认命名放行
        void Promise.resolve().then(async () => {
          await loadNames();
          const late = (item.url ? nameByUrl.get(item.url) : undefined)
            ?? (item.finalUrl ? nameByUrl.get(item.finalUrl) : undefined);
          suggest(
            late ? { filename: late, conflictAction: 'uniquify' } : {},
          );
        });
        return true;
      }
      return false; // 非本扩展发起的下载，不干预
    },
  );
});
