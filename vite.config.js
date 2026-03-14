import { defineConfig } from 'vite';
import glsl from 'vite-plugin-glsl';

export default defineConfig({
  base: '/oceanic/',
  plugins: [glsl()],
  server: {
    open: true
  }
});
