// 年报只接收服务端限定范围的汇总，不能从当前月的流水推算，金额单位为十进制分。
export type YearReport = {
  year: number
  kind: 'personal' | 'pair'
  totals: {
    entries: number
    days: number
    expense_minor: string
    refund_minor: string
    reimbursement_minor: string
    income_minor: string
  }
  months: { month: number; entries: number }[]
  categories: { name: string; amount_minor: string }[]
  goal_events: number
  reserved_delta_minor: string
  reached: number
  milestones: { name: string; day: string }[]
  pair: {
    dates: number
    wishes: number
    memory_count: number
    memories: { day: string; memory: string }[]
  } | null
}

export function yearMoney(minor: string | bigint, hidden: boolean) {
  if (hidden) return '••••'
  const value = BigInt(minor)
  const absolute = value < 0n ? -value : value
  return (
    '¥' +
    (value < 0n ? '-' : '') +
    (absolute / 100n).toLocaleString('zh-CN') +
    '.' +
    String(absolute % 100n).padStart(2, '0')
  )
}

export function yearAmounts(y: YearReport) {
  const t = y.totals
  return [
    { id: 'expense', label: '支出原额', minor: t.expense_minor },
    { id: 'refund', label: '退款', minor: t.refund_minor },
    { id: 'reimbursement', label: '报销回款', minor: t.reimbursement_minor },
    {
      id: 'net',
      label: '实际净支出',
      minor: BigInt(t.expense_minor) - BigInt(t.refund_minor) - BigInt(t.reimbursement_minor),
    },
    { id: 'income', label: '收入', minor: t.income_minor },
  ] as const
}

export function yearSections(y: YearReport) {
  const pages: ('cover' | 'flows' | 'categories' | 'goals' | 'memories')[] = []
  if (y.totals.entries || y.goal_events || y.pair?.dates) pages.push('cover')
  if (y.totals.entries) pages.push('flows')
  if (y.categories.length) pages.push('categories')
  if (y.goal_events) pages.push('goals')
  if (y.pair?.memories.length) pages.push('memories')
  return pages
}

// 海报使用逐项白名单，绝不从 DOM 截图，也不复制账本名称、分类、目标名、回忆原文等自由文本。
export type YearFact = { id: string; label: string; value: string; amount?: boolean }
export function yearFacts(y: YearReport, hidden: boolean) {
  const facts: YearFact[] = []
  function count(id: string, label: string, value: number, unit: string) {
    if (Number.isSafeInteger(value) && value > 0) facts.push({ id, label, value: value + ' ' + unit })
  }
  if (y.kind === 'pair' && y.pair) {
    count('dates', '完成约会', y.pair.dates, '次')
    count('wishes', '其中实现共同心愿', y.pair.wishes, '个')
    count('memories', '写下共同回忆', y.pair.memory_count, '段')
  }
  count('days', '有收支的日子', y.totals.days, '天')
  count('entries', '收支记录', y.totals.entries, '笔')
  count('reached', '首次存满的目标', y.reached, '个')
  if (y.goal_events && !y.reached) count('events', '目标预留变动', y.goal_events, '笔')
  if (!hidden) {
    if (y.totals.entries)
      for (const { id, label, minor } of yearAmounts(y)) {
        if (BigInt(minor) !== 0n || id === 'net')
          facts.push({ id, label, value: yearMoney(minor, false), amount: true })
      }
    if (y.goal_events)
      facts.push({
        id: 'reserved',
        label: '目标预留净变化',
        value: yearMoney(y.reserved_delta_minor, false),
        amount: true,
      })
  }
  return facts
}

export type YearPoster = {
  year: number
  title: string
  rows: { label: string; value: string }[]
}

export function yearPoster(y: YearReport, hidden: boolean, selected?: ReadonlySet<string>): YearPoster {
  return {
    year: y.year,
    title: y.kind === 'pair' ? '我们一起走过的日子' : '我的年度手记',
    rows: yearFacts(y, hidden)
      .filter((f) => (selected ? selected.has(f.id) : !f.amount))
      .map(({ label, value }) => ({ label, value })),
  }
}
