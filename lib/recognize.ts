// 只从本站加载锁定版本的 worker、WASM 与简体中文模型。截图仅进入本地 Canvas 和 Worker。
export async function recognizeReceipt(file: File, signal: AbortSignal, status: (label: string) => void) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024)
    throw Error('请选择不超过 10 MB 的 PNG、JPEG 或 WebP 截图')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('无法读取这张图片，请重新截图')
  })
  const canvas = document.createElement('canvas')
  try {
    signal.throwIfAborted()
    const { width: w, height: h } = bitmap
    if (w * h > 30_000_000 || Math.min(w, h) < 60) throw Error('图片尺寸不合适，请裁剪到单笔付款详情')
    const scale = Math.min(2, 1450 / w, 2900 / h)
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('浏览器无法处理图片，可改用文字起草')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const { createWorker, OEM, PSM } = await import('tesseract.js')
  signal.throwIfAborted()
  const path = location.origin + '/ocr-v6'
  const worker = await createWorker('chi_sim', OEM.LSTM_ONLY, {
    workerPath: path + '/worker.min.js',
    corePath: path,
    langPath: path,
    workerBlobURL: false,
    cachePath: 'swift-ocr-v6',
    logger: (e) => {
      if (!signal.aborted && e.status === 'recognizing text')
        status('正在识别 ' + Math.round(e.progress * 100) + '%')
    },
    errorHandler: () => {}, // Promise 统一处理，避免将截图细节写入 console
  })
  const stop = () => {
    void worker.terminate()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '300' })
    const { data } = await worker.recognize(canvas)
    return data.text
  } finally {
    signal.removeEventListener('abort', stop)
    canvas.width = 0
    stop()
  }
}
