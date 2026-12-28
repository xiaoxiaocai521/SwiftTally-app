import { useEffect, useState } from 'react'
import * as api from '@/lib/api'
import { monthOf, monthShift, shiftDay } from '@/lib/ledger'
import { actualMinor, categoryReview, reviewPeriods } from '@/lib/monthly-review'
import { useApp } from './context'
import { Bar, Info, More } from './UI'

async function all<T>(load: (cursor?: string) => Promise<api.Page<T>>) {
  const items: T[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await load(cursor)
    items.push(...page.items)
    cursor = page.next_cursor
    if (cursor && cursors.has(cursor)) throw Error('分页返回重复游标')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return items
}

type Review = {
  current: api.Report
  previous: api.Report
  budget: api.Budget | null
  accounts: api.Account[] | null
  goals: api.Goal[] | null
}
type RequestState = { key: string; data?: Review; error?: string }

export function MonthlyReview() {
  const { index, today, money, hidden, go, book } = useApp()
  const activeMonth = monthOf(today)
  const [month, setMonth] = useState(() => monthShift(activeMonth, -1))
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<RequestState>()
  const [actual, setActual] = useState<Record<string, string>>({})
  const period = reviewPeriods(month, today)
  const requestKey = [index.bookId, index.bookSeq, month, period.current.to, attempt].join(':')
  useEffect(() => {
    setActual({})
  }, [index.bookId, month, hidden])
  useEffect(() => {
    if (book.shared) return
    let live = true
    const optional = async <T,>(promise: Promise<T>) => promise.catch(() => null)
    Promise.all([
      api.planning.report(index.bookId, { ...period.current, group_by: 'category' }),
      api.planning.report(index.bookId, { ...period.previous, group_by: 'category' }),
      optional(api.planning.getBudget(index.bookId, month)),
      optional(all((cursor) => api.accounts.list(index.bookId, { cursor, limit: 100 }))),
      optional(all((cursor) => api.goals.list(index.bookId, { cursor, limit: 100 }))),
    ])
      .then(([current, previous, budget, accounts, goals]) => {
        if (live) setState({ key: requestKey, data: { current, previous, budget, accounts, goals } })
      })
      .catch((err) => {
        if (live)
          setState({ key: requestKey, error: api.isApiError(err) ? err.message : '月报读取失败，请稍后重试' })
      })
    return () => {
      live = false
    }
  }, [requestKey, book.shared])

  if (book.shared)
    return (
      <section className="card stack">
        <h2>月末财务复盘</h2>
        <p>请先切换到个人账本。</p>
        <More onClick={() => go('home', { scope: 'personal' })}>打开个人账本</More>
      </section>
    )
  const ready = state?.key === requestKey ? state : undefined
  const data = ready?.data
  const show = data && categoryReview(data.current, data.previous)
  const increased = show?.filter((row) => row.delta > 0).sort((a, b) => b.delta - a.delta)
  const spent = data ? api.minor(data.current.net_expense_minor) : 0
  const earned = data ? api.minor(data.current.income_minor) : 0
  const priorSpent = data ? api.minor(data.previous.net_expense_minor) : 0
  const budgetLimit = data?.budget?.version ? api.minor(data.budget.limit_minor) : null
  const accounts = data?.accounts?.filter((account) => !account.archived && account.class === 'ordinary')
  const missingOpening = accounts?.filter((a) => a.balance_minor == null).length || 0
  const savingGoals = data?.goals?.filter(
    (g) =>
      g.mode !== 'spending' &&
      g.state !== 'archived' &&
      g.state !== 'pending' &&
      api.minor(g.target_minor) > 0,
  )
  const largest = increased?.[0]
  const activeGoals = savingGoals?.filter(
    (g) => g.state !== 'paused' && api.minor(g.reserved_minor) < api.minor(g.target_minor),
  )
  const suggestions: { label: string; action: () => void }[] = []
  if (budgetLimit === null && data?.budget)
    suggestions.push({
      label: '本期尚未设置预算；先根据收入、固定账单和实际支出为下月设一个可执行的额度。',
      action: () => go('budget', { month: monthShift(month, 1) }),
    })
  if (budgetLimit !== null && spent > budgetLimit)
    suggestions.push({
      label: '本期净支出超过预算；优先检查超支类别，再调整下月额度。',
      action: () => go('budget', { month: monthShift(month, 1) }),
    })
  if (largest && !hidden)
    suggestions.push({
      label:
        '「' +
        largest.name +
        '」是净支出增加最多的分类（增加 ' +
        money(largest.delta) +
        '）。先核对是否为一次性支出，再决定能否减少或延后。',
      action: () => go('entries', { month, category: largest.name }),
    })
  if (spent > earned)
    suggestions.push({
      label: '本期净支出高于收入，可先检查待缴固定账单和现金预测，不把预计收入当成到账资金。',
      action: () => go('budget', { month }),
    })
  if (accounts?.length)
    suggestions.push({
      label: '拿实际账户账单核对当前余额；差额未确认前不要调整或补记。',
      action: () => go('accounts'),
    })
  if (activeGoals?.length)
    suggestions.push({
      label: '目标「' + activeGoals[0].name + '」仍有储蓄缺口；结合下月可用现金设置可承受的储蓄计划。',
      action: () => go('goals'),
    })

  return (
    <div className="stack">
      <section className="card stack">
        <h2>月末财务复盘</h2>
        <p className="text-muted">
          按实际收支日期自动汇总。默认显示最近一个完整月，流水更正后重新计算，不冻结、不修改账本。
        </p>
        <label className="stack">
          <span>复盘月份</span>
          <input
            type="month"
            aria-label="复盘月份"
            value={month}
            max={activeMonth}
            min="1900-01"
            onChange={(e) => {
              const next = e.target.value
              if (/^\d{4}-\d{2}$/.test(next) && next <= activeMonth && next >= '1900-01') setMonth(next)
            }}
          />
        </label>
        <p className="notice">
          {period.current.from} 至 {shiftDay(period.current.to, -1)}
          {period.provisional ? ' · 本月进行中，数据仅供阶段复盘' : ' · 完整自然月'}
        </p>
        <button className="soft" onClick={() => setAttempt((x) => x + 1)}>
          重新生成月报
        </button>
        {!ready && <p role="status">正在生成月报…</p>}
        {ready?.error && <p role="alert">{ready.error}，可点击重新生成月报。</p>}
      </section>
      {data && (
        <>
          <section className="card stack">
            <h2>本期收支</h2>
            <div className="notice">
              <small>收支结余（非账户余额）</small>
              <h2>{money(earned - spent)}</h2>
            </div>
            <Info label="收入">{money(earned)}</Info>
            <Info label="净支出">{money(spent)}</Info>
            <Info label={period.provisional ? '较上月同区间净支出' : '较上月净支出'}>
              {money(spent - priorSpent)}
            </Info>
            <small>
              对照区间：{period.previous.from} 至 {shiftDay(period.previous.to, -1)}
              。退款、报销按账务净额汇总。
            </small>
            <Info label="预算">
              {!data.budget ? '读取失败' : budgetLimit === null ? '未设预算' : money(budgetLimit)}
            </Info>
            {budgetLimit !== null && (
              <Info label="预算剩余（未扣未来待缴）">{money(budgetLimit - spent)}</Info>
            )}
            <More onClick={() => go('entries', { month })}>查看本期流水</More>
          </section>
          <section className="card stack">
            <h2>钱花在哪了</h2>
            {!show?.some((c) => c.current) && <p>本期未统计到非零分类净支出。</p>}
            {show
              ?.filter((c) => c.current !== 0)
              .slice(0, 8)
              .map((c) => (
                <div key={c.key} className="stack gap-1">
                  <Info label={c.name}>{money(c.current)}</Info>
                  {!hidden && (
                    <Bar
                      value={Math.max(0, c.current)}
                      total={show.reduce((sum, row) => sum + Math.max(0, row.current), 0)}
                    />
                  )}
                </div>
              ))}
            {show && show.filter((c) => c.current).length > 8 && (
              <small>显示净支出排名前 8 个分类，完整数值请查看收支分析。</small>
            )}
            <More onClick={() => go('insights', { month })}>查看收支分析</More>
          </section>
          <section className="card stack">
            <h2>哪些开销增加了</h2>
            {increased?.length ? (
              increased.slice(0, 5).map((c) => (
                <div key={c.key}>
                  <Info label={c.name}>{hidden ? '••••' : '+' + money(c.delta)}</Info>
                  <small>
                    {hidden ? '金额已隐藏' : '对照期 ' + money(c.previous) + ' · 本期 ' + money(c.current)}
                  </small>
                </div>
              ))
            ) : (
              <p>本期分类净支出未出现增加。</p>
            )}
            <small>仅按已入账数据比较；未记录的支出无法统计。</small>
          </section>
          <section className="card stack">
            <h2>当前账户核对</h2>
            <p className="text-muted">
              这是生成月报时的账户账面余额，不代表历史月末或银行实际余额。可在下方临时填入实际金额进行比对，不保存、不改账。
            </p>
            {!accounts ? (
              <p>账户读取失败，可重新生成月报。</p>
            ) : !accounts.length ? (
              <p>暂无普通账户。</p>
            ) : (
              accounts.map((a) => {
                const value = actualMinor(actual[a.id] || '')
                const expected = a.balance_minor == null ? null : api.minor(a.balance_minor)
                return (
                  <div key={a.id} className="stack">
                    <Info label={a.name}>{expected === null ? '未补录账面余额' : money(expected)}</Info>
                    {expected !== null && !hidden && (
                      <>
                        <label className="stack gap-1">
                          <span className="text-muted">实际余额（元）</span>
                          <input
                            aria-label={a.name + '实际余额'}
                            inputMode="decimal"
                            placeholder="填入账单上的余额"
                            value={actual[a.id] || ''}
                            onChange={(e) => setActual((v) => ({ ...v, [a.id]: e.target.value }))}
                          />
                        </label>
                        <small role="status">
                          {!actual[a.id]?.trim()
                            ? '待核对'
                            : value === null
                              ? '请输入最多两位小数的金额'
                              : value === expected
                                ? '本次输入与账面余额相符'
                                : '差额（实际减账面） ' + money(value - expected)}
                        </small>
                      </>
                    )}
                  </div>
                )
              })
            )}
            {missingOpening > 0 && <p>部分账户未补录余额，暂不能对账。</p>}
            {hidden && <small>金额已隐藏；显示金额后可填写实际余额。</small>}
            <More onClick={() => go('accounts')}>管理账户与正式对账</More>
          </section>
          <section className="card stack">
            <h2>当前存钱目标</h2>
            <p className="text-muted">以下为最新目标进度，不是历史月末快照。</p>
            {!savingGoals ? (
              <p>目标读取失败，可重新生成月报。</p>
            ) : !savingGoals.length ? (
              <p>暂无储蓄目标。</p>
            ) : (
              savingGoals.map((g) => {
                const saved = api.minor(g.reserved_minor),
                  target = api.minor(g.target_minor)
                return (
                  <div key={g.id} className="stack gap-1">
                    <Info label={g.name}>
                      {money(saved)} / {money(target)}
                    </Info>
                    {!hidden && <Bar value={saved} total={target} />}
                    <small>
                      {hidden ? '金额已隐藏' : saved >= target ? '已达标' : '还差 ' + money(target - saved)}
                      {g.state === 'paused' ? ' · 已暂停' : ''}
                    </small>
                  </div>
                )
              })
            )}
            <More onClick={() => go('goals')}>查看存钱目标</More>
          </section>
          <section className="card stack">
            <h2>下月可采取的行动</h2>
            <small>根据本期已知账务数据生成的提醒，不会自动修改预算、安排支出或记账。</small>
            {suggestions.length ? (
              suggestions.map((s) => (
                <div key={s.label} className="stack gap-2">
                  <p>{s.label}</p>
                  <More onClick={s.action}>去查看</More>
                </div>
              ))
            ) : (
              <p>当前已知数据不足以生成具体调整建议，可先补齐收入、支出及预算。</p>
            )}
          </section>
        </>
      )}
    </div>
  )
}
