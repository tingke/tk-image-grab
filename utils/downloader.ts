import type { ImageCandidate } from './collect-images';

export type ConvertTarget = 'original' | 'jpeg' | 'png' | 'webp';

export const CONVERT_LABEL: Record<ConvertTarget, string> = {
  original: '原格式',
  jpeg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
};

/** 扩展名 → 目标格式的映射，用于转码后改写文件名 */
const TARGET_EXT: Record<Exclude<ConvertTarget, 'original'>, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
};

export interface DownloadFailure {
  url: string;
  filename: string;
  error: string;
}

export interface DownloadProgress {
  total: number;
  dispatched: number;
  failed: DownloadFailure[];
  /** 转码失败、已自动回退为原图的张数 */
  downgraded: number;
}

export interface DownloadOptions {
  folder: string;
  concurrency?: number;
  convert?: ConvertTarget;
  quality?: number;
  onProgress?: (progress: DownloadProgress) => void;
}

function replaceExt(filename: string, ext: string): string {
  return /\.[^.]+$/.test(filename)
    ? filename.replace(/\.[^.]+$/, `.${ext}`)
    : `${filename}.${ext}`;
}

/**
 * 把 URL 直接交给浏览器的 downloads API。
 *
 * 这是本实现对旧版最关键的修正：downloads 是特权 API，不受页面 CORS 约束，
 * 且会自动携带目标站点的 cookies 与 Referer，因此不会像在扩展页面里 fetch
 * 那样因缺少 CORS 头而静默失败。
 *
 * 仅当需要格式转换时才不得不 fetch（转码必须先拿到像素）。此时依赖已声明的
 * host_permissions 豁免跨域；一旦失败会自动回退到上面的原图直接下载路径。
 */
async function convertImage(
  url: string,
  target: Exclude<ConvertTarget, 'original'>,
  quality: number,
): Promise<Blob> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok)
    throw new Error(`HTTP ${res.status}`);

  const source = await res.blob();
  const bitmap = await createImageBitmap(source);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx)
      throw new Error('无法创建画布上下文');

    // JPEG 不支持透明通道，先铺白底，否则透明区域会变黑
    if (target === 'jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    }
    ctx.drawImage(bitmap, 0, 0);

    return await canvas.convertToBlob({ type: `image/${target}`, quality });
  }
  finally {
    bitmap.close();
  }
}

async function downloadOne(
  image: ImageCandidate,
  folder: string,
  convert: ConvertTarget,
  quality: number,
): Promise<{ downgraded: boolean }> {
  const save = async (url: string, filename: string): Promise<void> => {
    await browser.downloads.download({
      url,
      filename: `${folder}/${filename}`,
      conflictAction: 'uniquify',
      saveAs: false,
    });
  };

  if (convert === 'original') {
    await save(image.url, image.filename);
    return { downgraded: false };
  }

  const targetName = replaceExt(image.filename, TARGET_EXT[convert]);
  let blobUrl = '';
  try {
    const blob = await convertImage(image.url, convert, quality);
    blobUrl = URL.createObjectURL(blob);
    await save(blobUrl, targetName);
    return { downgraded: false };
  }
  catch {
    // 转码失败（SVG 不可解码、动图、超大图、fetch 被拒等）→ 退回原图
    await save(image.url, image.filename);
    return { downgraded: true };
  }
  finally {
    // 下载已由浏览器接管后再释放，避免 blob 过早失效
    if (blobUrl)
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  }
}

export async function downloadImages(
  images: ImageCandidate[],
  options: DownloadOptions,
): Promise<DownloadProgress> {
  const {
    folder,
    concurrency = 6,
    convert = 'original',
    quality = 0.92,
    onProgress,
  } = options;

  const queue = [...images];
  const failed: DownloadFailure[] = [];
  let downgraded = 0;
  let dispatched = 0;

  // 注册 url → 归档路径 映射（见 background 的 onDeterminingFilename）。
  // 必须在任何 download() 发起前完成，否则 Content-Disposition 会抢先
  // 把文件按服务器名（如 0.jpeg）平铺进下载根目录。
  try {
    const names: Record<string, string> = {};
    for (const image of images) names[image.url] = `${folder}/${image.filename}`;
    await browser.runtime.sendMessage({
      type: 'imagegrab:register-names',
      names,
    });
  }
  catch {
    // background 未就绪等场景：下载照常进行，仅丢失强制命名
  }

  function report(): void {
    onProgress?.({
      total: images.length,
      dispatched,
      failed: [...failed],
      downgraded,
    });
  }

  async function worker(): Promise<void> {
    for (;;) {
      const image = queue.shift();
      if (!image)
        return;
      try {
        const result = await downloadOne(image, folder, convert, quality);
        if (result.downgraded)
          downgraded += 1;
      }
      catch (error) {
        failed.push({
          url: image.url,
          filename: image.filename,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      dispatched += 1;
      report();
    }
  }

  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, () => worker()),
  );
  report();
  return { total: images.length, dispatched, failed, downgraded };
}

/** 默认归档子目录名：YYYYMMDD-HHmm 时间戳 */
export function defaultFolderName(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/**
 * 生成归档子目录名：ImageGrab/{自定义名或时间戳}。
 * 自定义名只保留文件名安全字符，非法字符替换为下划线。
 */
export function buildFolderName(custom?: string): string {
  const name = (custom || '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80);
  return `ImageGrab/${name || defaultFolderName()}`;
}

export async function openDownloadsFolder(): Promise<void> {
  await browser.downloads.showDefaultFolder();
}
