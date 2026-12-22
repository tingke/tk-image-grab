export type ImageSource =
  | 'img'
  | 'srcset'
  | 'picture'
  | 'background'
  | 'lazy'
  | 'page';

export interface ImageCandidate {
  url: string;
  /** 缩略图用的小图地址（微信图床改写原图后，预览仍用页面上加载过的低清档，避免侧边栏解码几十张大原图） */
  previewUrl?: string;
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
  page: '页面数据',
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
 *
 * 函数是异步的：同步采集完成后，还有一个「探测真实尺寸」阶段（用页面上
 * 的 Image 把候选真正加载一次取 naturalWidth/Height）。executeScript 会
 * 等待返回的 Promise，侧边栏拿到的是探测完尺寸的最终结果。
 *
 * 微信特殊处理：
 *   - 图片消息（图集）页只收 picture_page_info_list 清单——页面 DOM 里
 *     渲染的是水印变体（不同 hash），脚本数据里还有头像/二维码/封面裁切，
 *     全都收会把 5 张图扫出十几个候选；
 *   - 普通文章页把采集范围限定在 #js_content 内，跳过页框架的头像、
 *     二维码、封面与相关推荐数据。
 */
export async function collectPageImages(): Promise<ImageCandidate[]> {
  // 白名单用于「有扩展名但不是图片」的过滤。部分格式（heic/psd/tga 等）
  // 浏览器无法预览，但 downloads API 照常能存，因此一并纳入。
  const VALID_EXT = new RegExp(
    '^(?:jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|bmp|svg|ico|cur'
    + '|tiff?|heic|heif|jxl|tga|wbmp|ppm|pgm|pbm|pnm|dds|pcx'
    + '|psd|eps|ai|emf|wmf)$',
  );
  // wx_fmt 参数允许的图片格式值（微信图床的 URL 没有路径扩展名）
  const WX_FMT = /^(?:jpe?g|jpg|png|gif|webp|bmp|svg|avif|ico|tiff?)$/;
  const results: ImageCandidate[] = [];
  const seen = new Set<string>();
  // 需要探测真实尺寸的候选（尺寸未知，或微信图床——DOM 尺寸只是预览档）
  const probeSet = new Set<string>();
  // 微信 /0 原图改写失败时，回退到页面上真实加载过的低清档 URL
  const fallbacks = new Map<string, string>();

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

  function isQpic(url: string): boolean {
    try {
      return /(^|\.)qpic\.cn$/i.test(new URL(url).hostname);
    }
    catch {
      return false;
    }
  }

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

  /**
   * 微信图床（*.qpic.cn）规范化：
   *   - 强制 https（页面探测与侧边栏预览都不允许混合内容）
   *   - 路径末段是数字时改写为 /0（微信按 /640 等数字下发缩放档，
   *     /0 是未缩放的原图——筛选尺寸、下载画质都以它为准）
   *   - 去掉 tp=webp / wx_lazy / wxfrom 等只会影响下发格式的参数
   * 返回改写后的 URL；改写发生时调用方应记入 fallbacks。
   */
  function rewriteQpic(abs: string): string {
    try {
      const u = new URL(abs);
      u.protocol = 'https:';
      const seg = u.pathname.split('/');
      const last = seg[seg.length - 1] ?? '';
      if (/^\d+$/.test(last) && last !== '0')
        seg[seg.length - 1] = '0';
      u.pathname = seg.join('/');
      const drop = new Set(['tp', 'wx_lazy', 'wxfrom']);
      const keep: Array<[string, string]> = [];
      u.searchParams.forEach((v, k) => {
        if (!drop.has(k.toLowerCase()))
          keep.push([k, v]);
      });
      u.search = '';
      for (const [k, v] of keep) u.searchParams.append(k, v);
      return u.href;
    }
    catch {
      return abs;
    }
  }

  /** 预览用 URL：https 版、保留原数字缩放档（通常只有几十 KB） */
  function previewUrlOf(abs: string): string {
    try {
      const u = new URL(abs);
      u.protocol = 'https:';
      return u.href;
    }
    catch {
      return abs;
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

  function fmtOf(url: string): string {
    try {
      const fmt = (new URL(url).searchParams.get('wx_fmt') || '')
        .toLowerCase()
        .replace(/\+.+$/, '');
      return WX_FMT.test(fmt) ? fmt : '';
    }
    catch {
      return '';
    }
  }

  /**
   * 返回 URL 里的图片扩展名：优先取路径扩展名；微信图床没有路径扩展名，
   * 回落到 wx_fmt 参数。**不做合法性过滤**——合法性判断留在 push 里做。
   */
  function extOf(url: string): string {
    const m = /\.([a-z0-9]{2,5})$/i.exec(pathnameOf(url));
    if (m?.[1])
      return m[1]?.toLowerCase() ?? '';
    const fmt = fmtOf(url);
    return fmt === 'jpeg' || fmt === 'jpg' ? 'jpg' : fmt;
  }

  function nameOf(url: string, ext: string, index: number): string {
    try {
      const u = new URL(url);
      // 微信图床的路径是 /mmbiz_xxx/<hash>/<档位>，末段数字没有文件名，
      // 用 hash 段命名，避免整页图片全叫 image-001.jpg 且互不相同
      const parts = u.pathname.split('/').filter(Boolean);
      if (
        /(^|\.)qpic\.cn$/i.test(u.hostname)
        && parts.length >= 2
        && /^\d+$/.test(parts[parts.length - 1] ?? '')
      ) {
        const hash = parts[parts.length - 2] || '';
        if (hash) {
          const name = `${hash.slice(0, 80)}.${ext || 'jpg'}`
            .replace(/[\\/:*?"<>|]/g, '_');
          if (name.length > 1)
            return name;
        }
      }
      const base = decodeURIComponent(u.pathname)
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

  /**
   * opts.declared：尺寸来自页面数据（如微信图集的 width/height 字段），
   * 是原图的权威尺寸，无需再探测；
   * opts.strict：只收「铁证」图片（有图片扩展名 / wx_fmt / 微信图床），
   * 用于内联脚本扫描，避免把 js/css 接口地址当图片。
   */
  function push(
    rawUrl: string,
    source: ImageSource,
    width = 0,
    height = 0,
    alt = '',
    opts: { declared?: boolean; strict?: boolean } = {},
  ): void {
    const rawAbs = toAbs(rawUrl);
    if (!rawAbs)
      return;
    const url = isQpic(rawAbs) ? rewriteQpic(rawAbs) : rawAbs;
    if (url !== rawAbs)
      fallbacks.set(url, rawAbs);

    // 去重：http/https 与预览档/原图档经改写后都会收敛到同一个 URL。
    // 重复到达时若携带更可靠的尺寸，就地更新已有条目。
    if (seen.has(url) || seen.has(rawAbs)) {
      const existing = results.find(r => r.url === url);
      if (existing) {
        if (width > existing.width)
          existing.width = width;
        if (height > existing.height)
          existing.height = height;
        if (opts.declared && width > 0 && height > 0)
          probeSet.delete(existing.url);
      }
      return;
    }

    const ext = extOf(url);
    // 无扩展名的 URL 多为动态图片接口（如 /image?id=1），保留并兜底 jpg
    // 只有扩展名存在但明显不是图片时才丢弃
    if (ext && !VALID_EXT.test(ext))
      return;
    if (opts.strict && !ext && !isQpic(url))
      return;
    seen.add(rawAbs);
    seen.add(url);

    const trusted = !!opts.declared && width > 0 && height > 0;
    if (!trusted && ((!width || !height) || isQpic(url)))
      probeSet.add(url);

    const candidate: ImageCandidate = {
      url,
      filename: nameOf(url, ext, results.length),
      width,
      height,
      alt: alt.trim().slice(0, 120),
      source,
      ext: ext || 'jpg',
    };
    const preview = previewUrlOf(rawAbs);
    if (isQpic(url) && preview !== url)
      candidate.previewUrl = preview;
    results.push(candidate);
  }

  // ---- 0. 页面身份识别与微信图集（图片消息）数据 ----
  // executeScript 注入的 ISOLATED world 读不到页面 JS 挂的全局变量，
  // window 直读只在 MAIN world 或测试环境生效；因此还要从内联脚本文本
  // 里把 picture_page_info_list 解析出来（微信图集页一定有这段数据）。
  const isWxArticle = location.hostname === 'mp.weixin.qq.com';
  // 普通文章的正文都在 #js_content 里；页框架的头像/二维码/封面不在其中
  const contentEl = isWxArticle ? document.getElementById('js_content') : null;
  const gallery: Array<{ url: string; width: number; height: number }> = [];
  try {
    const w = typeof window !== 'undefined' ? (window as any) : null;
    const direct = w?.picture_page_info_list;
    if (Array.isArray(direct)) {
      for (const item of direct.slice(0, 100)) {
        if (!item)
          continue;
        const u = item.cdn_url || item.url || item.img_url;
        if (!u)
          continue;
        gallery.push({
          url: String(u),
          width: Math.round(Number(item.width)) || 0,
          height: Math.round(Number(item.height)) || 0,
        });
      }
    }
  }
  catch {}

  /**
   * 读取脚本数据里某个 key 的值（单/双引号字符串或裸数字 token）。
   * 微信的写法形如 width: '1920' * 1，引号里就是值本体。
   */
  function pickValue(
    text: string,
    i: number,
  ): { value: string; end: number } | null {
    while (i < text.length && /\s/.test(text[i] ?? ''))
      i += 1;
    const q = text[i];
    if (q === "'" || q === '"') {
      let j = i + 1;
      let value = '';
      while (j < text.length && text[j] !== q) {
        if (text[j] === '\\') {
          j += 1;
          value += text[j] ?? '';
          j += 1;
          continue;
        }
        value += text[j] ?? '';
        j += 1;
      }
      return { value, end: j };
    }
    let j = i;
    while (j < text.length && !/[\s,}*]/.test(text[j] ?? ''))
      j += 1;
    return { value: text.slice(i, j), end: j };
  }

  if (gallery.length === 0) {
    for (const s of document.querySelectorAll('script:not([src])')) {
      const text = s.textContent || '';
      if (!text || text.length > 4_000_000)
        continue;
      const keyRe = /picture_page_info_list\s*:\s*\[/g;
      let km: RegExpExecArray | null;
      while ((km = keyRe.exec(text)) !== null) {
        // 括号配平遍历整段清单；字符串内容整体跳过，避免其中的引号、
        // 花括号干扰深度。只认条目层级（深度 2）的 cdn_url/width/height，
        // 这样 watermark_info、share_cover 等嵌套结构不会混进来。
        let depth = 0;
        let cur: { url: string; width: number; height: number } | null = null;
        for (let i = km.index + km[0].length - 1; i < text.length; i++) {
          const ch = text[i];
          if (ch === undefined)
            break;
          if (ch === "'" || ch === '"') {
            i = pickValue(text, i)!.end;
            continue;
          }
          if (ch === '[' || ch === '{') {
            depth += 1;
            if (ch === '{' && depth === 2)
              cur = { url: '', width: 0, height: 0 };
            continue;
          }
          if (ch === ']' || ch === '}') {
            depth -= 1;
            if (depth <= 0)
              break;
            if (ch === '}' && depth === 1 && cur) {
              if (cur.url)
                gallery.push(cur);
              cur = null;
            }
            continue;
          }
          if (cur && depth === 2) {
            if (text.startsWith('cdn_url:', i)) {
              const v = pickValue(text, i + 8);
              if (v) {
                cur.url = v.value;
                i = v.end;
              }
            }
            else if (text.startsWith('width:', i)) {
              const v = pickValue(text, i + 6);
              if (v) {
                cur.width = Math.round(Number(v.value)) || 0;
                i = v.end;
              }
            }
            else if (text.startsWith('height:', i)) {
              const v = pickValue(text, i + 7);
              if (v) {
                cur.height = Math.round(Number(v.value)) || 0;
                i = v.end;
              }
            }
          }
        }
      }
    }
  }
  // 图集页只收清单：DOM 里渲染的水印变体、页框架头像/二维码全部跳过
  const galleryOnly = isWxArticle && gallery.length > 0;

  // ---- 1. img 标签：srcset 最大候选 / currentSrc / 懒加载属性 ----
  document.querySelectorAll('img').forEach((img) => {
    if (galleryOnly)
      return;
    if (contentEl && !contentEl.contains(img))
      return;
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
    // 懒加载图在真实浏览器里 currentSrc 常是 1×1 占位图（如微信的
    // blank.gif），真实地址在 data-src 里；占位图不值得单收一条
    const hasLazyAttr = LAZY_ATTRS.some(a => img.getAttribute(a));
    const isPlaceholder = hasLazyAttr && w > 0 && w <= 2;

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
    else if (fallbackSrc && !isPlaceholder) {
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
    if (galleryOnly)
      return;
    if (contentEl && !contentEl.contains(source))
      return;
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
    if (galleryOnly)
      continue;
    if (contentEl && !contentEl.contains(el))
      continue;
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

  // ---- 4. 页面 JS 数据 ----
  // 微信「图片消息」（图集）页不把正文图片写成 <img>，而是放在
  // window.picture_page_info_list 里由前端按需渲染成轮播，扫 DOM 只能
  // 看到已经滑到过的几张。这里直接读页面数据，一次拿全并带上声明尺寸。
  for (const item of gallery) {
    push(item.url, 'page', item.width, item.height, '', { declared: true });
  }

  // 通用兜底：扫描内联脚本文本里的图片 URL（扩展名或 wx_fmt 为准）。
  // 兼容 JSON 转义（https:\/\/x、\u002F）与 HTML 实体（&amp;）。
  // 微信页面一律跳过：正文图片已由 js_content / 图集清单覆盖，脚本里
  // 只有封面、水印变体、头像、二维码等噪音。
  const URL_RE = /(?:https?:)?\/\/[^\s"'<>`\\|]{16,}/g;
  const scriptEls = isWxArticle
    ? []
    : Array.from(document.querySelectorAll('script:not([src])'));
  scriptEls.forEach((s) => {
    const raw = s.textContent || '';
    if (!raw || raw.length > 4_000_000)
      return;
    const text = raw.replace(/\\u002f/gi, '/').replace(/\\\//g, '/');
    URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_RE.exec(text)) !== null) {
      let u = m[0]
        .replace(/&amp;/g, '&')
        .replace(/[.,;:!?)\]}'"]+$/, '');
      if (u.startsWith('//'))
        u = location.protocol + u;
      push(u, 'page', 0, 0, '', { strict: true });
    }
  });

  // ---- 5. 探测真实尺寸 ----
  // DOM 的 naturalWidth 只是「当前加载的那一档」：微信给 <img> 下发的是
  // /640 缩放档，srcset 命中的也未必是最大档。直接拿它做尺寸筛选会把
  // 原图误杀（表现为"设了最小宽度，大图反而被过滤"）。这里在页面上下文
  // 用 Image 把候选真正加载一次取 naturalWidth/Height——不经过 canvas，
  // 跨域图片的尺寸也可以读。
  if (typeof Image !== 'undefined' && probeSet.size > 0) {
    const list = [...probeSet].slice(0, 160);
    const deadline = Date.now() + 15_000;
    let cursor = 0;
    const byUrl = new Map<string, ImageCandidate>();
    for (const r of results) byUrl.set(r.url, r);

    function probeOne(
      url: string,
      timeout: number,
    ): Promise<{ w: number; h: number } | null> {
      return new Promise((resolve) => {
        const im = new Image();
        let settled = false;
        const timer = setTimeout(finish, timeout);
        function finish(): void {
          if (settled)
            return;
          settled = true;
          clearTimeout(timer);
          im.onload = null;
          im.onerror = null;
          resolve(im.naturalWidth > 0
            ? { w: im.naturalWidth, h: im.naturalHeight }
            : null);
        }
        im.onload = finish;
        im.onerror = finish;
        im.src = url;
      });
    }

    async function worker(): Promise<void> {
      while (cursor < list.length && Date.now() < deadline) {
        const url = list[cursor]!;
        cursor += 1;
        // 单张超时随剩余预算收缩，保证整体扫描时长有硬上限
        const budget = Math.min(8000, Math.max(1500, deadline - Date.now()));
        const dims = await probeOne(url, budget);
        const rec = byUrl.get(url);
        if (!rec)
          continue;
        if (dims) {
          rec.width = dims.w;
          rec.height = dims.h;
        }
        else if (fallbacks.has(url)) {
          // /0 原图拉取失败 → 回退到页面上真实加载过的那一档；
          // 统一取 https 版本，避免扩展页预览被混合内容拦截
          const fb = previewUrlOf(fallbacks.get(url)!);
          const ext = extOf(fb);
          // 回退档也要探测真实尺寸：否则 width/height 留 0，筛选按
          // 「尺寸未知」放行，300px 的低清档会混进大图结果里
          const fbDims = await probeOne(fb, budget);
          rec.url = fb;
          rec.filename = nameOf(fb, ext, results.indexOf(rec));
          rec.ext = ext || 'jpg';
          delete rec.previewUrl;
          if (fbDims) {
            rec.width = fbDims.w;
            rec.height = fbDims.h;
          }
        }
      }
    }

    try {
      await Promise.all(Array.from({ length: 8 }, () => worker()));
    }
    catch {
      // 探测失败不阻塞采集结果，尺寸留空照常展示
    }
  }

  return results;
}
