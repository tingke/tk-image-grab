// 验证采集函数的自包含性与采集正确性。
//
// 关键点：用与 browser.scripting.executeScript({ func }) 完全相同的方式——
// 只取函数源码字符串再重建一个孤立副本——来调用采集函数。这样一旦函数体
// 引用了模块作用域的任何值，这里必然抛 ReferenceError，把只在浏览器里才会
// 暴露的 bug 提前拦在本地。
//
// 运行：pnpm test:collect（需要 Node ≥ 22.6，可用 nvm 切换：
//   nvm use 24 && pnpm test:collect）
import { JSDOM } from 'jsdom';
import { collectPageImages } from '../utils/collect-images.ts';

// 模拟 executeScript：丢弃模块作用域，只保留函数源码
const revived = new Function(`return (${collectPageImages.toString()})`)();

async function runInDom(html, url, { windowVars = {} } = {}) {
  const dom = new JSDOM(html, { url });
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  // 采集函数会读 window.picture_page_info_list；Node 里没有 Image，
  // 尺寸探测阶段会自动跳过（typeof Image === 'undefined' 守卫）。
  // jsdom 默认不执行内联脚本，页面数据需手动挂到 window 上，
  // 脚本文本本身仍留在 DOM 里，供内联脚本扫描 / 图集解析用例检查。
  for (const [k, v] of Object.entries(windowVars)) dom.window[k] = v;
  globalThis.window = dom.window;
  return revived();
}

// ==================================================================
// 用例 1：普通页面（非微信）——各来源采集、去重、图床改写
// ==================================================================
const html = `<!doctype html>
<html><body>
  <img src="/photos/a.jpg" alt="plain">
  <img src="/photos/b.png" srcset="/photos/b@1x.png 1x, /photos/b@2x.png 2x" alt="srcset">
  <img data-src="/photos/lazy.webp" alt="lazy">
  <img data-srcset="/photos/ls@1x.jpg 1x, /photos/ls@2x.jpg 2x" alt="lazy set">
  <picture><source srcset="/photos/pic.avif"></picture>
  <div style="background-image: url('/photos/bg.gif')"></div>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="inline">
  <img src="/photos/logo.xyz" alt="not an image">
  <img src="https://mmbiz.qpic.cn/mmbiz_jpg/DOMhash999/640?wx_fmt=jpeg" alt="wx preview">
  <script>
    window.picture_page_info_list = [
      { cdn_url: 'http://mmbiz.qpic.cn/mmbiz_png/ABC123hash/640?wx_fmt=png', width: '2484', height: '3312' },
      { cdn_url: '', width: '0', height: '0' },
    ];
    var tpl = "https://cdn.example.com/gallery/hero-1.jpg";
    var notImg = "https://res.wx.qq.com/assets/common/app-abc.js";
    var rel = "//mmbiz.qpic.cn/mmbiz_jpg/DEF456hash/0?wx_fmt=jpeg";
    var escaped = "https:\\/\\/mmbiz.qpic.cn\\/sz_mmbiz_gif\\/GHI789hash\\/0?wx_fmt=gif";
  </script>
</body></html>`;

const results = await runInDom(html, 'https://example.com/album', {
  windowVars: {
    picture_page_info_list: [
      { cdn_url: 'http://mmbiz.qpic.cn/mmbiz_png/ABC123hash/640?wx_fmt=png', width: '2484', height: '3312' },
    ],
  },
});

const urls = results.map(r => r.url);
const has = suffix => urls.some(u => u.endsWith(suffix));
const find = suffix => results.find(r => r.url.endsWith(suffix));

// 2x 是密度而非像素宽度，不能把 2000 当宽度写进结果
const b2x = find('/photos/b@2x.png');
// 微信图床：预览档 /640 必须改写成原图档 /0
const wxEntry = find('DOMhash999/0?wx_fmt=jpeg');
const wxAlbum = find('ABC123hash/0?wx_fmt=png');
const wxRel = find('DEF456hash/0?wx_fmt=jpeg');
const wxGif = find('GHI789hash/0?wx_fmt=gif');
const allHttps = urls.every(u => !u.startsWith('http://'));

