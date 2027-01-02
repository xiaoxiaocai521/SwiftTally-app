import type { YearPoster } from './yearbook'

// 预览和下载共用这张画布。只有挑选后的统计标签和值会进入图片，不读取页面或外部资源。
export function drawYearPoster(canvas: HTMLCanvasElement, poster: YearPoster) {
  const width = 900
  const rowHeight = 142
  const height = 1320 + Math.max(0, poster.rows.length - 1) * rowHeight
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('当前浏览器暂不支持生成图片')
  const green = '#115c4f',
    paper = '#fffaf0'
  function type(text: string, y: number, size: number, color: string, bold = false) {
    if (!ctx) return
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.font =
      (bold ? '700 ' : '500 ') + size + 'px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillText(text, width / 2, y, width - 140)
  }
  function dot(x: number, y: number, r: number, color: string) {
    if (!ctx) return
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }
  const sky = ctx.createLinearGradient(0, 0, 0, 810)
  sky.addColorStop(0, '#104f47')
  sky.addColorStop(0.58, '#478d79')
  sky.addColorStop(1, '#fee6b9')
  ctx.fillStyle = paper
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, width, 775)
  type('SWIFTTALLY   /   年 度 回 顾', 112, 26, '#d2f2df', true)
  type(String(poster.year), 323, 186, paper, true)
  type(poster.title, 430, 54, paper, true)
  for (const [x, y, r] of [
    [154, 160, 5],
    [84, 390, 4],
    [805, 274, 5],
    [708, 149, 3],
    [560, 524, 5],
    [234, 492, 3],
    [335, 582, 5],
    [760, 550, 3],
  ]) {
    dot(x, y, r, '#f9dca0')
  }
  dot(450, 665, 101, '#ffdf9e')
  ctx.fillStyle = '#8ebaa2'
  ctx.beginPath()
  ctx.moveTo(0, 551)
  ctx.bezierCurveTo(157, 506, 275, 752, 463, 690)
  ctx.bezierCurveTo(664, 635, 748, 488, 900, 582)
  ctx.lineTo(900, 775)
  ctx.lineTo(0, 775)
  ctx.fill()
  ctx.fillStyle = green
  ctx.beginPath()
  ctx.moveTo(0, 633)
  ctx.bezierCurveTo(218, 573, 393, 853, 765, 644)
  ctx.quadraticCurveTo(834, 612, 900, 637)
  ctx.lineTo(900, 775)
  ctx.quadraticCurveTo(451, 950, 0, 775)
  ctx.fill()
  for (let i = 0; i < poster.rows.length; i++) {
    const y = 971 + i * rowHeight
    const row = poster.rows[i]
    type(row.label, y, 32, '#596961')
    type(row.value, y + 73, 56, green, true)
    if (i < poster.rows.length - 1) {
      ctx.fillStyle = '#dfdfcd'
      ctx.fillRect(130, y + 99, 640, 2)
    }
  }
  dot(450, height - 173, 7, '#cb965e')
  type('SwiftTally     ·     ' + poster.year, height - 86, 28, green, true)
}
