'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowsClockwise, CaretLeft, CaretRight, DownloadSimple, ImageSquare } from '@phosphor-icons/react'
import { request, isApiError } from '@/lib/api'
import {
  yearAmounts,
  yearFacts,
  yearMoney,
  yearPoster,
  yearSections,
  type YearPoster,
  type YearReport,
} from '@/lib/yearbook'
import { drawYearPoster } from '@/lib/yearPoster'
import { useApp } from './context'
import { Empty, Modal } from './UI'
import '../app/yearbook.css'

export default function Yearbook() {
  const { book, user, index, month, today } = useApp()
  const initial = Number(month.slice(0, 4))
  return (
    <section className="yb stack" aria-label="年度回顾">
      <h1>{book.shared ? '情侣回忆录' : '个人年度报告'}</h1>
      {book.archived ? (
        <p className="notice">账本已归档，无法生成新的年度回顾。</p>
      ) : (
        <YearPicker
          key={JSON.stringify([user.id, index.bookId, initial])}
          initial={initial}
          current={Number(today.slice(0, 4))}
        />
      )}
    </section>
  )
}

function YearPicker({ initial, current }: { initial: number; current: number }) {
  const { book, index } = useApp()
  const [year, setYear] = useState(initial)
  const [reload, setReload] = useState(0)
  const refresh = () => setReload((i) => i + 1)
  // 近期年份可直接选择，当前查看的较早年份也始终可选。
  const choices = new Set([year, initial])
  for (let i = current; i >= Math.max(current - 110, 1000); i--) choices.add(i)
  return (
    <>
      <div className="yb-tools">
        <button
          className="icon"
          aria-label="上一年"
          disabled={year <= 1000}
          onClick={() => setYear(year - 1)}
        >
          <CaretLeft size={19} />
        </button>
        <select aria-label="回顾年份" value={year} onChange={(event) => setYear(Number(event.target.value))}>
          {[...choices]
            .sort((a, b) => b - a)
            .map((y) => (
              <option value={y} key={y}>
                {y} 年
              </option>
            ))}
        </select>
        <button
          className="icon"
          aria-label="下一年"
          disabled={year >= 9999}
          onClick={() => setYear(year + 1)}
        >
          <CaretRight size={19} />
        </button>
        <button className="icon" aria-label="刷新年度回顾" onClick={refresh}>
          <ArrowsClockwise size={21} />
        </button>
      </div>
      <YearLoad key={[year, index.bookSeq, reload, book.shared].join(':')} year={year} refresh={refresh} />
    </>
  )
}

function YearLoad({ year, refresh }: { year: number; refresh: () => void }) {
  const {
    index: { bookId },
    book: { shared },
  } = useApp()
  const [report, setReport] = useState<YearReport>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request<YearReport>('GET', '/books/' + encodeURIComponent(bookId) + '/yearbook', {
      query: { year },
      signal,
    })
      .then((result) => {
        if (signal.aborted) return
        if (
          result.year !== year ||
          result.kind !== (shared ? 'pair' : 'personal') ||
          !!result.pair !== shared
        )
          throw Error('报告与当前账本不符')
        setReport(result)
      })
      .catch((e) => {
        if (!signal.aborted) setError(isApiError(e) ? e.message : '暂时无法读取回顾，请稍后重试')
      })
    return () => controller.abort()
  }, [bookId, shared, year])
  if (error)
    return (
      <div role="alert" className="error">
        {error}
        <button className="link" onClick={refresh}>
          重新读取
        </button>
      </div>
    )
  if (!report) return <p role="status">正在整理 {year} 年的记录…</p>
  const sections = yearSections(report)
  if (!sections.length)
    return (
      <div className="card">
        <Empty title={year + ' 年还没有可回顾的记录'} />
        <p className="minor text-center">
          试试其他年份。这里只收录已入账的收支、目标预留{shared ? '和已完成的约会' : ''}。
        </p>
      </div>
    )
  return <Reader report={report} sections={sections} />
}