const checks = [
  ['结果非空', results.length > 0],
  ['采集到普通 img', has('/photos/a.jpg')],
  ['srcset 取最高档 2x', has('/photos/b@2x.png')],
  ['2x 不伪装成像素宽度', b2x ? b2x.width === 0 : true],
  ['srcset 不重复产出 src', !has('/photos/b.png')],
  ['采集到懒加载 data-src', has('/photos/lazy.webp')],
  ['懒加载 srcset 取最高档', has('/photos/ls@2x.jpg')],
  ['采集到 picture source', has('/photos/pic.avif')],
  ['采集到 CSS 背景图', has('/photos/bg.gif')],
  ['排除 data URI', !urls.some(u => u.startsWith('data:'))],
  ['排除非图片扩展名', !has('/photos/logo.xyz')],
  ['URL 去重', new Set(urls).size === urls.length],
  ['每条都有 filename', results.every(r => r.filename.length > 0)],
  ['每条都有 ext', results.every(r => r.ext.length > 0)],
  ['每条都有 source', results.every(r => r.source.length > 0)],
  // ---- 微信图集 / 图床 ----
  ['微信预览档改写为原图 /0', !!wxEntry],
  ['图集页面数据采集（picture_page_info_list）', !!wxAlbum],
  ['图集条目带声明尺寸', wxAlbum ? wxAlbum.width === 2484 && wxAlbum.height === 3312 : false],
  ['wx_fmt 推断扩展名', wxAlbum ? wxAlbum.ext === 'png' : false],
  ['微信图床用 hash 命名', wxAlbum ? wxAlbum.filename === 'ABC123hash.png' : false],
  ['原图档带低清 previewUrl', wxAlbum ? wxAlbum.previewUrl?.endsWith('ABC123hash/640?wx_fmt=png') : false],
  ['http 图床链接升级为 https', allHttps],
  ['内联脚本扫描到扩展名图片', has('hero-1.jpg')],
  ['脚本扫描忽略非图片资源', !has('app-abc.js')],
  ['协议相对链接可采集', !!wxRel],
  ['JSON 转义 URL 可还原', !!wxGif],
  ['DOM 预览与页面数据收敛为一条', urls.filter(u => u.includes('DOMhash999')).length === 1],
];

// ==================================================================
// 用例 2：微信「图片消息」（图集）页——只收清单，水印/头像/二维码全排除
//
// 真实页面结构：正文 DOM 渲染的是水印变体（不同 hash），脚本数据里
// picture_page_info_list 才是 5 张原图清单。ISOLATED world 读不到页面
// 全局，必须能从内联脚本文本解析出清单。
// ==================================================================
const wxGalleryHtml = `<!doctype html>
<html><body>
  <div id="js_content">
    <img src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/WMhash111/0?wx_fmt=jpeg" alt="水印变体">
  </div>
  <div id="profile">
    <img src="http://mmbiz.qpic.cn/sz_mmbiz_png/AVATARhash/0?wx_fmt=png" alt="头像">
  </div>
  <script>
    var __setConfig = {
      picture_page_info_list: [
        {
          cdn_url: 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/GAL1hash/0?wx_fmt=jpeg',
          width: '1920' * 1,
          height: '4267' * 1,
          theme_color: 'rgb(8,17,34)',
          watermark_info: { cdn_url: 'http://mmbiz.qpic.cn/mmbiz_jpg/WMhash222/0?wx_fmt=jpeg' },
          share_cover: { cdn_url: '', width: '0' * 1, height: '0' * 1 },
        },
        {
          cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/GAL2hash/0?wx_fmt=jpeg',
          width: 2560 * 1,
          height: 1395 * 1,
        },
        { cdn_url: '', width: '0' * 1, height: '0' * 1 },
      ],
      og_image: "https:\\/\\/mmbiz.qpic.cn\\/sz_mmbiz_jpg\\/COVERhash\\/0?wx_fmt=jpeg",
    };
  </script>
</body></html>`;

