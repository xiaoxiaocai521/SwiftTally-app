import { useEffect, useMemo, useRef, useState } from 'react'
import { DownloadSimple, Funnel } from '@phosphor-icons/react'
import {
  cents,
  claimLeft,
  cost,
  dailyTotals,
  id,
  income,
  incoming,
  isBack,
  left,
  movement,
  raw,
  sum,
  transfer,
  together,
  types,
  type Kind,
  type Entry,
} from '@/lib/ledger'
import { CalendarDays, DateField, DayAmounts } from './Calendar'
import { useApp } from './context'
import { DaysList, Empty, EntryRow, Field, Form, Info, Mark, Modal, Segment } from './UI'
import { exportCsv } from './Csv'
import * as api from '@/lib/api'
import {
  postItem,
  restoreItem,
  voidItem,
  readHistory,
  fromApiKind,
  fromApiTime,
  type Index,
} from '@/lib/remote'
import {
  monthWindow,
  searchQuery,
  searchRanges,
  searchSources,
  type EntrySearch,
  type SearchRange,
} from '@/lib/search'
export function Entries() {
  const { book, filters, open, report: r, month, setMonth, money, hidden, go, index } = useApp()
  const [range, setRange] = useState<SearchRange>('本月')
  const [custom, setCustom] = useState(() => monthWindow(month, 3))
  const cross = range !== '本月'
  const { from, through } = range === '自定义' ? custom : monthWindow(month, range === '本月' ? 1 : 3)
  const [keyword, setKeyword] = useState(''),
    [cat, setCat] = useState(filters.category || ''),
    [account, setAccount] = useState(filters.account || ''),
    [kind, setKind] = useState(filters.type || '')
  const [min, setMin] = useState(''),
    [max, setMax] = useState(''),
    [source, setSource] = useState(''),
    [sort, setSort] = useState(false)
  const [view, setView] = useState('列表'),
    [selectedDay, setDay] = useState(filters.day || '')
  const day = selectedDay.startsWith(month) ? selectedDay : ''
  const [show, setShow] = useState(Boolean(cat || account || kind))
  const search = keyword.trim().toLowerCase()
  const query = useMemo(
    () =>
      searchQuery(
        { from, through, keyword, category: cat, kind, account, source, min, max, sort },
        index.accountId,
      ),
    [from, through, keyword, cat, kind, account, source, min, max, sort, index.accountId],
  )
  const invalid = typeof query === 'string'
  const rows = useMemo(
    () =>
      cross || invalid
        ? []
        : r.rows.filter(
            (e) =>
              (!search ||
                [e.title, e.category, e.tags, e.note, e.channel, e.id, e.origin]
                  .join(' ')
                  .toLowerCase()
                  .includes(search)) &&
              (!cat || e.category === cat) &&
              (!account || account === e.account || account === e.to) &&
              (!kind || e.kind === kind) &&
              (!min || e.amount >= Math.round(+min * 100)) &&
              (!max || e.amount <= Math.round(+max * 100)) &&
              (!source || (e.source || '手记') === source),
          ),
    [r.rows, search, cat, account, kind, min, max, source, cross, invalid],
  )
  const visible = useMemo(() => (day ? rows.filter((e) => e.time.startsWith(day)) : rows), [rows, day])
  const ordered = useMemo(
    () => (sort ? [...visible].sort((a, b) => b.amount - a.amount) : visible),
    [sort, visible],
  )
  const pageSize = 100
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [month, day, search, cat, account, kind, min, max, source, sort, range])
  const pages = Math.ceil(visible.length / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const start = current * pageSize
  const byDay = useMemo(() => dailyTotals(view === '日历' ? rows : []), [rows, view])
  function clear() {
    setKeyword('')
    setCat('')
    setAccount('')
    setKind('')
    setMin('')
    setMax('')
    setSource('')
    setDay('')
    setSort(false)
  }
  return (
    <section className="card stack">
      <div className="between">
        <h2>流水明细</h2>
        <div className="flex gap-2">
          {!book.shared && (
            <button className="link" onClick={() => open({ kind: 'import' })}>
              导入
            </button>
          )}
          {!cross && (
            <button
              className="link"
              disabled={!visible.length || hidden}
              onClick={() => exportCsv(visible, book.shared)}
            >
              <DownloadSimple />
              导出
            </button>
          )}
        </div>
      </div>
      <Segment
        values={[...searchRanges]}
        current={range}
        choose={(v) => {
          if (v !== range) setDay('')
          setRange(v as SearchRange)
        }}
      />
      {range === '自定义' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <DateField label="开始日期" value={from} onChange={(v) => setCustom({ ...custom, from: v })} />
          <DateField
            label="结束日期（含）"
            value={through}
            onChange={(v) => setCustom({ ...custom, through: v })}
          />
        </div>
      )}
      {range === '近三个月' && (
        <small>
          {from} 至 {through} · 含所选月份
        </small>
      )}
      <div className="flex gap-2">
        <input
          aria-label="搜索流水"
          maxLength={128}
          placeholder="搜索商户、分类、备注、标签或编号"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <button className="soft shrink-0" aria-expanded={show} onClick={() => setShow(!show)}>
          <Funnel />
          筛选
        </button>
      </div>
      {show && (
        <div className="grid grid-cols-2 gap-3">
          {[
            [kind, setKind, '全部类型', types],
            [
              cat,
              setCat,
              '全部分类',
              Array.from(
                new Set([
                  ...index.categories.map((c) => c.name),
                  ...r.rows.map((e) => e.category).filter(Boolean),
                ]),
              ),
            ],
            [source, setSource, '全部来源', Object.keys(searchSources)],
            [account, setAccount, '全部账户', book.accounts.map((a) => a.name)],
          ]
            .slice(0, book.shared ? 3 : 4)
            .map(([value, setter, title, options]) => (
              <select
                key={String(title)}
                aria-label={String(title)}
                value={String(value)}
                onChange={(e) => (setter as (v: string) => void)(e.target.value)}
              >
                <option value="">{String(title)}</option>
                {(options as string[]).map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ))}
          <input
            type="number"
            min="0"
            placeholder="最低金额"
            aria-label="最低金额"
            step="0.01"
            disabled={hidden}
            value={hidden ? '' : min}
            onChange={(e) => setMin(e.target.value)}
          />
          <input
            type="number"
            min="0"
            placeholder="最高金额"
            aria-label="最高金额"
            step="0.01"
            disabled={hidden}
            value={hidden ? '' : max}
            onChange={(e) => setMax(e.target.value)}
          />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sort} onChange={() => setSort(!sort)} />
            按金额降序
          </label>
          <button className="link" onClick={clear}>
            清除条件
          </button>
        </div>
      )}
      {typeof query === 'string' ? (
        <p className="error" role="alert">
          {query}
        </p>
      ) : cross ? (
        <SearchResults
          key={JSON.stringify([index.selfId, index.bookId, index.bookSeq, query])}
          query={query}
          clear={clear}
        />
      ) : (
        <>
          <Segment values={['列表', '日历']} current={view} choose={setView} />
          {book.shared && (
            <button className="link" onClick={() => go('calendar', { day })}>
              打开情侣日历 · 节日与计划
            </button>
          )}
          {view === '日历' && (
            <CalendarDays
              month={month}
              changeMonth={setMonth}
              showMonths={() => open({ kind: 'month' })}
              selected={day}
              select={(d) => setDay(day === d ? '' : d)}
              detail={(d) => {
                const bill = r.bills.some((b) => b.due === d)
                return (
                  <>
                    {bill && <i className="dueDot" aria-label="待缴账单" role="img" />}
                    <DayAmounts totals={byDay.get(d)} />
                  </>
                )
              }}
            />
          )}
          {day && (
            <button className="link" onClick={() => setDay('')}>
              {day} · 查看整月
            </button>
          )}
          {r.bills
            .filter((b) => b.due === day)
            .map((b) => (
              <button key={b.key} className="soft" onClick={() => open({ kind: 'bill', bill: b })}>
                {b.name} 待缴 {money(b.left)}
              </button>
            ))}
          <small>
            共 {visible.length} 笔　净支出 {money(sum(visible, cost))}　收入 {money(sum(visible, income))}
          </small>
          {visible.length ? (
            sort ? (
              <div>
                {ordered.slice(start, start + pageSize).map((e) => (
                  <EntryRow key={e.id} e={e} />
                ))}
              </div>
            ) : (
              <DaysList rows={visible} start={start} limit={pageSize} />
            )
          ) : (
            <Empty
              title={day ? '这天还没有记录' : '没有符合条件的流水'}
              action={r.rows.length ? '清除条件' : '记第一笔'}
              onClick={() =>
                r.rows.length
                  ? clear()
                  : open({ kind: 'new', draft: day ? { time: day + 'T12:00' } : undefined })
              }
            />
          )}
          {pages > 1 && (
            <div className="between">
              <button
                className="soft"
                disabled={!current}
                onClick={() => {
                  setPage(current - 1)
                  window.scrollTo(0, 0)
                }}
              >
                上一页
              </button>
              <small>
                第 {current + 1} / {pages} 页
              </small>
              <button
                className="soft"
                disabled={current + 1 >= pages}
                onClick={() => {
                  setPage(current + 1)
                  window.scrollTo(0, 0)
                }}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

// 搜索页只保存本页的只读快照，不把旧月份的版本号、流水和分摊写入当前账本。
function searchItem(row: api.Entry, index: Index): Entry {
  const d = row.data
  const kind = fromApiKind(String(d.kind || row.kind))
  const category = index.names.category[String(d.category_id)] || ''
  const split = row.splits?.find((s) => (s.member_user_id || s.member_id) === index.selfId)
  return {
    id: row.id,
    time: fromApiTime(String(d.occurred_at)),
    title: String(d.merchant || category || kind),
    amount: Number(d.amount_minor),
    kind,
    account: index.names.account[String(d.account_id)] || '',
    to: index.names.account[String(d.to_account_id)],
    origin: d.origin_id ? String(d.origin_id) : undefined,
    paid: split?.paid_minor,
    share: split?.share_minor,
    disputed: row.disputed || row.status === 'disputed',
    category,
  }
}

function SearchResults({ query, clear }: { query: EntrySearch; clear: () => void }) {
  const { book, index, hidden, money } = useApp()
  const [cursors, setCursors] = useState<string[]>([])
  const [result, setResult] = useState<api.Page<api.Entry>>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [detail, setDetail] = useState('')
  const top = useRef<HTMLDivElement>(null)
  const cursor = cursors.at(-1)
  useEffect(() => {
    const controller = new AbortController()
    // 键入期间合并请求。筛选变化、换本或离开页面时不能回填旧结果。
    const timer = window.setTimeout(
      async () => {
        try {
          const page = await api.entries.list(index.bookId, { ...query, cursor }, controller.signal)
          if (!controller.signal.aborted) setResult(page)
        } catch (err) {
          if (!controller.signal.aborted) setError(api.isApiError(err) ? err.message : '读取流水失败，请重试')
        }
      },
      cursor ? 0 : 220,
    )
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [index.bookId, query, cursor, retry])
  function navigate(next: string[]) {
    setResult(undefined)
    setError('')
    setCursors(next)
    setRetry((v) => v + 1)
    top.current?.scrollIntoView({ block: 'start' })
  }
  const rows = result?.items.map((e) => searchItem(e, index)) ?? []
  return (
    <div ref={top} className="stack scroll-mt-24">
      {error ? (
        <div role="alert" className="notice">
          {error}
          <button className="link" onClick={() => navigate(cursors)}>
            重试
          </button>
          {cursor && (
            <button className="link" onClick={() => navigate([])}>
              回到首页
            </button>
          )}
        </div>
      ) : !result ? (
        <p role="status">正在查询流水…</p>
      ) : rows.length || cursor ? (
        <>
          <div className="between flex-wrap gap-1">
            <small role="status">
              {cursor || result.next_cursor ? '本页' : '共'} {rows.length} 笔　净支出 {money(sum(rows, cost))}
              　收入 {money(sum(rows, income))}
            </small>
            <button
              className="link"
              disabled={hidden || !rows.length}
              onClick={() => exportCsv(rows, book.shared)}
            >
              <DownloadSimple />
              导出本页
            </button>
          </div>
          <div>
            {rows.map((e) => (
              <button className="entry" key={e.id} onClick={() => setDetail(e.id)}>
                <Mark name={isBack(e) ? e.kind : e.category || e.kind} />
                <span className="entrytext">
                  <span className="min-w-0">
                    <strong className="block truncate">
                      {e.title}
                      {e.disputed && ' · 有异议'}
                    </strong>
                    <small className="block truncate">
                      {e.time.slice(0, 10)} · {e.kind} {e.account}
                    </small>
                  </span>
                  <b
                    className={
                      'money ' + (incoming(e.kind) ? 'text-green' : transfer(e.kind) ? 'text-muted' : '')
                    }
                  >
                    {!hidden && !transfer(e.kind) && (incoming(e.kind) ? '+' : '−')}
                    {money(e.amount)}
                  </b>
                </span>
              </button>
            ))}
          </div>
          {(cursor || result.next_cursor) && (
            <div className="between">
              <button className="soft" disabled={!cursor} onClick={() => navigate(cursors.slice(0, -1))}>
                上一页
              </button>
              <small>第 {cursors.length + 1} 页</small>
              <button
                className="soft"
                disabled={!result.next_cursor}
                onClick={() => navigate([...cursors, result.next_cursor!])}
              >
                下一页
              </button>
            </div>
          )}
        </>
      ) : (
        <Empty title="该时段内没有符合条件的流水" action="清空筛选条件" onClick={clear} />
      )}
      {detail && <Detail key={detail} id={detail} inspect={setDetail} />}
    </div>
  )
}

export function Detail({ id: entryId, inspect }: { id: string; inspect?: (id: string) => void }) {
  const { book, now, open, close, money, hidden, index, act, setMonth } = useApp()
  const [history, setHistory] = useState<Entry[] | null>()
  const [retry, setRetry] = useState(0)
  const dismiss = inspect ? () => inspect('') : close
  useEffect(() => {
    const controller = new AbortController()
    readHistory(index, entryId, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setHistory(rows)
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistory(null)
      })
    return () => controller.abort()
  }, [index, entryId, retry])
  const found = (inspect ? history : book.entries)?.find((r) => r.id === entryId)
  const [confirm, setConfirm] = useState(false)
  const [refund, setRefund] = useState(false)
  const refundIntent = useRef<{ payload: string; key: string } | null>(null)
  if (inspect && !history) {
    return (
      <Modal title="流水详情" onClose={dismiss}>
        {history === null ? (
          <button
            className="link"
            onClick={() => {
              setHistory(undefined)
              setRetry((v) => v + 1)
            }}
          >
            读取详情失败，点击重试
          </button>
        ) : (
          <p role="status">正在读取流水详情…</p>
        )}
      </Modal>
    )
  }
  // 流水可能刚被作废或移到别的账本，此时本地已查不到，提示后关闭而不是崩溃
  if (!found) {
    return (
      <Modal title="流水详情" onClose={dismiss}>
        <p className="notice">这笔流水已不在当前账本，可能已作废或被移除。</p>
        <button className="primary" onClick={dismiss}>
          关闭
        </button>
      </Modal>
    )
  }
  const e = found
  const related = history === null ? null : history?.filter((x) => !x.status && x.id !== entryId)
  const linked = related ?? book.entries.filter((x) => !x.status && (x.origin === e.id || e.origin === x.id))
  const remaining = left({ ...book, entries: linked }, e),
    shared = book.shared
  function back(kind: Kind) {
    open({
      kind: 'new',
      draft: {
        kind,
        origin: e.id,
        title: e.title + kind,
        category: e.category,
        account: e.account,
        goal: e.goal,
        amount: kind === '报销回款' ? claimLeft(book, e) : remaining,
      },
    })
  }
  if (refund)
    return (
      <Modal title="记录共同退款" onClose={() => setRefund(false)}>
        <Form
          submit="确认记录退款"
          onSave={async (data) => {
            const amount = cents(String(data.get('amount')))
            const paid = data.get('receiver') === '我' ? amount : 0
            const time = String(data.get('date'))
            const payload = JSON.stringify([e.id, amount, paid, time, index.entryVersion[e.id]])
            if (refundIntent.current?.payload !== payload)
              refundIntent.current = { payload, key: api.newIdempotencyKey() }
            const { key } = refundIntent.current

            const ok = await act(
              () =>
                postItem(
                  index,
                  {
                    id: id(),
                    kind: '退款',
                    amount,
                    account: '',
                    category: e.category,
                    title: e.title + '退款',
                    origin: e.id,
                    time,
                    paid,
                    source: '手记',
                  },
                  { key },
                ),
              '已记录退款',
            )
            if (ok) close()
          }}
        >
          <small>
            原单 {e.title} · 最多可退 {money(remaining)}。应担按原单比例冲回，已确认的历史结算不变。
          </small>
          <Field title="退款金额">
            <input name="amount" inputMode="decimal" required defaultValue={raw(remaining)} />
          </Field>
          <Field title="实际收到退款的人">
            <select name="receiver" defaultValue={e.paid ? '我' : '对方'}>
              <option>我</option>
              <option>对方</option>
            </select>
          </Field>
          <DateField label="到账时间" withTime name="date" defaultValue={now} min={e.time} max={now} />
        </Form>
      </Modal>
    )
  return (
    <Modal title="流水详情" onClose={dismiss}>
      <div className="stack">
        <div className="text-center">
          <h2>{e.title}</h2>
          <strong className="text-3xl block my-2">{money(e.amount)}</strong>
          <small>
            {e.kind} · {e.time.replace('T', ' ')} · {e.status || '已记账'}
          </small>
        </div>
        <div className="card">
          <Info label="账本">{book.name}</Info>
          {e.category && <Info label="分类">{e.category}</Info>}
          {shared && e.kind === '收入' ? (
            <Info label="共同收入">{money(e.amount)} · 不参与分摊</Info>
          ) : shared && (e.paid === undefined || e.share === undefined) ? (
            <small>这笔历史流水未记录分摊明细。</small>
          ) : shared ? (
            <>
              <Info label={isBack(e) ? '我收到退款' : '我实付'}>{money(e.paid!)}</Info>
              <Info label={isBack(e) ? '我的应担冲回' : '我承担'}>{money(e.share!)}</Info>
              <Info label={isBack(e) ? '对方的应担冲回' : '对方承担'}>{money(e.amount - e.share!)}</Info>
              <Info label={together(book).net >= 0 ? '整本应收' : '整本应付'}>
                {money(Math.abs(together(book).net))}
              </Info>
            </>
          ) : (
            <>
              <Info label={e.account}>{money(movement(e, e.account))}</Info>
              {e.to && <Info label={e.to}>{money(e.amount)}</Info>}
              {e.channel && <Info label="支付渠道">{e.channel}</Info>}
              {e.tags && <Info label="标签">{e.tags}</Info>}
              {e.note && <Info label="备注">{e.note}</Info>}
            </>
          )}
          <Info label={e.status ? '预计净支出变动' : '净支出变动'}>{money(cost(e))}</Info>
          {e.goal && <Info label="目标">{book.goals.find((g) => g.id === e.goal)?.name}</Info>}
          {e.kind === '支出' && <Info label="剩余可退">{money(remaining)}</Info>}
          {!!e.claim && <Info label="报销待收">{money(claimLeft(book, e))}</Info>}
          {['借出', '借入'].includes(e.kind) && (
            <Info label={e.kind === '借出' ? '尚未收回' : '尚未归还'}>{money(remaining)}</Info>
          )}
          <small className="block mt-2 break-all">
            流水编号 {e.id} · {e.source || '手记'}
          </small>
        </div>
        {related === null && <small>跨月关联流水暂时无法读取</small>}
        {linked.map((x) => (
          <button
            key={x.id}
            className="link"
            onClick={() => {
              if (inspect) return inspect(x.id)
              setMonth(x.time.slice(0, 7))
              open({ kind: 'detail', id: x.id })
            }}
          >
            关联 · {x.title} {money(x.amount)}
          </button>
        ))}
        {!!e.history?.length && (
          <details>
            <summary>历史版本（{e.history.length}）</summary>
            {e.history.map((v, i) => (
              <div key={i}>
                <Info label={v.time.replace('T', ' ')}>
                  {v.title} {money(v.amount)}
                </Info>
                {!inspect && !shared && !v.status && (
                  <button
                    className="link"
                    onClick={async () => {
                      const revision = Number((v as { version?: number }).version ?? i + 1)
                      if (
                        await act(
                          () => restoreItem(index, e.id, revision, '恢复历史版本'),
                          '已恢复第 ' + (i + 1) + ' 版',
                        )
                      )
                        close()
                    }}
                  >
                    恢复第 {i + 1} 版
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
        {inspect && (
          <button
            className="soft"
            onClick={() => {
              dismiss()
              setMonth(e.time.slice(0, 7))
              open({ kind: 'detail', id: e.id })
            }}
          >
            前往 {e.time.slice(0, 7)} 查看{!hidden && !book.archived ? '与处理' : ''}
          </button>
        )}
        {!inspect &&
          !book.archived &&
          !hidden &&
          (e.status ? (
            <p className="notice">{e.status === '已作废' ? '这笔流水已作废。' : '请在消息中心处理待办。'}</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {!isBack(e) || !shared ? (
                  <button className="soft" onClick={() => open({ kind: 'new', edit: e })}>
                    {shared ? '提出更正' : '更正'}
                  </button>
                ) : null}
                {!e.origin && (
                  <button
                    className="soft"
                    onClick={() =>
                      open({
                        kind: 'new',
                        draft: {
                          title: e.title,
                          category: e.category,
                          account: e.account,
                          to: e.to,
                          amount: e.amount,
                          kind: e.kind,
                        },
                      })
                    }
                  >
                    复制一笔
                  </button>
                )}
                {e.kind === '支出' && remaining > 0 && (
                  <button
                    className="soft"
                    onClick={() => {
                      if (shared) setRefund(true)
                      else back('退款')
                    }}
                  >
                    退款
                  </button>
                )}
                {claimLeft(book, e) > 0 && (
                  <button className="soft" onClick={() => back('报销回款')}>
                    报销回款
                  </button>
                )}
                {['借出', '借入'].includes(e.kind) && remaining > 0 && (
                  <button className="soft" onClick={() => back(e.kind === '借出' ? '收回' : '归还')}>
                    记录还款
                  </button>
                )}
                {!shared && !e.origin && (
                  <button
                    className="soft"
                    onClick={async () => {
                      const categoryId = index.categoryId[e.category]
                      if (!categoryId) return
                      const ok = await act(
                        () =>
                          api.entries.createTemplate(index.bookId, {
                            name: e.title || e.category || '模板',
                            kind: e.kind === '收入' ? 'income' : 'expense',
                            category_id: categoryId,
                            account_id: e.account ? index.accountId[e.account] : undefined,
                            amount_minor: e.amount || undefined,
                          }),
                        '已加入常用模板',
                      )
                      if (ok) close()
                    }}
                  >
                    存为模板
                  </button>
                )}
                {shared && (
                  <button
                    className="soft"
                    onClick={async () => {
                      const version = index.entryVersion[e.id] ?? 1
                      const ok = await act(
                        () =>
                          e.disputed
                            ? api.shared.resolveDispute(index.bookId, e.id, version)
                            : api.shared.raiseDispute(index.bookId, e.id, '对金额或分摊有异议', version),
                        e.disputed ? '已解除异议' : '已标记异议',
                      )
                      if (ok) close()
                    }}
                  >
                    {e.disputed ? '解除异议' : '标记异议'}
                  </button>
                )}
              </div>
              {!shared &&
                (confirm ? (
                  <div className="notice">
                    作废后将冲回余额、预算和目标的相关变动。
                    <button
                      className="danger block"
                      onClick={async () => {
                        if (await act(() => voidItem(index, e.id, '用户作废'), '已作废')) close()
                      }}
                    >
                      确认作废
                    </button>
                  </div>
                ) : (
                  <button className="danger" onClick={() => setConfirm(true)}>
                    作废流水
                  </button>
                ))}
            </>
          ))}
      </div>
    </Modal>
  )
}
