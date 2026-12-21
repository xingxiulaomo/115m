import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import boundary from './eslint-plugin-115m-boundary.js';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['.dbg/', '.wxt/', 'dist/', 'release/', 'public/', 'backup/', 'debug-server-node.js'],
  },
  {
    // 分层边界的机器检查：共享底座不得 import 页面驱动
    plugins: { '115m-boundary': boundary },
    rules: { '115m-boundary/layer-boundary': 'error' },
  },
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-undef': 'off', // TypeScript handles this
    },
  },
  {
    // 测试里常构造任意形状的 mock 数据，显式 any 放行；生产代码继续保留告警
    files: ['src/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  }
);
