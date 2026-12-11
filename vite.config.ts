import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']);
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  if (key && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY deve conter uma chave publicável do Supabase.');
  }

  return {
    plugins: [react()],
    test: { exclude: [...configDefaults.exclude, 'supabase/functions/**/*.test.mjs', '.agents/**/*.test.mjs', '.worktrees/**/*.test.*'] },
    clearScreen: false,
    envPrefix: [],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(env.VITE_SUPABASE_URL ?? ''),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(key),
    },
    server: { host: '127.0.0.1', port: 1420, strictPort: true },
  };
});
