import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const packageRoot = dirname(fileURLToPath(import.meta.url))

// Transformers.js currently embeds the same ONNX Runtime WASM binary twice
// as a large Base64 data URI. On iOS this creates a very large JS parse and
// temporary-memory spike before CLIP can initialize. Emit the binary once as
// a normal static asset and keep only a relative URL in the JS bundle.
function externalizeOnnxWasm() {
  const wasmFileName = 'assets/ort-wasm-simd-threaded.asyncify.wasm'
  const dataUriPattern = /data:application\/wasm;base64,([A-Za-z0-9+/=]+)/g

  return {
    name: 'enclave-externalize-onnx-wasm',
    generateBundle(_options, bundle) {
      let wasmBase64 = null
      let occurrences = 0

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue

        output.code = output.code.replace(dataUriPattern, (_match, encoded) => {
          if (wasmBase64 && wasmBase64 !== encoded) {
            this.error('NEXUS: found multiple different inline ONNX WASM binaries; refusing an unsafe replacement.')
          }

          wasmBase64 = encoded
          occurrences += 1
          return './ort-wasm-simd-threaded.asyncify.wasm'
        })
      }

      if (occurrences === 0) return
      if (!wasmBase64) this.error('NEXUS: ONNX WASM data was not captured.')

      this.emitFile({
        type: 'asset',
        fileName: wasmFileName,
        source: Buffer.from(wasmBase64, 'base64'),
      })

      console.log(`NEXUS: externalized one ONNX WASM asset (${occurrences} inline references).`)
    },
  }
}

export default defineConfig({
  base: '/Enclave/',
  plugins: [externalizeOnnxWasm()],
  build: {
    target: 'es2022',
    outDir: resolve(packageRoot, '../../nexus-engine'),
    emptyOutDir: true,
    sourcemap: false,
    lib: {
      entry: resolve(packageRoot, 'src/index.ts'),
      formats: ['es'],
      fileName: () => 'nexus-engine-ios-analysis.js',
    },
    rollupOptions: {
      output: {
        entryFileNames: 'nexus-engine-ios-analysis.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})