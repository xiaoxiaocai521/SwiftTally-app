import * as api from './api'
import { shanghai, type Item } from './ledger'
import { postItem, type Index } from './remote'
import {
  activeGrant,
  activateOwner,
  disableOwner,
  enableOwner,
  firstDraft,
  keepDraft,
  localState,
  partition,
  removeDraft,
  subscribe,
} from '../public/offline-store.mjs'

export { activateOwner, enableOwner, localState, partition, removeDraft, subscribe }

export type OfflineDraft = {
  key: string
  created: number
  content: Omit<Item, 'id'> & { kind: '收入' | '支出' }
}

export function offlineSupported() {
  return window.isSecureContext && !!window.indexedDB && !!window.crypto?.subtle
}

export function offlineError(err: unknown) {
  return err instanceof Error && !(err instanceof DOMException)
    ? err.message
    : '本机存储不可用，请保留本页并联网后重试'
}

// 只允许个人普通收支。密文里也不保存完整账本、登录状态、附件或 AI 原始输入。
export function offlineContent(row: Partial<Item>): OfflineDraft['content'] {
  if (
    (row.kind !== '支出' && row.kind !== '收入') ||
    row.goal ||
    row.use ||
    row.origin ||
    row.bill ||
    row.claim ||
    row.planner ||
    row.to ||
    row.paid !== undefined ||
    row.share !== undefined ||
    row.status ||
    row.batch
  )
    throw Error('离线仅支持个人普通收支，关联操作请保留本页并联网后重试')
  if (!row.amount || !Number.isSafeInteger(row.amount) || row.amount <= 0 || row.amount >= 1e12)
    throw Error('请检查金额')
  if (
    !row.time ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(row.time) ||
    !Number.isFinite(Date.parse(row.time + ':00Z')) ||
    new Date(row.time + ':00Z').toISOString().slice(0, 16) !== row.time ||
    row.time > shanghai()
  )
    throw Error('离线只能保存已发生的收支')
  return {
    kind: row.kind,
    time: row.time,
    amount: row.amount,
    title: row.title?.trim() || '',
    category: row.category || '',
    account: row.account || '',
    note: row.note,
    tags: row.tags,
    channel: row.channel,
  }
}

export async function saveOfflineEntry(userId: string, bookId: string, row: Item, key: string) {
  const content = offlineContent(row)
  if (!offlineSupported()) throw Error('当前设备不支持安全离线存储，请保留本页并联网后重试')
  try {
    const binding = await activeGrant()
    if (!binding || binding.owner !== (await partition(userId, bookId)))
      throw Error('请先在设置中开启「本设备允许离线」，或保留本页并联网后重试')
    await keepDraft(binding, key, content)
  } catch (err) {
    throw Error(offlineError(err))
  }
}

export async function readOfflineDraft(owner: string, bookId: string): Promise<OfflineDraft | null> {
  // 暂停的标签页可能漏掉换号通知，读取明文前重新校验当前会话，而非仅依赖挂载时的身份。
  const session = await api.auth.getSession()
  if (
    session.default_book_id !== bookId ||
    (await partition(session.user.id, session.default_book_id)) !== owner
  )
    throw Error('登录账号已变更，请登录原账号核对')
  const first = await firstDraft(owner)
  return first ? { ...first, content: offlineContent(first.content) } : null
}

export async function confirmRemoval(owner: string, purpose: '退出' | '关闭离线') {
  const { count } = await localState(owner)
  if (
    count &&
    !window.confirm(
      '本机还有 ' + count + ' 笔草稿尚未确认。' + purpose + '会清除它们，已入账的流水不受影响。确定放弃吗？',
    )
  )
    return false
  await disableOwner(owner, count)
  return true
}

export async function allowOfflineLogout(userId: string, bookId: string) {
  // 无法使用 IndexedDB 的浏览器也必须允许退出。
  try {
    if (!offlineSupported()) return true
    return await confirmRemoval(await partition(userId, bookId), '退出')
  } catch {
    return window.confirm('无法核对本机草稿，离线数据可能仍留在设备中。要继续退出吗？')
  }
}

// 网络中断时，即使服务端已经成功入账，前端也可能没收到回执。
// 先查原请求，只对“确实查无此单”重发原键。没有明确结果时绝不自动更换请求号。
export async function reconcileEntry(
  bookId: string,
  draft: Pick<OfflineDraft, 'key' | 'created'>,
  lookup: typeof api.sync.queryRequest,
  submit: (key: string) => Promise<{ receipt?: api.Receipt }>,
) {
  if (!/^web-[a-f0-9]{32}$/.test(draft.key)) throw Error('草稿请求号无效，请手动核对流水')
  let missing = false
  let state: api.RequestState | undefined
  try {
    state = await lookup(bookId, draft.key)
  } catch (err) {
    if (!api.isApiError(err) || err.status !== 404 || err.code !== 'NOT_VISIBLE') throw err
    missing = true
  }
  if (!missing) {
    if (
      state?.state === 'succeeded' &&
      state.resource_id &&
      state.operation_id === 'POST /api/v1/books/' + bookId + '/entries'
    )
      return '已核实原请求入账，没有重复提交'
    throw Error('原请求尚未确认，请稍后核对；不会重复入账')
  }
  // 服务端幂等记录至少保留 30 天，超出窗口时不可贸然重新提交。
  if (!Number.isFinite(draft.created) || Date.now() - draft.created >= 30 * 86400000)
    throw Error('草稿已超过 30 天，请检查原流水后手动处理')
  const result = await submit(draft.key)
  if (!result.receipt?.id) throw Error('未收到入账回执，请稍后核对')
  return '已确认入账'
}

export async function confirmOfflineEntry(
  index: Index,
  owner: string,
  draft: OfflineDraft,
  account: string,
  category: string,
) {
  const next = await readOfflineDraft(owner, index.bookId)
  if (!next || next.key !== draft.key) throw Error('本机草稿已变更，请重新核对')
  const result = await reconcileEntry(index.bookId, next, api.sync.queryRequest, async (key) => {
    if (!Object.hasOwn(index.accountId, account) || !category.trim()) throw Error('请核对账户和分类')
    const item: Item = {
      ...next.content,
      id: key,
      title: next.content.title || category.trim(),
      category: category.trim(),
      account,
    }
    return postItem(index, item, { key })
  })
  await removeDraft(owner, next.key)
  return result
}
