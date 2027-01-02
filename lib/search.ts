import { cents, monthShift, shiftDay, type Kind } from './ledger'
import type { entries } from './api'

export const searchRanges = ['本月', '近三个月', '自定义'] as const
export type SearchRange = (typeof searchRanges)[number]

// /entries 的 from、to 是账本时区内的左闭右开区间；用户在日历选的结束日则算在内。
export function monthWindow(month: string, count: 1 | 3) {
  const from = monthShift(month, 1 - count) + '-01'
  const to = monthShift(month, 1) + '-01'
  return { from, through: shiftDay(to, -1) }
}

const kinds: Record<Kind, string> = {
  支出: 'expense',
  收入: 'income',
  转账: 'transfer',
  还款: 'repayment',
  退款: 'refund',
  报销回款: 'reimbursement',
  借出: 'lend',
  收回: 'collect',
  借入: 'borrow',
  归还: 'return_personal',
}

export const searchSources: Record<string, string> = {
  手记: 'web',
  CSV: 'import',
  栗子: 'assistant',
  Agent: 'mcp',
  系统: 'worker',
}

export type EntrySearch = NonNullable<Parameters<typeof entries.list>[1]> & {
  sort?: 'amount_desc'
  category_name?: string
}

type Conditions = {
  from: string
  through: string
  keyword: string
  category: string
  kind: string
  account: string
  source: string
  min: string
  max: string
  sort: boolean
}

function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && shiftDay(day, 0) === day
}

export function searchQuery(c: Conditions, accountIds: Record<string, string>): EntrySearch | string {
  if (!validDay(c.from) || !validDay(c.through) || c.through === '9999-12-31') return '请选择有效的查询日期'
  if (c.through < c.from) return '结束日期不能早于开始日期'
  if (c.kind && !Object.hasOwn(kinds, c.kind)) return '请选择有效的流水类型'
  if (c.source && !Object.hasOwn(searchSources, c.source)) return '请选择有效的流水来源'
  if (c.account && !Object.hasOwn(accountIds, c.account)) return '该账户已不可用，请重新选择'
  const q = c.keyword.trim()
  if (Array.from(q).length > 128) return '搜索内容不能超过 128 个字符'
  try {
    const min = c.min ? cents(c.min, true) : undefined
    const max = c.max ? cents(c.max, true) : undefined
    if (min !== undefined && max !== undefined && min > max) return '最低金额不能高于最高金额'
    return {
      from: c.from,
      to: shiftDay(c.through, 1),
      q: q || undefined,
      kind: kinds[c.kind as Kind],
      category_name: c.category || undefined,
      account_id: c.account ? accountIds[c.account] : undefined,
      source: searchSources[c.source],
      min_minor: min,
      max_minor: max,
      sort: c.sort ? 'amount_desc' : undefined,
      limit: 50,
    }
  } catch {
    return '请输入有效金额，最多两位小数'
  }
}
