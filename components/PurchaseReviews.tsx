import { useEffect, useRef, useState } from 'react'
import { ArrowsClockwise, Heart, Leaf } from '@phosphor-icons/react'
import {
  isApiError,
  newIdempotencyKey,
  purchaseReviews,
  type PurchaseReview,
  type ReviewList,
  type ReviewRating,
} from '@/lib/api'
import { fromApiTime } from '@/lib/remote'
import { useApp } from './context'
import { Empty, Segment } from './UI'

const choices: [ReviewRating, string][] = [
  ['worth', '值得'],
  ['neutral', '一般'],
  ['regret', '后悔'],
  ['skip', '跳过'],
]

export default function PurchaseReviews() {
  const { book, index, money, notify, today, go } = useApp()
  const [data, setData] = useState<ReviewList>()
  const [tab, setTab] = useState('待回访')
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const intent = useRef<{ fingerprint: string; key: string } | null>(null)
  const locked = useRef(false)
  const available = !book.shared && !book.archived

  useEffect(() => {
    if (!available) return
    const request = new AbortController()
    setLoading(true)
    setError('')
    purchaseReviews
      .list(index.bookId, request.signal)
      .then((next) => {
        if (!request.signal.aborted) setData(next)
      })
      .catch(() => {
        if (request.signal.aborted) return
        setData(undefined)
        setError('暂时读不到回访记录，请刷新重试。')
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false)
      })
    return () => request.abort()
  }, [available, index.bookId, reload, today])

  if (!available) return <p className="notice">买后回访仅在个人账本中开放。</p>

  async function rate(row: PurchaseReview, rating: ReviewRating) {
    if (locked.current || loading || row.rating === rating) return
    locked.current = true
    setSaving(true)
    setError('')
    const fingerprint = JSON.stringify([
      index.bookId,
      row.id,
      row.entry_version,
      row.net_minor,
      row.version,
      rating,
    ])
    if (intent.current?.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: newIdempotencyKey() }
    try {
      await purchaseReviews.save(index.bookId, row, rating, intent.current.key)
      intent.current = null
      notify(rating === 'skip' ? '已跳过，不计入评价' : '回访已保存')
      setLoading(true)
      setReload((n) => n + 1)
    } catch (e) {
      setError(isApiError(e) ? e.message : '保存结果未知，请先刷新确认。')
    } finally {
      locked.current = false
      setSaving(false)
    }
  }

  const pending = tab === '待回访'
  const rows = pending ? data?.pending : data?.history
  return (
    <div className="decisionLayout">
      <section className="card stack min-w-0">
        <div className="between">
          <h1 className="planTitle">
            <Leaf size={24} weight="duotone" />
            买后回访
          </h1>
          <button
            className="icon"
            aria-label="刷新买后回访"
            disabled={saving || loading}
            onClick={() => setReload((n) => n + 1)}
          >
            <ArrowsClockwise size={21} />
          </button>
        </div>
        <p>再选一次，还会买吗？满 7 天的个人支出才会出现。可以跳过，也可以以后再来，不改变余额。</p>
        <Segment values={['待回访', '最近回访']} current={tab} choose={setTab} />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {loading && !data && <p role="status">正在读取回访…</p>}
        {rows && !rows.length && <Empty title={pending ? '暂时没有待回访的购买' : '还没有回访记录'} />}
        {!!rows?.length && (
          <small>
            {pending ? '从最近的购买开始，每次最多展示 10 笔。' : '最近 20 笔回访，选其他选项即可更改。'}
            金额已扣除退款和报销，全部退回的购买不再显示。
          </small>
        )}
        {rows?.map((row) => (
          <article
            key={row.id}
            className="stack min-w-0 border-t border-[var(--line)] pt-4"
            aria-label={row.merchant || row.category}
          >
            <div className="between gap-2 flex-wrap">
              <div className="min-w-0">
                <h3 className="break-all">{row.merchant || row.category}</h3>
                <small>
                  {fromApiTime(row.occurred_at).slice(0, 10)} · {row.category}
                </small>
              </div>
              <strong className="break-all">{money(row.net_minor)}</strong>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {choices.map(([value, title]) => (
                <button
                  key={value}
                  className={row.rating === value ? 'primary px-1!' : 'soft px-1!'}
                  aria-pressed={row.rating === value}
                  disabled={saving || loading}
                  onClick={() => rate(row, value)}
                >
                  {title}
                </button>
              ))}
            </div>
          </article>
        ))}
      </section>
      <aside className="stack min-w-0">
        <section className="card stack">
          <h2 className="planTitle">
            <Heart size={22} weight="duotone" />
            分类感受
          </h2>
          <small>只统计当前个人账本中仍有效的评价。跳过不计入。</small>
          {data && !data.categories.length && <p>做出第一次评价后，在这里看看哪些消费更值得。</p>}
          {data?.categories.map((c) => (
            <div key={c.category}>
              <div className="between gap-2">
                <b className="break-all">{c.category}</b>
                <small className="shrink-0">共 {c.worth + c.neutral + c.regret} 笔</small>
              </div>
              <div className="flex rounded-full h-2 overflow-hidden my-2" aria-hidden="true">
                <span className="bg-emerald-600" style={{ flex: c.worth }} />
                <span className="bg-stone-300" style={{ flex: c.neutral }} />
                <span className="bg-orange-400" style={{ flex: c.regret }} />
              </div>
              <small>
                值得 {c.worth} · 一般 {c.neutral} · 后悔 {c.regret}
              </small>
            </div>
          ))}
          <button className="soft" onClick={() => go('cooling')}>
            打开消费冷静期
          </button>
        </section>
      </aside>
    </div>
  )
}
