import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'ImageGrab',
    version: '0.1.0',
    description: '扫描当前页面的图片，按尺寸与格式筛选后一键下载归档',
    permissions: [
      'scripting',
      'downloads',
      'sidePanel',
      'storage',
    ],
    // activeTab 在侧边栏场景下不可靠：通过 setPanelBehavior 点击图标打开侧边栏
    // 并不会触发 activeTab 授予，executeScript 会直接被拒。要稳定读取任意页面
    // DOM 只能声明 host 权限，代价是安装时出现"读取所有网站数据"警告。
    host_permissions: ['<all_urls>'],
    action: {
      default_title: 'ImageGrab',
      default_icon: {
        '16': '/icon/16.png',
        '32': '/icon/32.png',
        '48': '/icon/48.png',
        '96': '/icon/96.png',
        '128': '/icon/128.png',
      },
    },
  },
});
