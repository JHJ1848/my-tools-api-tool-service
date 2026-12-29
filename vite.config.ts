import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import { build as bundle } from 'esbuild'
import { readFileSync } from 'node:fs'

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          plugins: [{
            name: 'offline-reader-assets',
            async generateBundle() {
              const { outputFiles } = await bundle({
                entryPoints: ['electron/reader-assets.ts'], platform: 'browser',
                bundle: true, write: false, minify: true, format: 'iife'
              })
              this.emitFile({ type: 'asset', fileName: 'highlight.js', source: outputFiles[0].text })
              const worker = await bundle({
                entryPoints: ['electron/markdown-worker.ts'], platform: 'node',
                bundle: true, write: false, minify: true, format: 'cjs'
              })
              this.emitFile({ type: 'asset', fileName: 'markdown-worker.cjs', source: worker.outputFiles[0].text })
              const theme = (suffix: string) => readFileSync(
                'node_modules/highlight.js/styles/github' + suffix + '.min.css', 'utf8')
              this.emitFile({ type: 'asset', fileName: 'highlight.css',
                source: theme('') + '\n' + theme('-dark').replace(/\.hljs/g, '[data-theme=dark] .hljs') })
            },
          }],
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron']
            }
          }
        }
      },
      {
        onstart(options) {
          options.reload()
        },
        vite: {
          build: {
            lib: { entry: 'electron/preload.ts', formats: ['cjs'] },
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron'],
              output: {
                format: 'cjs',
                entryFileNames: 'preload.cjs'
              }
            }
          }
        }
      },
    ]),
    renderer(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 3000,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
})
