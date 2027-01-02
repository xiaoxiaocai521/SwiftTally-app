'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AirplaneTilt,
  ArrowClockwise,
  Camera,
  MapPin,
  PencilSimple,
  Plus,
  Trash,
} from '@phosphor-icons/react'
import { isApiError, newIdempotencyKey } from '@/lib/api'
import {
  tripAPI,
  tripMoney,
  tripSummary,
  type Trip,
  type TripExpense,
  type TripSummary,
  type TripWrite,
} from '@/lib/trips'
import { useApp } from './context'
import { Bar, Modal } from './UI'
import { AddTripPhoto, EditTrip, TripPicker } from './TripForms'
import '@/app/trips.css'

type Dialog =
  | { kind: 'create' | 'edit' | 'link' | 'add_photo' | 'delete' }
  | { kind: 'unlink'; entry: TripExpense }
  | { kind: 'photo'; id: string }
const headings = {
  create: '新建旅行',
  edit: '编辑旅行',
  link: '关联已有支出',
  add_photo: '添加旅行照片',
  delete: '删除旅行',
  unlink: '解除关联',
  photo: '旅行照片',
}

export default function Trips() {
  const { user, index } = useApp()
  return <TripBoard key={user.id + ':' + index.bookId} />
}

function TripBoard() {
  const {
    index: { bookId, bookSeq },
    book,
    hidden,
    toggle,
    notify,
  } = useApp()
  const api = useMemo(() => tripAPI(bookId), [bookId])
  const [data, setData] = useState<{ items: TripSummary[]; trip?: Trip }>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [modal, setModal] = useState<Dialog>()
  const [problem, setProblem] = useState('')
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const last = useRef<{ intent: string; key: string } | undefined>(undefined)
  const selected = useRef('')
  const read = useRef<AbortController | null>(null)
  const write = useRef<AbortController | null>(null)

  const load = useCallback(
    async (id = selected.current) => {
      read.current?.abort()
      const ctl = new AbortController()
      read.current = ctl
      const { signal } = ctl
      setLoading(true)
      try {
        const { items } = await api.list(signal)
        const target = items.find((item) => item.id === id) || items[0]
        const trip = target ? await api.read(target.id, signal) : undefined
        if (!signal.aborted) {
          selected.current = trip?.id ?? ''
          setData({ items, trip })
          setError('')
        }
      } catch (e) {
        if (!signal.aborted) {
          setData(undefined)
          setError(isApiError(e) ? e.message : '读取旅行失败，请稍后重试')
        }
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    },
    [api],
  )

  useEffect(
    () => () => {
      read.current?.abort()
      write.current?.abort()
    },
    [],
  )
  useEffect(() => {
    if (modal || write.current) return
    void load()
    const sync = () => {
      if (!document.hidden && !document.querySelector('dialog[open]') && !write.current) void load()
    }
    if (book.shared) {
      const timer = setInterval(sync, 30000)
      document.addEventListener('visibilitychange', sync)
      return () => {
        clearInterval(timer)
        document.removeEventListener('visibilitychange', sync)
      }
    }
  }, [load, bookSeq, book.shared, modal])
  const trip = data?.trip
  const editable = !hidden && !book.archived
  useEffect(() => {
    if (!editable) setModal(undefined)
  }, [editable])
  function open(dialog: Dialog) {
    if (loading || !editable || write.current) return
    setConflict(false)
    setProblem('')
    setModal(dialog)
  }
  function close() {
    if (!write.current) setModal(undefined)
  }
  async function change(command: TripWrite, message: string) {
    if (write.current || !editable || conflict) return
    const ctl = new AbortController()
    write.current = ctl
    setBusy(true)
    setProblem('')
    try {
      const intent = JSON.stringify(command)
      if (last.current?.intent !== intent) last.current = { intent, key: newIdempotencyKey() }
      const receipt = await api.save(command, last.current.key, ctl.signal)
      if (ctl.signal.aborted) return
      last.current = undefined
      selected.current = receipt.version ? receipt.id : ''
      setLoading(true)
      setModal(undefined)
      notify(message)
    } catch (e) {
      if (!ctl.signal.aborted) {
        setProblem(isApiError(e) ? e.message : '保存失败，请重试')
        if (isApiError(e) && [403, 404, 409].includes(e.status)) setConflict(true)
      }
    } finally {
      write.current = null
      if (!ctl.signal.aborted) setBusy(false)
    }
  }
  const path = '/' + encodeURIComponent(trip?.id || '')
  const version = trip?.version || 0
  const photoURL = (pic: string) => api.photo(trip!.id, pic)
  const disabled = busy || conflict
  return (
    <div className="stack trips" aria-busy={loading}>
      <div className="trip-heading">
        <h1>旅行账本</h1>
        <button className="icon" aria-label="刷新旅行" disabled={loading} onClick={() => void load()}>
          <ArrowClockwise size={21} />
        </button>
        {editable && (
          <button className="soft" disabled={loading || !data} onClick={() => open({ kind: 'create' })}>
            <Plus size={18} />
            新建旅行
          </button>
        )}
      </div>
      {hidden && (
        <div className="notice between">
          <span>金额和照片已隐藏</span>
          <button className="link" onClick={toggle}>
            显示并编辑
          </button>
        </div>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}，请刷新旅行
        </p>
      ) : !data ? (
        <p role="status">正在读取旅行…</p>
      ) : !trip ? (
        <section className="card trip-empty stack">
          <AirplaneTilt size={52} weight="duotone" aria-hidden="true" />
          <h2>{book.shared ? '两个人，下一站去哪？' : '下一站，想去哪？'}</h2>
          <p>
            先定下日期和预算，再把车票、住宿和沿途的花费从{book.shared ? '共同' : '个人'}
            账本关联过来。退款跟着原单走，不用再记一笔。
          </p>
        </section>
      ) : (
        <>
          {data.items.length > 1 && (
            <select
              aria-label="切换旅行"
              value={trip.id}
              disabled={loading}
              onChange={(event) => void load(event.target.value)}
            >
              {data.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {item.start_day}
                </option>
              ))}
            </select>
          )}
          <TripDetails trip={trip} open={open} photoURL={photoURL} writable={editable && !loading} />
        </>
      )}

      {modal && editable && (
        <Modal title={headings[modal.kind]} onClose={close}>
          <div className="stack">
            {modal.kind === 'create' && (
              <EditTrip
                busy={disabled}
                save={(body) => void change({ method: 'POST', path: '', version: 0, body }, '旅行已创建')}
              />
            )}
            {trip && (
              <>
                {modal.kind === 'edit' && (
                  <EditTrip
                    trip={trip}
                    busy={disabled}
                    save={(body) => void change({ method: 'PUT', path, version, body }, '旅行已更新')}
                  />
                )}
                {modal.kind === 'link' && (
                  <TripPicker
                    trip={trip}
                    busy={disabled}
                    link={(entry) =>
                      void change(
                        {
                          method: 'PUT',
                          path: path + '/entries/' + encodeURIComponent(entry.id),
                          version,
                          body: { entry_version: entry.version },
                        },
                        '已关联原支出，没有重复记账',
                      )
                    }
                  />
                )}
                {modal.kind === 'add_photo' && (
                  <AddTripPhoto
                    busy={disabled}
                    save={(jpeg_base64) =>
                      void change(
                        {
                          method: 'POST',
                          path: path + '/photos',
                          version,
                          body: { jpeg_base64 },
                        },
                        '照片已添加',
                      )
                    }
                  />
                )}
                {modal.kind === 'photo' && (
                  <>
                    <img src={photoURL(modal.id)} alt="旅行照片预览" className="trip-preview" />
                    <p>移除后无法恢复{book.shared ? '，双方都将看不到这张照片' : ''}。</p>
                    <button
                      className="soft danger"
                      disabled={disabled}
                      onClick={() =>
                        void change(
                          {
                            method: 'DELETE',
                            path: path + '/photos/' + encodeURIComponent(modal.id),
                            version,
                          },
                          '照片已移除',
                        )
                      }
                    >
                      移除这张照片
                    </button>
                  </>
                )}
                {modal.kind === 'unlink' && (
                  <>
                    <p>
                      要从「{trip.title}」移除 {modal.entry.day} 的
                      {modal.entry.merchant || modal.entry.category || '支出'}
                      吗？原单和相关退款都会保留在账本中。
                    </p>
                    <button
                      className="soft danger"
                      disabled={disabled}
                      onClick={() =>
                        void change(
                          {
                            method: 'DELETE',
                            path: path + '/entries/' + encodeURIComponent(modal.entry.id),
                            version,
                          },
                          '已解除关联，原流水不变',
                        )
                      }
                    >
                      确认解除关联
                    </button>
                  </>
                )}
                {modal.kind === 'delete' && (
                  <>
                    <p>
                      确定删除「{trip.title}」？{book.shared ? '双方的共同旅行' : '这趟旅行'}
                      、行程和照片将无法恢复。只解除关联，不删除任何流水。
                    </p>
                    <button
                      className="soft danger"
                      disabled={disabled}
                      onClick={() =>
                        void change({ method: 'DELETE', path, version }, '旅行已删除，原流水不变')
                      }
                    >
                      确认删除旅行
                    </button>
                  </>
                )}
              </>
            )}
            {problem && (
              <div
                className="error"
                role="alert"
                ref={(node) => {
                  node?.scrollIntoView({ block: 'nearest' })
                }}
              >
                {problem}
                {conflict && (
                  <button className="link" onClick={close}>
                    放弃本次修改，重新查看
                  </button>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

function TripDetails({
  trip,
  open,
  photoURL,
  writable,
}: {
  trip: Trip
  open: (modal: Dialog) => void
  photoURL: (pic: string) => string
  writable: boolean
}) {
  const { book, hidden } = useApp()
  const totals = useMemo(() => tripSummary(trip.lines, trip.budget_minor), [trip])
  const money = (value: bigint) => tripMoney(value, hidden)
  const { net, remaining, entries } = totals
  const over = !hidden && remaining < 0n
  const status = { pending_review: '待审核', voided: '已作废', disputed: '有争议', posted: '' }
  return (
    <>
      <section className="card stack trip-ticket">
        <div className="between">
          <div>
            <h2>{trip.title}</h2>
            <small>
              {trip.start_day} 至 {trip.end_day}
            </small>
          </div>
          {writable && (
            <button className="icon" aria-label="编辑旅行" onClick={() => open({ kind: 'edit' })}>
              <PencilSimple size={21} />
            </button>
          )}
        </div>
        <div>
          <small>旅行净支出</small>
          <strong className="money trip-net">{money(net)}</strong>
          {trip.budget_minor > 0 && !hidden ? (
            <>
              <Bar value={Number(net)} total={trip.budget_minor} />
              <div className="between trip-budget">
                <span>预算 {money(BigInt(trip.budget_minor))}</span>
                <b className={over ? 'danger' : ''}>
                  {over ? '超出' : '剩余'} {money(over ? -remaining : remaining)}
                </b>
              </div>
            </>
          ) : (
            <small>{hidden ? '预算已隐藏' : '未设置预算'}</small>
          )}
        </div>
        <div className="trip-costs">
          <span>
            原支出<b>{money(totals.gross)}</b>
          </span>
          <span>
            退款<b>{money(totals.refunded)}</b>
          </span>
          {!book.shared && (
            <span>
              报销回款<b>{money(totals.reimbursed)}</b>
            </span>
          )}
        </div>
        <small>
          {book.shared ? '共同账本 · 双方可见' : '个人账本 · 仅自己可见'} · 汇总整趟旅行，不受顶部月份限制
        </small>
      </section>

      {book.shared && (
        <section className="card stack">
          <h2>两人的分摊</h2>
          <div className="trip-splits">
            <span></span>
            <small>净实付</small>
            <small>净应担</small>
            <b>我</b>
            <span>{money(totals.mine.paid)}</span>
            <span>{money(totals.mine.share)}</span>
            <b>对方</b>
            <span>{money(totals.partner.paid)}</span>
            <span>{money(totals.partner.share)}</span>
          </div>
          <small>
            {totals.disputed && '有争议的分摊暂不计入。'}按原单分摊和退款收款人计算，不抵扣其他往来或结算。
          </small>
        </section>
      )}

      <section className="card stack">
        <div className="between">
          <h2>旅行支出</h2>
          {writable && (
            <button className="link" onClick={() => open({ kind: 'link' })}>
              <Plus />
              关联已有支出
            </button>
          )}
        </div>
        {!entries.length && <p className="minor">还没有关联支出。关联后，更正和跨月退款会自动反映在这里。</p>}
        {entries.map(({ entry, active, credits, net }) => (
          <div key={entry.id} className="trip-line">
            <div className="between">
              <b>{entry.merchant || entry.category || '支出'}</b>
              <strong className="money">{active ? money(net) : '不计入'}</strong>
            </div>
            <small>
              {entry.day} · 原支出 {money(BigInt(entry.amount_minor))}
              {!active ? ' · ' + status[entry.status] : entry.disputed ? ' · 分摊有争议' : ''}
            </small>
            {credits.map((item) => (
              <small key={item.id}>
                {item.day} · {item.kind === 'refund' ? '退款' : '报销回款'} {money(BigInt(item.amount_minor))}
                {item.disputed ? ' · 分摊有争议' : ''}
              </small>
            ))}
            {writable && (
              <button className="link" onClick={() => open({ kind: 'unlink', entry })}>
                解除关联
              </button>
            )}
          </div>
        ))}
      </section>

      <section className="card stack">
        <div className="between">
          <h2>行程安排</h2>
          {writable && (
            <button className="link" onClick={() => open({ kind: 'edit' })}>
              编辑行程
            </button>
          )}
        </div>
        {!trip.itinerary.length && <small>还没安排站点，可以先记下最想去的地方。</small>}
        {!!trip.itinerary.length && (
          <ol className="trip-route">
            {trip.itinerary.map((stop, i) => (
              <li key={i}>
                <MapPin aria-hidden="true" weight="duotone" size={21} />
                <div>
                  <small>{stop.day}</small>
                  <p>{stop.title}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      {!hidden && (
        <section className="card stack">
          <div className="between">
            <h2>旅行照片</h2>
            {writable && trip.photos.length < 12 && (
              <button className="link" onClick={() => open({ kind: 'add_photo' })}>
                <Camera size={20} />
                添加照片
              </button>
            )}
          </div>
          {trip.photos.length ? (
            <div className="trip-gallery">
              {trip.photos.map((pic, i) => (
                <button key={pic} disabled={!writable} onClick={() => open({ kind: 'photo', id: pic })}>
                  <img src={photoURL(pic)} loading="lazy" alt={'旅行照片 ' + (i + 1)} />
                </button>
              ))}
            </div>
          ) : (
            <small>只保存你主动添加的缩略图，不会自动带入流水附件。</small>
          )}
        </section>
      )}
      {writable && (
        <button className="link danger" onClick={() => open({ kind: 'delete' })}>
          <Trash size={18} />
          删除旅行
        </button>
      )}
    </>
  )
}
