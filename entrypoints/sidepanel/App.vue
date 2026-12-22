<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import ImageCard from '@/components/ImageCard.vue';
import {
  type ImageCandidate,
  collectPageImages,
} from '@/utils/collect-images';
import {
  CONVERT_LABEL,
  type ConvertTarget,
  type DownloadProgress,
  buildFolderName,
  defaultFolderName,
  downloadImages,
  openDownloadsFolder,
} from '@/utils/downloader';

type Status = 'idle' | 'scanning' | 'ready' | 'empty' | 'error';
type Layout = 'grid2' | 'grid3' | 'list';

interface Prefs {
  /** 旧版字段：仅用于升级迁移，把档位值写进自定义输入框后即弃用 */
  sizePreset: number;
  customWidth: string;
  customHeight: string;
  hideUnknownSize: boolean;
  urlKeyword: string;
  urlMode: 'include' | 'exclude';
  layout: Layout;
  convert: ConvertTarget;
  quality: number;
}

const SIZE_PRESETS = [
  { label: '不限', w: 0, h: 0 },
  { label: '480p', w: 640, h: 480 },
  { label: '720p', w: 1280, h: 720 },
  { label: '1080p', w: 1920, h: 1080 },
  { label: '2K', w: 2560, h: 1440 },
  { label: '4K', w: 3840, h: 2160 },
];

const CONVERT_TARGETS: ConvertTarget[] = ['original', 'jpeg', 'png', 'webp'];

const LAYOUTS: Array<{ key: Layout; label: string; cols: number }> = [
  { key: 'grid2', label: '两列网格', cols: 2 },
  { key: 'grid3', label: '三列网格', cols: 3 },
  { key: 'list', label: '紧凑列表', cols: 1 },
];

const PREFS_KEY = 'imagegrab:prefs';
const DEFAULT_PREFS: Prefs = {
  sizePreset: 0,
  customWidth: '',
  customHeight: '',
  hideUnknownSize: false,
  urlKeyword: '',
  urlMode: 'include',
  layout: 'grid2',
  convert: 'original',
  quality: 0.92,
};

const status = ref<Status>('idle');
const errorMsg = ref('');
const rawError = ref('');
const images = ref<ImageCandidate[]>([]);
const selected = ref<Set<string>>(new Set());
const siteHost = ref('');
const prefs = ref<Prefs>({ ...DEFAULT_PREFS });
const activeFormats = ref<Set<string>>(new Set());
const downloading = ref(false);
const progress = ref<DownloadProgress | null>(null);
const lastFolder = ref('');
const showFilters = ref(true);
// 归档子目录名（ImageGrab/ 下的一级目录），默认时间戳，每次扫描重新生成
const folderName = ref('');

const availableFormats = computed(() =>
  [...new Set(images.value.map(i => i.ext))].sort(),
);

const filtered = computed(() => {
  // 输入框是唯一事实来源（预设按钮只是把档位值填进输入框）。
  // 语义是下限：填 1000 表示保留宽度 ≥ 1000 的图片。
  const minW = Number(prefs.value.customWidth) || 0;
  const minH = Number(prefs.value.customHeight) || 0;
  const keywords = prefs.value.urlKeyword
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const fmts = activeFormats.value;

  return images.value
    .filter((img) => {
      // 尺寸筛选是硬下限：宽度/高度未知时无法证明达标，一律不命中。
      // 否则探测失败的小图会顶着「尺寸未知」混进 ≥1920 的结果里
      if (minW > 0 && (img.width === 0 || img.width < minW))
        return false;
      if (minH > 0 && (img.height === 0 || img.height < minH))
        return false;
      if (prefs.value.hideUnknownSize && img.width === 0 && img.height === 0)
        return false;

      if (keywords.length) {
        const lower = img.url.toLowerCase();
        const hit = keywords.some(k => lower.includes(k));
        if (prefs.value.urlMode === 'include' && !hit)
          return false;
        if (prefs.value.urlMode === 'exclude' && hit)
          return false;
      }

      if (fmts.size > 0 && !fmts.has(img.ext))
        return false;

      return true;
    })
    .sort((a, b) => b.width * b.height - a.width * a.height);
});

const selectedList = computed(() =>
  images.value.filter(i => selected.value.has(i.url)),
);

