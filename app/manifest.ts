import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: '爪爪记账 · SwiftTally',
    short_name: '爪爪记账',
    lang: 'zh-CN',
    description: '记下日常收支。离线可先留个人草稿，联网后核对入账。',
    start_url: '/b/personal/new',
    scope: '/',
    display: 'standalone',
    background_color: '#fcfaf3',
    theme_color: '#116653',
    icons: [
      { src: '/offline-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/offline-512.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcuts: [
      { name: '记一笔', url: '/b/personal/new' },
      { name: '查看流水', url: '/b/personal/entries' },
    ],
  }
}
