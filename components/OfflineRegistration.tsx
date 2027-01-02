'use client'

import { useEffect } from 'react'

export function OfflineRegistration() {
  useEffect(() => {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return
    // 安装失败不影响正常记账；设置页仅在离线页面已就绪后承诺可离线启动。
    void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {})
  }, [])
  return null
}
