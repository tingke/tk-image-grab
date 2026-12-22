<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ImageCandidate } from '@/utils/collect-images';
import { SOURCE_LABEL } from '@/utils/collect-images';

const props = defineProps<{
  image: ImageCandidate;
  selected: boolean;
  layout: 'grid' | 'list';
}>();

const emit = defineEmits<{ toggle: [] }>();

const failed = ref(false);

// 微信图床已改写为 /0 原图，缩略图用页面上加载过的低清档，避免侧边栏
// 一次性解码几十张几十 MB 的大图；其他站点 previewUrl 缺省回落原 URL
const previewSrc = computed(() => props.image.previewUrl || props.image.url);

const hasSize = computed(
  () => props.image.width > 0 || props.image.height > 0,
);

// 只知宽度（srcset 的 800w）或只知高度都要如实显示，不能一律归为"未知"
const sizeLabel = computed(() => {
  const { width, height } = props.image;
  if (width > 0 && height > 0)
    return `${width}×${height}`;
  if (width > 0)
    return `宽 ${width}`;
  if (height > 0)
    return `高 ${height}`;
  return '尺寸未知';
});

const borderClass = computed(() =>
  props.selected
    ? 'border-brand bg-ink-800'
    : 'border-ink-700 hover:border-ink-600',
);
</script>

<template>
  <!-- 列表布局：横向，突出文件名与 URL -->
  <button
    v-if="layout === 'list'"
    type="button"
    class="flex w-full items-center gap-2 rounded-md border p-1.5 text-left transition-colors"
    :class="borderClass"
    :title="image.url"
    @click="emit('toggle')"
  >
    <div
      class="relative h-11 w-11 shrink-0 overflow-hidden rounded bg-ink-900"
    >
      <img
        v-if="!failed"
        :src="previewSrc"
        :alt="image.alt"
        loading="lazy"
        referrerpolicy="no-referrer"
        class="h-full w-full object-cover"
        @error="failed = true"
      >
      <div
        v-else
        class="flex h-full w-full items-center justify-center text-[9px] text-ink-500"
      >
        —
      </div>
    </div>

    <div class="min-w-0 flex-1">
      <p class="truncate text-[12px] text-gray-300">
        {{ image.filename }}
      </p>
      <p class="truncate text-[10px] text-gray-500">
        <span :class="hasSize ? '' : 'text-ink-500'">{{ sizeLabel }}</span>
        · {{ image.ext }} · {{ SOURCE_LABEL[image.source] }}
      </p>
      <p class="truncate text-[10px] text-ink-600">
        {{ image.url }}
      </p>
    </div>

    <span
      v-if="selected"
      class="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-brand"
    >
      <svg
        viewBox="0 0 16 16"
        class="h-3 w-3"
        fill="none"
        stroke="white"
        stroke-width="2.5"
      >
        <path
          d="M3 8.5L6.5 12L13 4.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
  </button>

  <!-- 网格布局：方形缩略图 -->
  <button
    v-else
    type="button"
    class="relative block w-full overflow-hidden rounded-md border text-left transition-colors"
    :class="borderClass"
    :title="image.url"
    @click="emit('toggle')"
  >
    <div class="aspect-square w-full bg-ink-800">
      <img
        v-if="!failed"
        :src="previewSrc"
        :alt="image.alt"
        loading="lazy"
        referrerpolicy="no-referrer"
        class="h-full w-full object-cover"
        @error="failed = true"
      >
      <div
        v-else
        class="flex h-full w-full items-center justify-center text-[11px] text-ink-500"
      >
        无法预览
      </div>
    </div>

    <span
      v-if="selected"
      class="absolute left-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded bg-brand"
    >
      <svg
        viewBox="0 0 16 16"
        class="h-3 w-3"
        fill="none"
        stroke="white"
        stroke-width="2.5"
      >
        <path
          d="M3 8.5L6.5 12L13 4.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>

    <span
      class="absolute right-1.5 top-1.5 rounded bg-black/70 px-1 py-px text-[10px] uppercase text-gray-300"
    >
      {{ image.ext }}
    </span>

    <div
      class="flex items-center justify-between gap-1 bg-ink-800/90 px-1.5 py-1"
    >
      <span
        class="truncate text-[11px]"
        :class="hasSize ? 'text-gray-400' : 'text-ink-500'"
      >
        {{ sizeLabel }}
      </span>
      <span
        class="shrink-0 rounded bg-ink-700 px-1 text-[10px] text-gray-400"
      >
        {{ SOURCE_LABEL[image.source] }}
      </span>
    </div>
  </button>
</template>
