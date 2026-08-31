// 验证采集函数的自包含性与采集正确性。
//
// 关键点：用与 browser.scripting.executeScript({ func }) 完全相同的方式——
// 只取函数源码字符串再重建一个孤立副本——来调用采集函数。这样一旦函数体
// 引用了模块作用域的任何值，这里必然抛 ReferenceError，把只在浏览器里才会
// 暴露的 bug 提前拦在本地。
//
// 运行：pnpm test:collect
import { JSDOM } from 'jsdom';
import { collectPageImages } from '../utils/collect-images.ts';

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
</body></html>`;

const dom = new JSDOM(html, { url: 'https://example.com/album' });
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);

// 模拟 executeScript：丢弃模块作用域，只保留函数源码
const revived = new Function(`return (${collectPageImages.toString()})`)();

let results;
try {
  results = revived();
}
catch (error) {
  console.error('✗ 采集函数执行失败——几乎一定是引用了模块作用域的值');
  console.error(`  ${error.name}: ${error.message}`);
  process.exit(1);
}

const urls = results.map(r => r.url);
const has = suffix => urls.some(u => u.endsWith(suffix));
const find = suffix => results.find(r => r.url.endsWith(suffix));

// 2x 是密度而非像素宽度，不能把 2000 当宽度写进结果
const b2x = find('/photos/b@2x.png');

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
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok)
    failed += 1;
}

console.log(`\n共采集 ${results.length} 条：`);
for (const r of results) {
  console.log(`  [${r.source.padEnd(10)}] ${r.filename}  ${r.width}×${r.height}`);
}

if (failed) {
  console.error(`\n${failed} 项检查未通过`);
  process.exit(1);
}
console.log('\n全部通过');
