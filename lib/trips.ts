import { request, type Page } from './api'

export type TripStop = { day: string; title: string }
export type TripPlan = {
  title: string
  start_day: string
  end_day: string
  budget_minor: number
  itinerary: TripStop[]
}
export type TripSummary = Omit<TripPlan, 'itinerary'> & { id: string; version: number }
export type TripExpense = {
  id: string
  version: number
  day: string
  merchant: string
  category: string
  amount_minor: number
}
export type TripLine = TripExpense & {
  kind: 'expense' | 'refund' | 'reimbursement'
  status: 'posted' | 'voided' | 'disputed' | 'pending_review'
  disputed: boolean
  origin_id: string | null
  splits: { mine: boolean; paid_minor: number; share_minor: number }[]
}
export type Trip = TripSummary & { itinerary: TripStop[]; photos: string[]; lines: TripLine[] }
export type TripWrite = {
  method: 'POST' | 'PUT' | 'DELETE'
  path: string
  version: number
  body?: TripPlan | { entry_version: number } | { jpeg_base64: string }
}
type TripReceipt = { id: string; version: number }

export function tripAPI(bookId: string) {
  const base = '/books/' + encodeURIComponent(bookId) + '/trips'
  const path = (id: string) => base + '/' + encodeURIComponent(id)
  return {
    list: (signal: AbortSignal) => request<Page<TripSummary>>('GET', base, { signal }),
    read: (id: string, signal: AbortSignal) => request<Trip>('GET', path(id), { signal }),
    expenses: (from: string, to: string, signal: AbortSignal, cursor?: string) =>
      request<Page<TripExpense>>('GET', base + '/expenses', { query: { from, to, cursor }, signal }),
    photo: (id: string, pic: string) => '/api/v1' + path(id) + '/photos/' + encodeURIComponent(pic),
    save: ({ method, path, version, body }: TripWrite, key: string, signal: AbortSignal) =>
      request<TripReceipt>(method, base + path, { version, body, key, signal }),
  }
}

// 以原单为准；到账日可能早于原单，不能依赖接口的排序。退款分摊在账本中已经是负值。
// 不把争议分摊当作已确认的往来，也不把单趟差额说成应结算金额。
export function tripSummary(lines: TripLine[], budget: number) {
  const returns = new Map<string, TripLine[]>()
  for (const line of lines) {
    if (line.kind === 'expense' || line.status !== 'posted' || !line.origin_id) continue
    const group = returns.get(line.origin_id) ?? []
    group.push(line)
    returns.set(line.origin_id, group)
  }
  let gross = 0n,
    refunded = 0n,
    reimbursed = 0n,
    disputed = false
  const mine = { paid: 0n, share: 0n },
    partner = { paid: 0n, share: 0n }
  function addSplits(line: TripLine) {
    if (line.disputed) {
      disputed = true
      return
    }
    for (const split of line.splits) {
      const side = split.mine ? mine : partner
      side.paid += BigInt(split.paid_minor)
      side.share += BigInt(split.share_minor)
    }
  }
  const entries = lines
    .filter((line) => line.kind === 'expense')
    .map((entry) => {
      const active = entry.status === 'posted'
      const credits = active ? (returns.get(entry.id) ?? []) : []
      let net = active ? BigInt(entry.amount_minor) : 0n
      gross += net
      if (active) addSplits(entry)
      if (entry.status === 'disputed') disputed = true
      for (const credit of credits) {
        const amount = BigInt(credit.amount_minor)
        net -= amount
        if (credit.kind === 'refund') {
          refunded += amount
          addSplits(credit)
        } else {
          reimbursed += amount
        }
      }
      return { entry, credits, net, active }
    })
  const net = gross - refunded - reimbursed
  return {
    entries,
    gross,
    refunded,
    reimbursed,
    net,
    remaining: BigInt(budget) - net,
    mine,
    partner,
    disputed,
  }
}

// 多笔合计可能超出 JSON 安全整数；始终用整分格式化，不通过浮点元中转。
export function tripMoney(minor: bigint, hidden: boolean) {
  if (hidden) return '••••'
  const abs = minor < 0n ? -minor : minor
  return (
    (minor < 0n ? '¥-' : '¥') +
    (abs / 100n).toLocaleString('zh-CN') +
    '.' +
    String(abs % 100n).padStart(2, '0')
  )
}

export function photoSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw Error('无法读取照片尺寸')
  const scale = Math.min(1, 768 / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// 原图只在本机解码。画布生成不带文件名和 EXIF 的 JPEG；用户预览后才发起上传。
export async function previewTripPhoto(file: File) {
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    !file.size ||
    file.size > 16 * 1024 * 1024
  )
    throw Error('请选择 16 MB 以内的 JPEG、PNG 或 WebP 照片')
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    const { width, height } = photoSize(image.naturalWidth, image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error()
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    for (const quality of [0.8, 0.65, 0.5, 0.35]) {
      const data = canvas.toDataURL('image/jpeg', quality)
      const prefix = 'data:image/jpeg;base64,'
      if (data.startsWith(prefix) && data.length - prefix.length <= Math.floor((256 * 1024) / 3) * 4) {
        return data.slice(prefix.length)
      }
    }
    throw Error()
  } catch {
    throw Error('无法生成缩略图，请换一张照片')
  } finally {
    URL.revokeObjectURL(url)
  }
}
