import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const project = fileURLToPath(new URL('.', import.meta.url));
const root = path.join(project, 'src', 'renderer');
const mobilePolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https: data:",
  "media-src 'self' https:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export default defineConfig(({ mode }) => {
  const mobile = mode === 'ios';
  return {
    root,
    base: './',
    publicDir: path.join(project, 'assets'),
    plugins: [
      vue(),
      ...(mobile ? [{
        name: 'mobile-content-security',
        transformIndexHtml: () => [{
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: mobilePolicy },
          injectTo: 'head-prepend',
        }],
      }] : []),
    ],
    define: { __MUSICOP_IOS__: JSON.stringify(mobile) },
    build: {
      target: mobile ? 'safari16' : 'chrome140',
      outDir: path.join(project, mobile ? 'dist-mobile' : 'dist/renderer'),
      assetsDir: '',
      emptyOutDir: true,
      rolldownOptions: {
        input: mobile
          ? path.join(root, 'index.html')
          : {
              player: path.join(root, 'index.html'),
              lyrics: path.join(root, 'desktop-lyrics.html'),
              colors: path.join(root, 'palette-hud.html'),
            },
      },
      modulePreload: { polyfill: false },
    },
  };
});
