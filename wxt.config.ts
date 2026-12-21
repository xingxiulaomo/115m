import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import pkg from './package.json';

// 本地日常 pnpm build 注入构建时间戳并落盘 build-stamp.txt，供 unpacked 扩展后台自检自动 chrome.runtime.reload()；
// 正式发版（RELEASE=1）为空串，自动重载逻辑在编译期被 tree-shake 彻底剔除，发版包零残留。
const BUILD_STAMP = process.env.RELEASE === '1' ? '' : String(Date.now());

export default defineConfig({
  srcDir: 'src',
  outDir: 'dist',
  hooks: {
    'build:done': (wxt) => {
      if (!BUILD_STAMP || wxt.config.command !== 'build') return;
      const outDir = wxt.config.outDir;
      if (existsSync(outDir)) {
        writeFileSync(resolve(outDir, 'build-stamp.txt'), BUILD_STAMP, 'utf8');
      }
    },
  },
  vite: ({ mode }) => ({
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __BUILD_STAMP__: JSON.stringify(BUILD_STAMP),
      ...(mode === 'production' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {}),
    },
    build: {
      minify: mode === 'production',
      // dev 内联便于调试；日常 ship 出 .map 供 AI 报错定位；发版（RELEASE=1）不带
      sourcemap: mode === 'development' ? 'inline' : process.env.RELEASE === '1' ? false : true,
    },
  }),
  zip: {
    artifactTemplate: '115m-v{{version}}.zip',
  },
  webExt: {
    disabled: true,
  },
  dev: {
    server: {
      port: 3000,
    }
  },
  manifest: () => ({
    name: "115m",
    version: pkg.version,
    description: "115 网盘增强：影院级播放、看图与网格视图套件",
    permissions: [
      "storage",
      "unlimitedStorage",
      "cookies",
      "scripting",
      "tabs"
    ],
    host_permissions: [
      "https://115.com/*",
      "https://*.115.com/*",
      "https://webapi.115.com/*",
      "https://proapi.115.com/*",
      "https://dl.115cdn.net/*"
    ],
    action: {
      default_title: "115m",
      default_icon: {
        "16": "icons/icon16.png",
        "32": "icons/icon32.png",
        "48": "icons/icon48.png",
        "128": "icons/icon128.png"
      }
    },
    icons: {
      "16": "icons/icon16.png",
      "32": "icons/icon32.png",
      "48": "icons/icon48.png",
      "128": "icons/icon128.png"
    },
    web_accessible_resources: [
      {
        // 只声明真实产出的文件：video-page-main.css 是历史遗留（构建从不生成，
        // 声明不存在的资源会让 Chrome 在加载时报告 manifest 异常）。
        resources: ["content-scripts/video-page-main.js"],
        matches: ["*://*.115.com/*", "*://115.com/*"]
      }
    ]
  })
});
