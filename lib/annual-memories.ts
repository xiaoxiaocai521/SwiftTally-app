import { request, type Report } from './api'
import { shiftDay } from './ledger'
import { planner, type PlannerRow } from './planner'

export type MemoryDate = PlannerRow<'date'>
export type AnnualMemory = {
  year: string
  through: string
  finished: MemoryDate[]
  wishes: MemoryDate[]
  places: string[]
  upcoming: number
  memoryCount: number
  netExpense: number
}

export function annualRange(year: string, today: string) {
  if (!/^[1-9][0-9]{3}$/.test(year) || year > today.slice(0, 4)) throw Error('请选择有效年份')
  const through = year === today.slice(0, 4) ? today : year + '-12-31'
  return { from: year + '-01-01', to: shiftDay(through, 1), through }
}

/** The planner exposes dates by plan day; calculated spending is a separate actual-date ledger report. */
export function collectAnnualMemory(
  year: string,
  today: string,
  rows: PlannerRow[],
  report: Pick<Report, 'net_expense_minor'>,
): AnnualMemory {
  const { from, through } = annualRange(year, today)
  const unique = new Map<string, MemoryDate>()
  for (const row of rows) {
    if (row.kind !== 'date') continue
    const prior = unique.get(row.id)
    if (!prior || row.version >= prior.version) unique.set(row.id, row)
  }
  const all = [...unique.values()].filter((r) => r.data.day >= from && r.data.day <= year + '-12-31')
  const finished = all
    .filter((r) => r.data.done && r.data.day <= through)
    .sort((a, b) => a.data.day.localeCompare(b.data.day) || a.id.localeCompare(b.id))
  const places = [...new Set(finished.map((r) => r.data.place.trim()).filter(Boolean))]
  const netExpense = Number(report.net_expense_minor)
  if (!Number.isSafeInteger(netExpense)) throw Error('金额超出可安全展示的范围')
  return {
    year,
    through,
    finished,
    wishes: finished.filter((r) => r.data.wish),
    places,
    upcoming: all.filter((r) => !r.data.done).length,
    memoryCount: finished.filter((r) => r.data.memory.trim()).length,
    netExpense,
  }
}

export async function loadAnnualMemory(bookId: string, year: string, today: string, signal: AbortSignal) {
  const { from, to } = annualRange(year, today)
  const months = Array.from({ length: 12 }, (_, i) => year + '-' + String(i + 1).padStart(2, '0'))
  // The calendar endpoint is month-scoped and unpaginated; the wish pool returns all dates marked as wishes.
  const rows = (await planner.get(bookId, year + '-01', 'wishes', signal)).items
  // Limit concurrent requests so a year view does not flood the connection pool.
  for (let i = 0; i < months.length; i += 3) {
    const group = await Promise.all(
      months.slice(i, i + 3).map((month) => planner.get(bookId, month, 'calendar', signal)),
    )
    rows.push(...group.flatMap((r) => r.items))
  }
  const spend = await request<Report>('GET', '/books/' + bookId + '/reports/summary', {
    query: { from, to, group_by: 'month' },
    signal,
  })
  return collectAnnualMemory(year, today, rows, spend)
}