const wxGallery = await runInDom(wxGalleryHtml, 'https://mp.weixin.qq.com/s/album1');
const wxUrls = wxGallery.map(r => r.url);
const gal1 = wxGallery.find(r => r.url.includes('GAL1hash'));
const gal2 = wxGallery.find(r => r.url.includes('GAL2hash'));

checks.push(
  // ---- 图集页只收清单 ----
  ['图集：脚本数据解析出清单（无 window 全局）', !!gal1 && !!gal2],
  ['图集：条目带声明尺寸 1920×4267', gal1 ? gal1.width === 1920 && gal1.height === 4267 : false],
  ['图集：条目带声明尺寸 2560×1395', gal2 ? gal2.width === 2560 && gal2.height === 1395 : false],
  ['图集：DOM 水印变体被排除', !wxUrls.some(u => u.includes('WMhash111'))],
  ['图集：脚本里的水印档被排除', !wxUrls.some(u => u.includes('WMhash222'))],
  ['图集：头像被排除', !wxUrls.some(u => u.includes('AVATARhash'))],
  ['图集：封面（og:image 转义）被排除', !wxUrls.some(u => u.includes('COVERhash'))],
  ['图集：空 cdn_url 条目被跳过', wxGallery.length === 2],
  ['图集：source 标记为页面数据', wxGallery.every(r => r.source === 'page')],
);

// ==================================================================
// 用例 3：微信普通文章页——只收 #js_content 内的图片
// ==================================================================
const wxArticleHtml = `<!doctype html>
<html><body>
  <div id="js_content">
    <img src="https://res.wx.qq.com/blank.gif" data-src="https://mmbiz.qpic.cn/mmbiz_jpg/BODYhash1/640?wx_fmt=jpeg">
    <img src="https://res.wx.qq.com/blank.gif" data-src="https://mmbiz.qpic.cn/mmbiz_jpg/BODYhash2/640?wx_fmt=jpeg">
  </div>
  <div id="profile">
    <img src="http://mmbiz.qpic.cn/sz_mmbiz_png/AVATARhash/0?wx_fmt=png" alt="头像">
  </div>
  <script>
    var msg_cdn_url = "https://mmbiz.qpic.cn/sz_mmbiz_jpg/COVERhash/0?wx_fmt=jpeg";
    var related = [{ cover: "https://mmbiz.qpic.cn/mmbiz_jpg/RELhash/640?wx_fmt=jpeg" }];
  </script>
</body></html>`;

const wxArticle = await runInDom(wxArticleHtml, 'https://mp.weixin.qq.com/s/article1');
const wxAUrls = wxArticle.map(r => r.url);

checks.push(
  // ---- 文章页限定正文区域 ----
  ['文章：采集 js_content 内 data-src', wxAUrls.filter(u => u.includes('BODYhash')).length === 2],
  ['文章：正文外头像被排除', !wxAUrls.some(u => u.includes('AVATARhash'))],
  ['文章：脚本里的封面被排除', !wxAUrls.some(u => u.includes('COVERhash'))],
  ['文章：脚本里的相关推荐被排除', !wxAUrls.some(u => u.includes('RELhash'))],
);

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok)
    failed += 1;
}

console.log(`\n用例1 普通页面 共采集 ${results.length} 条：`);
for (const r of results) {
  console.log(
    `  [${r.source.padEnd(10)}] ${r.filename}  ${r.width}×${r.height}`,
  );
}
console.log(`\n用例2 微信图集 共采集 ${wxGallery.length} 条：`);
for (const r of wxGallery) {
  console.log(
    `  [${r.source.padEnd(10)}] ${r.filename}  ${r.width}×${r.height}`,
  );
}
console.log(`\n用例3 微信文章 共采集 ${wxArticle.length} 条：`);
for (const r of wxArticle) {
  console.log(
    `  [${r.source.padEnd(10)}] ${r.filename}  ${r.width}×${r.height}`,
  );
}

if (failed) {
  console.error(`\n${failed} 项检查未通过`);
  process.exit(1);
}
console.log('\n全部通过');
