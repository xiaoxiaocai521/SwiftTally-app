import type { Report } from './api'
import { minor } from './api'
import { days, monthOf, monthShift, shiftDay, cents, pad } from './ledger'

/** Summary API uses the end date exclusively. Compare the same elapsed days if still in progress. */
export function reviewPeriods(month: string, today: string) {
  const previous = monthShift(month, -1)
  const provisional = month === monthOf(today)
  const elapsed = provisional ? Math.min(days(month), Number(today.slice(8, 10))) : days(month)
  return {
    provisional,
    current: {
      from: month + '-01',
      to: provisional ? shiftDay(today, 1) : monthShift(month, 1) + '-01',
    },
    previous: {
      from: previous + '-01',
      to: provisional ? shiftDay(previous + '-' + pad(Math.min(elapsed, days(previous))), 1) : month + '-01',
    },
  }
}

export type CategoryReview = { key: string; name: string; current: number; previous: number; delta: number }
export function categoryReview(current: Report, previous: Report): CategoryReview[] {
  const rows = new Map<string, CategoryReview>()
  const accumulate = (report: Report, period: 'current' | 'previous') => {
    for (const group of report.groups) {
      const key = group.key || ''
      const row = rows.get(key) || { key, name: group.label || '未分类', current: 0, previous: 0, delta: 0 }
      row[period] += minor(group.net_expense_minor)
      row.delta = row.current - row.previous
      rows.set(key, row)
    }
  }
  accumulate(current, 'current')
  accumulate(previous, 'previous')
  return Array.from(rows.values()).sort(
    (a, b) => b.current - a.current || a.name.localeCompare(b.name, 'zh-CN'),
  )
}

export function actualMinor(input: string): number | null {
  const value = input.trim()
  if (!value) return null
  try {
    return (value.startsWith('-') ? -1 : 1) * cents(value.replace(/^-/, ''), true)
  } catch {
    return null
  }
}