const allVisibleSelected = computed(
  () =>
    filtered.value.length > 0
    && filtered.value.every(i => selected.value.has(i.url)),
);

const cardLayout = computed<'grid' | 'list'>(() =>
  prefs.value.layout === 'list' ? 'list' : 'grid',
);

const listClass = computed(() => {
  if (prefs.value.layout === 'grid3')
    return 'grid grid-cols-3 gap-1.5';
  if (prefs.value.layout === 'list')
    return 'flex flex-col gap-1.5';
  return 'grid grid-cols-2 gap-2';
});

const needsQuality = computed(
  () => prefs.value.convert === 'jpeg' || prefs.value.convert === 'webp',
);

/**
 * 预设与自定义输入框双向联动：
 *   - 点预设 → 把档位值填进输入框（「不限」清空）；
 *   - 手改输入框 → 命中某档位就高亮它，都不命中就是纯自定义状态。
 * 高亮完全由当前值推导，不存在两套独立状态。
 */
const activePresetIndex = computed(() => {
  const w = Number(prefs.value.customWidth) || 0;
  const h = Number(prefs.value.customHeight) || 0;
  return SIZE_PRESETS.findIndex(p => p.w === w && p.h === h);
});

function applyPreset(index: number): void {
  const p = SIZE_PRESETS[index] ?? SIZE_PRESETS[0]!;
  prefs.value.customWidth = p.w ? String(p.w) : '';
  prefs.value.customHeight = p.h ? String(p.h) : '';
}

async function scan(): Promise<void> {
  status.value = 'scanning';
  errorMsg.value = '';
  rawError.value = '';
  lastFolder.value = '';
  folderName.value = defaultFolderName();
  progress.value = null;
  try {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id)
      throw new Error('找不到当前标签页');

    if (!tab.url || !/^https?:/.test(tab.url))
      throw new Error('只能扫描 http/https 网页，浏览器内部页面与本地文件暂不支持');

    // 采集函数内部会对候选图片做真实尺寸探测（最多约 15 秒），
    // 大页面上"扫描中"多停留几秒是正常的，结果拿到时尺寸已可用
    const injection = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: collectPageImages,
    });

    const list = (injection?.[0]?.result as ImageCandidate[]) ?? [];
    images.value = list;
    selected.value = new Set();
    activeFormats.value = new Set();
    siteHost.value = tab.url ? new URL(tab.url).hostname : '';
    status.value = list.length > 0 ? 'ready' : 'empty';
  }
  catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    rawError.value = msg;
    errorMsg.value = /cannot access|missing host permission|permission/i.test(
      msg,
    )
      ? '无法访问该页面。浏览器内部页面（设置页、扩展商店等）不允许注入脚本。'
      : msg;
    status.value = 'error';
  }
}

function toggle(url: string): void {
  const next = new Set(selected.value);
  if (next.has(url))
    next.delete(url);
  else next.add(url);
  selected.value = next;
}

function selectAllVisible(): void {
  const next = new Set(selected.value);
  filtered.value.forEach(i => next.add(i.url));
  selected.value = next;
}

function invertVisible(): void {
  const next = new Set(selected.value);
  filtered.value.forEach((i) => {
    if (next.has(i.url))
      next.delete(i.url);
    else next.add(i.url);
  });
  selected.value = next;
}

function clearSelection(): void {
  selected.value = new Set();
}

function toggleFormat(ext: string): void {
  const next = new Set(activeFormats.value);
  if (next.has(ext))
    next.delete(ext);
  else next.add(ext);
  activeFormats.value = next;
}

async function download(): Promise<void> {
  if (!selectedList.value.length || downloading.value)
    return;
  downloading.value = true;
  progress.value = null;
  const folder = buildFolderName(folderName.value);
  try {
    await downloadImages(selectedList.value, {
      folder,
      convert: prefs.value.convert,
      quality: prefs.value.quality,
      onProgress: p => (progress.value = p),
    });
    lastFolder.value = folder;
  }
  finally {
    downloading.value = false;
  }
}

