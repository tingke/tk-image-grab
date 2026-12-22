# ImageGrab

[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)
[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-ImageGrab-7c3aed?logo=googlechrome)](https://chromewebstore.google.com/detail/imagegrab)

**ImageGrab** 是一款 Chrome 浏览器扩展，一键扫描当前页面所有图片，按分辨率、格式、URL 关键词智能筛选后批量下载归档。

侧边栏交互，暗色主题，零配置即用。

## 功能一览

| 功能 | 说明 |
|---|---|
| **全面采集** | 覆盖 `<img>` src/srcset、`<picture>`、CSS `background-image`、9 种懒加载 `data-*` 属性 |
| **页面数据采集** | 扫描内联脚本里的图片数据：微信公众号图集（`picture_page_info_list`，正文轮播只渲染部分也能一次抓全，且只收清单原图——水印变体、头像、二维码不混入）、JSON 数据接口等 |
| **微信正文限定** | 微信普通文章页只收 `#js_content` 正文内的图片，页框架的头像、二维码、封面与相关推荐数据一律跳过 |
| **微信原图** | 微信图床（qpic.cn）的 `/640` 等缩放档自动改写为 `/0` 原图，并探测真实像素尺寸，缩略图仍用低清档保证侧边栏流畅 |
| **分辨率筛选** | 预设档位（不限 / 480p / 720p / 1080p / 2K / 4K）与自定义最小宽高联动：点预设自动填入输入框，手改输入框自动匹配/取消档位高亮 |
| **格式过滤** | 支持 JPEG/PNG/GIF/WebP/AVIF/SVG/APNG/HEIC/HEIF/JXL 等 20+ 格式，可多选 |
| **URL 筛选** | 按关键词包含或排除，逗号分隔多条件 |
| **格式转换** | 下载时可选转为 JPG / PNG / WebP，带质量参数（OffscreenCanvas 转码） |
| **布局切换** | 两列网格 / 三列网格 / 紧凑列表三种视图 |
| **选择操作** | 全选、反选、清空，支持单张勾选 |
| **批量下载** | `downloads` API 直传浏览器，6 并发队列，自动归档到 `ImageGrab/<文件夹>`，文件夹名默认时间戳、可自定义，失败回退原图 |

## 安装

### Chrome Web Store（推荐）

> 商店链接待补充审核通过后填入

### 开发版加载

```bash
git clone git@github.com:tingke/tk-image-grab.git
cd tk-image-grab
pnpm install
pnpm build
```

1. 打开 `chrome://extensions/`
2. 开启「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择 `.output/chrome-mv3/` 目录

## 开发

```bash
# 启动开发模式（自动热重载）
pnpm dev

# 类型检查
pnpm compile

# 运行采集函数自包含性验证
pnpm test:collect

# 构建生产包
pnpm build

# 打包商店上传 zip
pnpm zip
```

## 技术栈

| 层 | 技术 |
|---|---|
| 框架 | [WXT](https://wxt.dev) 0.21 + [Vue 3.5](https://vue.org) |
| 构建 | Vite 8 + TypeScript 5.9 |
| 样式 | Tailwind CSS v4（CSS-first 配置） |
| 图标 | 内联 SVG（无外部图标库） |
| 下载 | Chrome `downloads` API（特权 API，不受 CORS 限制） |
| 转码 | OffscreenCanvas（JPG/PNG/WebP） |

## 项目结构

```
tk-image-grab/
├── assets/
│   ├── brand/              # 品牌素材（SVG 源、商店截图）
│   └── main.css            # Tailwind 入口
├── components/
│   └── ImageCard.vue       # 图片卡片组件（网格/列表双布局）
├── entrypoints/
│   ├── background.ts       # Service Worker（侧边栏入口）
│   └── sidepanel/
│       ├── index.html      # 侧边栏 HTML 入口
│       ├── main.ts         # Vue 挂载
│       └── App.vue         # 主界面（扫描/筛选/下载）
├── utils/
│   ├── collect-images.ts   # 页面图片采集函数（executeScript 注入）
│   └── downloader.ts       # 下载层（并发控制/转码/归档）
├── scripts/
│   └── verify-collect.mjs  # 采集函数自包含性验证（jsdom）
├── public/icon/            # 扩展图标（16/32/48/96/128 PNG）
├── wxt.config.ts           # WXT 配置 & manifest 定义
├── uno.config.ts           # （预留）UnoCSS 配置
└── package.json
```

## 采集覆盖面

采集函数以 `scripting.executeScript({ func })` 注入页面上下文执行，覆盖以下图片来源：

| 来源 | 选择器 / 方法 | 说明 |
|---|---|---|
| `<img>` src | `document.images` | 标准图片标签 |
| `<img>` currentSrc | `img.currentSrc` | 浏览器实际渲染的 URL（响应式） |
| srcset | `srcset` 属性解析 | 自动取最大分辨率候选 |
| data-srcset | `data-srcset` 等 | 懒加载变体 |
| `<picture>` source | `source[srcset]` | 响应式图片容器 |
| CSS background | `getComputedStyle` | 行内样式与计算样式（遍历上限 8000 元素） |
| data-* 懒加载 | 9 种属性名 | data-src/data-lazy/data-original/data-thumb 等 |

过滤规则：
- 排除 `data:` URI 和 1×1 追踪像素
- 按 URL 去重
- 无效扩展名（非图片 MIME）丢弃
- 尺寸未知默认保留（避免误杀有效图）

## 权限说明

| 权限 | 用途 |
|---|---|
| `scripting` | 向页面注入采集脚本（`executeScript`） |
| `downloads` | 调用 `browser.downloads.download()` 批量下载 |
| `sidePanel` | 在浏览器右侧打开侧边栏界面 |
| `storage` | 持久化用户筛选偏好 |
| `host_permissions: <all_urls>` | 读取任意页面的 DOM 以采集图片 |

> **为什么需要 `<all_urls>`？**
>
> ImageGrab 的核心功能是扫描当前打开的任意网页并提取其中的图片。这要求扩展能够访问所有网站的 DOM 结构。
>
> 我们不读取、修改或传输任何用户数据——仅提取页面中公开可见的图片 URL，然后交给浏览器的原生下载 API 处理。所有数据始终留在你的本地设备上。

## 验证

项目内置采集函数自包含性验证脚本：

```bash
pnpm test:collect
```

该验证用 `jsdom` 构建模拟 DOM 页面，将采集函数以与真实注入完全相同的方式（`new Function('return (' + fn.toString() + ')')()`）重建后执行，确保：
- 函数体完全自包含，不依赖任何模块作用域变量
- 各类图片来源均能正确采集
- 过滤规则生效（追踪像素排除、去重等）

当前：**15/15 断言全部通过**。

## License

[MIT](LICENSE)
