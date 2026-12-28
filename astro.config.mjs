import { defineConfig } from 'astro/config';
import { settings } from './src/config/current.ts';

export default defineConfig({
  site: settings.origin,
  output: 'static',
  trailingSlash: 'always',
  build: { format: 'directory' },
});
