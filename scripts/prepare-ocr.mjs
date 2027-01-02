// 从 lockfile 锁定的依赖准备同源资源。仅在用户选择截图后，浏览器才会加载 OCR。
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'

const resolve = createRequire(import.meta.url).resolve
const target = 'public/ocr-v6'
await mkdir(target, { recursive: true })
for (const file of [
  'tesseract.js/dist/worker.min.js',
  'tesseract.js/dist/worker.min.js.LICENSE.txt',
  'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract.js-core/LICENSE',
  '@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz',
]) {
  await copyFile(resolve(file), join(target, basename(file)))
}