onMounted(async () => {
  const stored = await browser.storage.local.get(PREFS_KEY);
  if (stored[PREFS_KEY])
    Object.assign(prefs.value, stored[PREFS_KEY]);
  // 旧版迁移：旧版预设档位与自定义输入互不相干（输入留空回落档位）。
  // 新版以输入框为准，启动时把旧档位值写进输入框，避免升级后筛选悄悄失效。
  if (
    !prefs.value.customWidth
    && !prefs.value.customHeight
    && prefs.value.sizePreset > 0
  ) {
    applyPreset(prefs.value.sizePreset);
  }
  prefs.value.sizePreset = 0;
  await scan();
});

watch(
  prefs,
  async (value) => {
    await browser.storage.local.set({ [PREFS_KEY]: { ...value } });
  },
  { deep: true },
);
</script>

<template>
  <div class="flex h-screen flex-col bg-ink-950 text-gray-200">
    <header
      class="flex items-center justify-between gap-2 border-b border-ink-700 px-3 py-2"
    >
      <div class="flex min-w-0 items-center gap-2">
        <svg
          viewBox="0 0 20 20"
          class="h-4 w-4 shrink-0 text-brand-light"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
        >
          <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
          <circle cx="7" cy="8" r="1.4" />
          <path
            d="M3.5 14.5l4-4 3 3 2.5-2.5 3.5 3.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span class="truncate text-[13px] font-medium">
          {{ siteHost || 'ImageGrab' }}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button
          type="button"
          class="rounded-md border border-ink-600 px-1.5 py-1 transition-colors hover:border-brand"
          :class="showFilters && 'border-brand text-brand-light'"
          title="筛选"
          @click="showFilters = !showFilters"
        >
          <svg
            viewBox="0 0 20 20"
            class="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          >
            <path
              d="M3 5h14M6 10h8M8.5 15h3"
              stroke-linecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          class="flex items-center gap-1 rounded-md border border-ink-600 px-2 py-1 text-[11px] transition-colors hover:border-brand hover:text-brand-light disabled:opacity-40"
          :disabled="status === 'scanning'"
          @click="scan"
        >
          <svg
            viewBox="0 0 20 20"
            class="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          >
            <circle cx="9" cy="9" r="5.5" />
            <path d="M13 13l3.5 3.5" stroke-linecap="round" />
          </svg>
          {{ status === 'scanning' ? '扫描中' : '重新扫描' }}
        </button>
      </div>
    </header>

    <div
      v-if="status === 'ready' && showFilters"
      class="space-y-2 border-b border-ink-700 px-3 py-2"
    >
      <div class="flex flex-wrap items-center gap-1">
        <span class="mr-0.5 text-[11px] text-gray-500">分辨率</span>
        <button
          v-for="(preset, index) in SIZE_PRESETS"
          :key="preset.label"
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            activePresetIndex === index
              ? 'bg-brand-dark text-white'
              : 'bg-ink-700 text-gray-400 hover:bg-ink-600'
          "
          :title="preset.w ? `填入 ≥ ${preset.w} × ${preset.h}` : '清空筛选'"
          @click="applyPreset(index)"
        >
          {{ preset.label }}
        </button>
      </div>

      <div class="flex items-center gap-1">
        <span class="text-[11px] text-gray-500">自定义</span>
        <input
          v-model="prefs.customWidth"
          type="number"
          min="0"
          placeholder="宽"
          title="下限：保留宽度 ≥ 此值的图片"
          class="w-20 min-w-0 rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-[11px] text-gray-200 outline-none [appearance:textfield] focus:border-brand [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        >
        <span class="text-[11px] text-gray-600">×</span>
        <input
          v-model="prefs.customHeight"
          type="number"
          min="0"
          placeholder="高"
          title="下限：保留高度 ≥ 此值的图片"
          class="w-20 min-w-0 rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-[11px] text-gray-200 outline-none [appearance:textfield] focus:border-brand [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        >
      </div>

      <div v-if="availableFormats.length" class="flex flex-wrap items-center gap-1">
        <span class="mr-0.5 text-[11px] text-gray-500">格式</span>
        <button
          v-for="ext in availableFormats"
          :key="ext"
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] uppercase transition-colors"
          :class="
            activeFormats.has(ext)
              ? 'bg-brand-dark text-white'
              : 'bg-ink-700 text-gray-400 hover:bg-ink-600'
          "
          @click="toggleFormat(ext)"
        >
          {{ ext }}
        </button>
      </div>

      <div class="flex items-center gap-1">
        <input
          v-model="prefs.urlKeyword"
          type="text"
          placeholder="URL 关键词，逗号分隔"
          class="min-w-0 flex-1 rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-[11px] text-gray-200 outline-none placeholder:text-ink-500 focus:border-brand"
        >
        <button
          type="button"
          class="shrink-0 rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            prefs.urlMode === 'include'
              ? 'bg-brand-dark text-white'
              : 'bg-ink-700 text-gray-400 hover:bg-ink-600'
          "
          @click="prefs.urlMode = 'include'"
        >
          包含
        </button>
        <button
          type="button"
          class="shrink-0 rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            prefs.urlMode === 'exclude'
              ? 'bg-brand-dark text-white'
              : 'bg-ink-700 text-gray-400 hover:bg-ink-600'
          "
          @click="prefs.urlMode = 'exclude'"
        >
          排除
        </button>
      </div>

      <label
        class="flex cursor-pointer items-center gap-1.5 text-[11px] text-gray-400"
      >
        <input
          v-model="prefs.hideUnknownSize"
          type="checkbox"
          class="h-3 w-3 accent-brand"
        >
        隐藏尺寸未知的图片
      </label>
    </div>

    <div
      v-if="status === 'ready'"
      class="flex items-center gap-1 border-b border-ink-700 px-3 py-2"
    >
      <span class="shrink-0 text-[11px] text-gray-500">文件夹</span>
      <span class="shrink-0 text-[11px] text-gray-600">ImageGrab/</span>
      <input
        v-model="folderName"
        type="text"
        placeholder="默认时间戳"
        title="下载归档到 浏览器下载目录/ImageGrab/<名称>，留空自动用时间戳"
        class="min-w-0 flex-1 rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-[11px] text-gray-200 outline-none placeholder:text-ink-500 focus:border-brand"
      >
    </div>

    <div
      v-if="status === 'ready'"
      class="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-gray-500"
    >
      <span class="shrink-0">
        筛出 {{ filtered.length }} / {{ images.length }} · 已选
        <span class="text-brand-light">{{ selectedList.length }}</span>
      </span>
      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          class="transition-colors hover:text-gray-300"
          @click="selectAllVisible"
        >
          全选
        </button>
        <button
          type="button"
          class="transition-colors hover:text-gray-300"
          @click="invertVisible"
        >
          反选
        </button>
        <button
          type="button"
          class="transition-colors hover:text-gray-300"
          @click="clearSelection"
        >
          清空
        </button>
        <span class="text-ink-600">|</span>
        <button
          v-for="item in LAYOUTS"
          :key="item.key"
          type="button"
          class="rounded px-1 py-0.5 transition-colors"
          :class="
            prefs.layout === item.key
              ? 'bg-ink-700 text-brand-light'
              : 'text-gray-500 hover:text-gray-300'
          "
          :title="item.label"
          @click="prefs.layout = item.key"
        >
          <svg
            viewBox="0 0 16 16"
            class="h-3 w-3"
            fill="currentColor"
          >
            <template v-if="item.key === 'list'">
              <rect x="1" y="2" width="3" height="3" rx="0.5" />
              <rect x="6" y="2.5" width="9" height="2" rx="1" />
              <rect x="1" y="7" width="3" height="3" rx="0.5" />
              <rect x="6" y="7.5" width="9" height="2" rx="1" />
              <rect x="1" y="12" width="3" height="3" rx="0.5" />
              <rect x="6" y="12.5" width="9" height="2" rx="1" />
            </template>
            <template v-else>
              <rect
                v-for="cell in item.cols * item.cols"
                :key="cell"
                :x="1 + ((cell - 1) % item.cols) * (14 / item.cols)"
                :y="1 + Math.floor((cell - 1) / item.cols) * (14 / item.cols)"
                :width="14 / item.cols - 1.6"
                :height="14 / item.cols - 1.6"
                rx="1"
              />
            </template>
          </svg>
        </button>
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <div
        v-if="status === 'idle' || status === 'scanning'"
        class="flex h-full items-center justify-center text-[12px] text-gray-500"
      >
        正在扫描当前页面…
      </div>

      <div
        v-else-if="status === 'error'"
        class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center"
      >
        <p class="text-[12px] text-red-400">
          {{ errorMsg }}
        </p>
        <p
          v-if="rawError"
          class="max-h-24 w-full overflow-y-auto rounded bg-ink-800 p-1.5 text-left text-[10px] text-gray-500 break-all"
        >
          {{ rawError }}
        </p>
        <button
          type="button"
          class="rounded-md border border-ink-600 px-2 py-1 text-[11px] hover:border-brand"
          @click="scan"
        >
          重试
        </button>
      </div>

      <div
        v-else-if="status === 'empty'"
        class="flex h-full items-center justify-center px-4 text-center text-[12px] text-gray-500"
      >
        这个页面没有找到图片
      </div>

      <div
        v-else-if="filtered.length === 0"
        class="flex h-full items-center justify-center px-4 text-center text-[12px] text-gray-500"
      >
        当前筛选条件下没有图片，试试放宽条件
      </div>

      <div v-else :class="listClass">
        <ImageCard
          v-for="image in filtered"
          :key="image.url"
          :image="image"
          :selected="selected.has(image.url)"
          :layout="cardLayout"
          @toggle="toggle(image.url)"
        />
      </div>
    </div>

    <footer class="border-t border-ink-700 px-3 py-2">
      <div
        v-if="progress"
        class="mb-1.5 flex items-center justify-between text-[11px]"
      >
        <span class="text-gray-400">
          已发起 {{ progress.dispatched }} / {{ progress.total }}
          <span v-if="progress.failed.length" class="text-red-400">
            · 失败 {{ progress.failed.length }}
          </span>
          <span
            v-if="progress.downgraded"
            class="text-amber-400"
            title="转码失败，已按原格式保存"
          >
            · 降级 {{ progress.downgraded }}
          </span>
        </span>
        <button
          v-if="lastFolder && !downloading"
          type="button"
          class="flex items-center gap-1 text-brand-light transition-opacity hover:opacity-80"
          @click="openDownloadsFolder"
        >
          <svg
            viewBox="0 0 20 20"
            class="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          >
            <path
              d="M2.5 6.5A1.5 1.5 0 014 5h3.5l1.5 2h7a1.5 1.5 0 011.5 1.5v6A1.5 1.5 0 0116 16H4a1.5 1.5 0 01-1.5-1.5v-8z"
              stroke-linejoin="round"
            />
          </svg>
          打开文件夹
        </button>
      </div>

      <div class="mb-1.5 flex items-center gap-1">
        <span class="shrink-0 text-[11px] text-gray-500">转换</span>
        <button
          v-for="target in CONVERT_TARGETS"
          :key="target"
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            prefs.convert === target
              ? 'bg-brand-dark text-white'
              : 'bg-ink-700 text-gray-400 hover:bg-ink-600'
          "
          @click="prefs.convert = target"
        >
          {{ CONVERT_LABEL[target] }}
        </button>
        <label
          v-if="needsQuality"
          class="ml-auto flex shrink-0 items-center gap-1 text-[10px] text-gray-500"
        >
          质量
          <input
            v-model.number="prefs.quality"
            type="range"
            min="0.5"
            max="1"
            step="0.01"
            class="w-16 accent-brand"
          >
          <span class="w-6 text-right">{{ Math.round(prefs.quality * 100) }}</span>
        </label>
      </div>

      <button
        type="button"
        class="flex w-full items-center justify-center gap-1.5 rounded-md bg-brand-dark px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-brand disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="!selectedList.length || downloading"
        @click="download"
      >
        <svg
          viewBox="0 0 20 20"
          class="h-3.5 w-3.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
        >
          <path
            d="M10 3.5v9m0 0l3.5-3.5M10 12.5L6.5 9"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M3.5 14.5v1a1.5 1.5 0 001.5 1.5h10a1.5 1.5 0 001.5-1.5v-1"
            stroke-linecap="round"
          />
        </svg>
        {{
          downloading
            ? '下载中…'
            : `下载 ${selectedList.length} 张${prefs.convert === 'original' ? '' : ` 转 ${CONVERT_LABEL[prefs.convert]}`}`
        }}
      </button>
    </footer>
  </div>
</template>