type Section = ReturnType<typeof yearSections>[number]
const headings: Record<Section, string> = {
  cover: '这一年',
  flows: '钱从哪来，又去了哪里',
  categories: '支出最多的分类',
  goals: '给未来留一笔',
  memories: '那天写下的话',
}
function Reader({ report: y, sections }: { report: YearReport; sections: Section[] }) {
  const { hidden } = useApp()
  const [page, setPage] = useState(0)
  const [sharing, setSharing] = useState(false)
  const start = useRef<{ x: number; y: number } | null>(null)
  const section = sections[page]
  function move(delta: number) {
    setPage((i) => Math.max(0, Math.min(sections.length - 1, i + delta)))
  }
  return (
    <>
      <div
        className="yb-book"
        role="region"
        aria-label="年度回顾翻页"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            move(e.key === 'ArrowLeft' ? -1 : 1)
          }
        }}
        onTouchStart={(e) => {
          const t = e.touches[0]
          start.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null
        }}
        onTouchCancel={() => {
          start.current = null
        }}
        onTouchEnd={(e) => {
          const from = start.current
          start.current = null
          if (!from || e.touches.length) return
          const t = e.changedTouches[0],
            dx = t.clientX - from.x
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(t.clientY - from.y) * 1.6) move(dx < 0 ? 1 : -1)
        }}
      >
        <div className="yb-pagebar">
          <button className="icon" aria-label="上一页" onClick={() => move(-1)} disabled={page === 0}>
            <CaretLeft size={19} />
          </button>
          <span aria-live="polite" aria-atomic="true">
            {page + 1} / {sections.length} · {headings[section]}
          </span>
          <button
            className="icon"
            aria-label="下一页"
            onClick={() => move(1)}
            disabled={page === sections.length - 1}
          >
            <CaretRight size={19} />
          </button>
        </div>
        <article key={section} className="yb-paper">
          {section === 'cover' ? (
            <Cover report={y} />
          ) : (
            <>
              <small className="yb-kicker">
                {y.year} · {y.pair ? '共同账本' : '个人账本'}
              </small>
              <h2>{headings[section]}</h2>
              {section === 'flows' && (
                <>
                  <dl className="yb-list">
                    {yearAmounts(y).map(({ id, label, minor }) => (
                      <div key={id} className={id === 'net' ? 'yb-net' : ''}>
                        <dt>{label}</dt>
                        <dd>{yearMoney(minor, hidden)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="minor">
                    净支出为支出原额减去退款和报销回款。每笔按实际发生日期归属，跨年退款记在收到的那一年。
                  </p>
                  <Activity report={y} />
                </>
              )}
              {section === 'categories' && (
                <>
                  <p className="minor">按支出原额排列，未扣退款和报销，最多列出五项。</p>
                  <ol className="yb-categories">
                    {y.categories.map(({ name, amount_minor }, i) => (
                      <li key={i}>
                        <div className="between">
                          <span>
                            {i + 1}. {name}
                          </span>
                          <b>{yearMoney(amount_minor, hidden)}</b>
                        </div>
                        {!hidden && (
                          <div className="yb-track" aria-hidden="true">
                            <i
                              style={{
                                width:
                                  Math.min(
                                    100,
                                    (Number(amount_minor) / Math.max(1, Number(y.totals.expense_minor))) *
                                      100,
                                  ) + '%',
                              }}
                            />
                          </div>
                        )}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {section === 'goals' && (
                <>
                  <dl className="yb-list">
                    <div>
                      <dt>目标预留净变化</dt>
                      <dd>{yearMoney(y.reserved_delta_minor, hidden)}</dd>
                    </div>
                    <div>
                      <dt>首次存满</dt>
                      <dd>{y.reached} 个目标</dd>
                    </div>
                  </dl>
                  {!!y.reached && (
                    <ol className="yb-milestones">
                      {y.milestones.map(({ day, name }, i) => (
                        <li key={i}>
                          <time dateTime={day}>{day.slice(5)}</time>
                          {name}
                        </li>
                      ))}
                    </ol>
                  )}
                  <p className="minor">
                    按记录时间计算，{y.pair ? '双方声明的贡献扣除取回' : '预留扣除取回，目标间转移相抵'}
                    ，不算作支出。按现有目标额回看首次存满的日期，取回后再存满不重复计算。
                    {y.reached > y.milestones.length ? '这里只展示最早六个目标。' : ''}
                  </p>
                </>
              )}
              {section === 'memories' && y.pair && (
                <>
                  <p className="minor">
                    仅摘录已完成约会的共同回忆，不会放进分享长图。
                    {y.pair.memory_count > y.pair.memories.length ? '这里展示最近十二段。' : ''}
                  </p>
                  <div className="yb-memories">
                    {y.pair.memories.map(({ day, memory }, i) => (
                      <blockquote key={i}>
                        <time dateTime={day}>{day}</time>
                        <p>{memory}</p>
                      </blockquote>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </article>
      </div>
      <button className="primary" aria-haspopup="dialog" onClick={() => setSharing(true)}>
        <ImageSquare size={22} />
        预览分享长图
      </button>
      {sharing && <Share key={String(hidden)} report={y} hidden={hidden} close={() => setSharing(false)} />}
    </>
  )
}

function Cover({ report: y }: { report: YearReport }) {
  const facts = yearFacts(y, true)
  return (
    <>
      <div className="yb-cover">
        <small>SWIFTTALLY · 年度回顾</small>
        <strong>{y.year}</strong>
        <h2>{y.pair ? '我们一起走过的日子' : '我的年度手记'}</h2>
        <svg viewBox="0 0 500 93" aria-hidden="true">
          <circle cx="250" cy="65" r="45" fill="#ffdf9e" />
          <path d="M0 15 Q90 0 177 50 T360 42 T500 26 V93 H0Z" fill="#9fc7af" />
          <path d="M0 39 C150 20 250 130 500 40 V93 H0Z" fill="#fffdf7" />
        </svg>
      </div>
      <dl className="yb-facts">
        {facts.map((f) => (
          <div key={f.id}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="minor">
        {y.pair
          ? '只看这本共同账本。每个已完成计划算一次约会，分次付款不重复计数。'
          : '按本账本的收支发生日期和目标预留记录整理，不包括转账和待确认流水。'}
      </p>
    </>
  )
}

function Activity({ report: y }: { report: YearReport }) {
  const max = Math.max(1, ...y.months.map((m) => m.entries))
  return (
    <figure className="yb-activity">
      <figcaption>每月收支笔数</figcaption>
      <ol aria-label="各月收支笔数">
        {Array.from({ length: 12 }, (_, i) => {
          const n = y.months.find((m) => m.month === i + 1)?.entries ?? 0
          return (
            <li key={i} title={i + 1 + ' 月 · ' + n + ' 笔'}>
              <i aria-hidden="true" style={{ height: n ? Math.max(3, Math.round((n / max) * 55)) : 1 }} />
              <span>
                {i + 1}
                <span className="sr-only">月，共 {n} 笔</span>
              </span>
            </li>
          )
        })}
      </ol>
    </figure>
  )
}

function Share({ report, hidden, close }: { report: YearReport; hidden: boolean; close: () => void }) {
  const facts = yearFacts(report, hidden)
  const [selected, setSelected] = useState(() => new Set(facts.filter((f) => !f.amount).map((f) => f.id)))
  const poster = useMemo(() => yearPoster(report, hidden, selected), [report, hidden, selected])
  return (
    <Modal title="预览分享长图" onClose={close}>
      <div className="stack yb-share">
        <p className="minor">
          只在本机生成。账户、备注、回忆原文和自填名称不会入图。
          {hidden ? '已隐藏金额，无法勾选金额项。' : '金额默认不选，请逐项核对。'}
        </p>
        <fieldset>
          <legend>选择要分享的内容</legend>
          {facts.map((f) => (
            <label key={f.id}>
              <input
                type="checkbox"
                aria-label={f.label}
                checked={selected.has(f.id)}
                onChange={(e) => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(f.id)
                  else next.delete(f.id)
                  setSelected(next)
                }}
              />
              <span>{f.label}</span>
              <b>{f.amount && !selected.has(f.id) ? '未入图' : f.value}</b>
            </label>
          ))}
        </fieldset>
        {poster.rows.length ? (
          <PosterPreview key={[...selected].join('-')} poster={poster} />
        ) : (
          <p role="status">请至少勾选一项内容。</p>
        )}
      </div>
    </Modal>
  )
}

function PosterPreview({ poster }: { poster: YearPoster }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [href, setHref] = useState('')
  const [error, setError] = useState(false)
  useLayoutEffect(() => {
    let cancelled = false,
      url = ''
    try {
      const node = canvas.current!
      drawYearPoster(node, poster)
      node.toBlob((blob) => {
        if (cancelled) return
        if (!blob) {
          setError(true)
          return
        }
        url = URL.createObjectURL(blob)
        setHref(url)
      }, 'image/png')
    } catch {
      setError(true)
    }
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [poster])
  const description = [
    poster.year,
    poster.title,
    ...poster.rows.map((row) => row.label + ' ' + row.value),
  ].join('，')
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={'长图预览：' + description} />
      {error ? (
        <p className="error" role="alert">
          这个浏览器无法生成图片，请换用支持画布的浏览器。
        </p>
      ) : href ? (
        <a className="primary" download={'SwiftTally-' + poster.year + '.png'} href={href}>
          <DownloadSimple size={22} />
          下载长图 PNG
        </a>
      ) : (
        <p role="status">正在生成长图…</p>
      )}
    </>
  )
}
