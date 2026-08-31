export type ImageSource = 'img' | 'srcset' | 'picture' | 'background' | 'lazy';

export interface ImageCandidate {
  url: string;
  filename: string;
  width: number;
  height: number;
  alt: string;
  source: ImageSource;
  ext: string;
}

export const SOURCE_LABEL: Record<ImageSource, string> = {
  img: 'img',
  srcset: '高清',
  picture: 'picture',
  background: '背景图',
  lazy: '懒加载',
};

/**
 * 在页面上下文执行的采集函数。
 *
 * 关键约束：此函数会被 `scripting.executeScript({ func })` 用 toString()
 * 序列化后注入，注入的是一个孤立的字符串副本——外层模块的任何东西都不存在。
 * 因此函数体必须完全自包含：
 *   - 所有常量与 helper 一律定义在函数内部（含 VALID_EXT，曾因漏掉它而在
 *     页面上下文抛 ReferenceError，导致扫描结果永远为空）
 *   - 不得引用模块作用域的任何值
 *   - 类型标注可以，编译后会被擦除
 *
 * 改动此函数后，请用 `pnpm test:collect` 验证自包含性。
 */
export function collectPageImages(): ImageCandidate[] {
  // 白名单用于「有扩展名但不是图片」的过滤。部分格式（heic/psd/tga 等）
  // 浏览器无法预览，但 downloads API 照常能存，因此一并纳入。
  const VALID_EXT = new RegExp(
    '^(?:jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|bmp|svg|ico|cur'
    + '|tiff?|heic|heif|jxl|tga|wbmp|ppm|pgm|pbm|pnm|dds|pcx'
    + '|psd|eps|ai|emf|wmf)$',
  );
  const results: ImageCandidate[] = [];
  const seen = new Set<string>();

  const LAZY_ATTRS = [
    'data-src',
    'data-original',
    'data-lazy-src',
    'data-lazy',
    'data-echo',
    'data-url',
    'data-image',
    'data-hi-res-src',
    'data-full-src',
  ];

  function toAbs(u: string): string {
    const raw = (u || '').trim().replace(/^['"]|['"]$/g, '');
    if (!raw || raw.startsWith('data:') || raw.startsWith('about:'))
      return '';
    try {
      const abs = new URL(raw, location.href);
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:')
        return '';
      abs.hash = '';
      return abs.href;
    }
    catch {
      return '';
    }
  }

  function pathnameOf(url: string): string {
    try {
      return new URL(url).pathname;
    }
    catch {
      return '';
    }
  }

  /**
   * 返回 URL 里的原始扩展名，**不做合法性过滤**。
   * 合法性判断留在 push 里做——这里若对白名单外的扩展名返回空串，
   * 调用方就无法区分"没有扩展名"与"扩展名不是图片"，
   * 会把 /logo.xyz 误当成动态图片接口放行。
   */
  function extOf(url: string): string {
    const m = /\.([a-z0-9]{2,5})$/i.exec(pathnameOf(url));
    return m?.[1]?.toLowerCase() ?? '';
  }

  function nameOf(url: string, ext: string, index: number): string {
    try {
      const base = decodeURIComponent(pathnameOf(url))
        .split('/')
        .filter(Boolean)
        .pop() || '';
      if (base && /\.[a-z0-9]{2,5}$/i.test(base)) {
        return base.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
      }
    }
    catch {}
    return `image-${String(index + 1).padStart(3, '0')}.${ext || 'jpg'}`;
  }

  /**
   * 解析 srcset。两种 descriptor 语义不同，必须分开存：
   *   `800w` → 真实像素宽度
   *   `2x`   → 像素密度，不含绝对尺寸
   * 早期版本把 2x 乘 1000 当宽度用于排序，结果把密度伪装成了像素尺寸，
   * 界面上出现了 "2000×0" 这种假数据。
   */
  function parseSrcset(
    srcset: string,
  ): Array<{ url: string; width: number; density: number }> {
    const out: Array<{ url: string; width: number; density: number }> = [];
    for (const part of srcset.split(',')) {
      const seg = part.trim().split(/\s+/).filter(Boolean);
      const url = seg[0];
      if (!url)
        continue;
      const desc = seg[1] ?? '';
      const mw = /^(\d+)w$/.exec(desc);
      const mx = /^(\d+(?:\.\d+)?)x$/.exec(desc);
      out.push({
        url,
        width: mw ? Number(mw[1] ?? 0) : 0,
        density: mx ? Number(mx[1] ?? 1) : 0,
      });
    }
    return out;
  }

  /** 先比真实宽度，宽度都未知时再比密度 */
  function largest(
    cands: Array<{ url: string; width: number; density: number }>,
  ): { url: string; width: number; density: number } | null {
    let best: { url: string; width: number; density: number } | null = null;
    for (const cand of cands) {
      if (!best) {
        best = cand;
        continue;
      }
      if (cand.width !== best.width) {
        if (cand.width > best.width)
          best = cand;
      }
      else if (cand.density > best.density) {
        best = cand;
      }
    }
    return best;
  }

  function push(
    rawUrl: string,
    source: ImageSource,
    width = 0,
    height = 0,
    alt = '',
  ): void {
    const url = toAbs(rawUrl);
    if (!url || seen.has(url))
      return;
    const ext = extOf(url);
    // 无扩展名的 URL 多为动态图片接口（如 /image?id=1），保留并兜底 jpg
    // 只有扩展名存在但明显不是图片时才丢弃
    if (ext && !VALID_EXT.test(ext))
      return;
    seen.add(url);
    results.push({
      url,
      filename: nameOf(url, ext, results.length),
      width,
      height,
      alt: alt.trim().slice(0, 120),
      source,
      ext: ext || 'jpg',
    });
  }

  // ---- 1. img 标签：srcset 最大候选 / currentSrc / 懒加载属性 ----
  document.querySelectorAll('img').forEach((img) => {
    const alt = img.getAttribute('alt') || '';
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;

    // 三类来源互斥，避免同一个 img 同时产出 srcset 与 src 两条重复项
    const srcset = img.getAttribute('srcset') || '';
    const lazySrcset
      = img.getAttribute('data-srcset')
        || img.getAttribute('data-lazy-srcset')
        || '';
    const fallbackSrc = img.currentSrc || img.src || '';

    if (srcset) {
      const best = largest(parseSrcset(srcset));
      if (best)
        push(best.url, 'srcset', best.width || w, best.width ? 0 : h, alt);
      else if (fallbackSrc)
        push(fallbackSrc, 'img', w, h, alt);
    }
    else if (lazySrcset) {
      const best = largest(parseSrcset(lazySrcset));
      if (best)
        push(best.url, 'lazy', best.width, 0, alt);
    }
    else if (fallbackSrc) {
      push(fallbackSrc, 'img', w, h, alt);
    }

    for (const attr of LAZY_ATTRS) {
      const v = img.getAttribute(attr);
      if (v)
        push(v, 'lazy', 0, 0, alt);
    }
  });

  // ---- 2. picture > source ----
  document.querySelectorAll('source').forEach((source) => {
    const srcset = source.getAttribute('srcset') || '';
    if (!srcset)
      return;
    const best = largest(parseSrcset(srcset));
    if (best)
      push(best.url, 'picture', best.width, 0, '');
  });

  // ---- 3. CSS background-image ----
  // getComputedStyle 是重操作，限制遍历规模避免大页面卡死
  const bgRe = /url\(['"]?([^'")]+)['"]?\)/g;
  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'HEAD',
    'META',
    'LINK',
    'TITLE',
    'BASE',
    'NOSCRIPT',
  ]);
  const all = Array.from(document.querySelectorAll('*')).slice(0, 8000);
  for (const el of all) {
    if (SKIP_TAGS.has(el.tagName))
      continue;
    let bg = '';
    try {
      bg = getComputedStyle(el).backgroundImage || '';
    }
    catch {
      continue;
    }
    if (!bg || bg === 'none' || !bg.includes('url('))
      continue;
    bgRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = bgRe.exec(bg)) !== null) {
      const bgUrl = m[1];
      if (bgUrl)
        push(bgUrl, 'background');
    }
  }

  return results;
}
