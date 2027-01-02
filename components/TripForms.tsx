'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Plus, Trash } from '@phosphor-icons/react'
import { isApiError } from '@/lib/api'
import { cents, raw } from '@/lib/ledger'
import {
  previewTripPhoto,
  tripAPI,
  tripMoney,
  type Trip,
  type TripExpense,
  type TripPlan,
  type TripStop,
} from '@/lib/trips'
import { useApp } from './context'
import { Field } from './UI'

export function EditTrip({
  trip,
  busy,
  save,
}: {
  trip?: Trip
  busy: boolean
  save: (plan: TripPlan) => void
}) {
  const { today, book } = useApp()
  const [start, setStart] = useState(trip?.start_day ?? today)
  const [end, setEnd] = useState(trip?.end_day ?? today)
  const [stops, setStops] = useState<TripStop[]>(trip?.itinerary ?? [])
  const [error, setError] = useState('')
  function change(i: number, patch: Partial<TripStop>) {
    setStops((prev) => prev.map((s, n) => (n === i ? { ...s, ...patch } : s)))
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = String(data.get('title') ?? '').trim()
    const amount = String(data.get('budget') ?? '').trim()
    setError('')
    if (!title || stops.some((s) => !s.title.trim())) {
      setError('请填写旅行名称和每站行程，或移除空白站点')
      return
    }
    try {
      save({
        title,
        start_day: start,
        end_day: end,
        budget_minor: amount ? cents(amount, true) : 0,
        itinerary: stops,
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <form onSubmit={submit} className="stack trip-form">
      <small>
        {book.shared
          ? '双方都能查看和修改，请只填写共同的旅行安排。'
          : '仅自己可见。旅行预算不会改变月预算。'}
      </small>
      <Field title="旅行名称">
        <input
          name="title"
          placeholder="例如：周末去泉州"
          defaultValue={trip?.title}
          maxLength={48}
          required
        />
      </Field>
      <div className="trip-dates">
        <Field title="出发日期">
          <input
            type="date"
            required
            min="1000-01-01"
            max="9999-12-31"
            value={start}
            onChange={(e) => {
              const next = e.target.value
              setStart(next)
              if (next && next > end) setEnd(next)
            }}
          />
        </Field>
        <Field title="返程日期">
          <input
            type="date"
            required
            min={start}
            max="9999-12-31"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </Field>
      </div>
      <Field title="旅行预算（元）">
        <input
          name="budget"
          inputMode="decimal"
          placeholder="选填，不填则不设上限"
          defaultValue={trip?.budget_minor ? raw(trip.budget_minor) : ''}
        />
      </Field>
      <div className="between">
        <h3>行程安排</h3>
        <button
          type="button"
          className="link"
          disabled={stops.length >= 64}
          onClick={() => setStops([...stops, { day: stops.at(-1)?.day || start, title: '' }])}
        >
          <Plus />
          添加一站
        </button>
      </div>
      {stops.map((stop, i) => (
        <fieldset key={i} className="trip-stop">
          <legend>第 {i + 1} 站</legend>
          <div className="between">
            <input
              aria-label={'第 ' + (i + 1) + ' 站日期'}
              type="date"
              min={start}
              max={end}
              required
              value={stop.day}
              onChange={(e) => change(i, { day: e.target.value })}
            />
            <button
              type="button"
              className="icon danger"
              aria-label={'移除第 ' + (i + 1) + ' 站'}
              onClick={() => setStops(stops.filter((_, n) => n !== i))}
            >
              <Trash size={20} />
            </button>
          </div>
          <input
            aria-label={'第 ' + (i + 1) + ' 站行程'}
            placeholder="目的地或安排"
            value={stop.title}
            maxLength={100}
            required
            onChange={(e) => change(i, { title: e.target.value })}
          />
        </fieldset>
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="primary" disabled={busy}>
        {busy ? '正在保存…' : '保存旅行'}
      </button>
    </form>
  )
}

export function TripPicker({
  trip,
  busy,
  link,
}: {
  trip: Trip
  busy: boolean
  link: (entry: TripExpense) => void
}) {
  const {
    index: { bookId },
    book,
  } = useApp()
  const api = useMemo(() => tripAPI(bookId), [bookId])
  const [from, setFrom] = useState(trip.start_day)
  const [to, setTo] = useState(trip.end_day)
  const [cursor, setCursor] = useState('')
  const [next, setNext] = useState<string>()
  const [items, setItems] = useState<TripExpense[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const valid = !!from && !!to && from <= to
  function reset() {
    setItems([])
    setCursor('')
    setNext(undefined)
    setError('')
    setLoading(true)
  }
  useEffect(() => {
    if (!valid) return
    const ctl = new AbortController()
    setLoading(true)
    setError('')
    api
      .expenses(from, to, ctl.signal, cursor)
      .then((page) => {
        if (ctl.signal.aborted) return
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items))
        setNext(page.next_cursor)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(isApiError(e) ? e.message : '支出读取失败')
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoading(false)
      })
    return () => ctl.abort()
  }, [api, from, to, valid, cursor, attempt])
  return (
    <div className="stack trip-form">
      <small>
        只列出{book.shared ? '共同账本' : '个人账本'}
        中尚未关联旅行的有效支出。提前买了车票？可以调整查询日期。
      </small>
      <div className="trip-dates">
        <Field title="开始日期">
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              reset()
            }}
          />
        </Field>
        <Field title="结束日期">
          <input
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value)
              reset()
            }}
          />
        </Field>
      </div>
      {!valid ? (
        <p role="alert" className="error">
          请检查查询日期
        </p>
      ) : (
        <>
          {items.map((entry) => (
            <div className="between trip-choice" key={entry.id}>
              <div>
                <b>{entry.merchant || entry.category || '支出'}</b>
                <small>
                  {entry.day} · {tripMoney(BigInt(entry.amount_minor), false)}
                </small>
              </div>
              <button type="button" className="soft" disabled={busy} onClick={() => link(entry)}>
                关联
              </button>
            </div>
          ))}
          {loading ? (
            <p role="status">正在查询支出…</p>
          ) : error ? (
            <div role="alert" className="error">
              {error}
              <button type="button" className="link" onClick={() => retry((n) => n + 1)}>
                重试
              </button>
            </div>
          ) : !items.length ? (
            <p role="status">这段时间没有可关联的支出</p>
          ) : next ? (
            <button type="button" className="soft" disabled={busy} onClick={() => setCursor(next)}>
              加载更多支出
            </button>
          ) : null}
        </>
      )}
    </div>
  )
}

export function AddTripPhoto({ busy, save }: { busy: boolean; save: (jpeg: string) => void }) {
  const { book } = useApp()
  const [photo, setPhoto] = useState('')
  const [error, setError] = useState('')
  const [preparing, setPreparing] = useState(false)
  const sequence = useRef(0)
  async function choose(file?: File) {
    const current = ++sequence.current
    setPhoto('')
    setError('')
    setPreparing(!!file)
    if (!file) return
    try {
      const jpeg = await previewTripPhoto(file)
      if (sequence.current === current) setPhoto(jpeg)
    } catch (e) {
      if (sequence.current === current) setError((e as Error).message)
    } finally {
      if (sequence.current === current) setPreparing(false)
    }
  }
  return (
    <div className="stack trip-form">
      <p>
        {book.shared
          ? '确认添加后，双方都能看到和移除照片。请先核对画面中是否有私人信息。'
          : '照片仅自己可见。'}
      </p>
      <small>只保存去除定位等元数据的缩略图，不上传原图，也不读取记账附件。每趟最多 12 张。</small>
      <Field title="选择照片">
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(event) => {
            void choose(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </Field>
      {preparing && <p role="status">正在本机生成预览…</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {photo && (
        <img className="trip-preview" alt="待添加的旅行照片" src={'data:image/jpeg;base64,' + photo} />
      )}
      <button className="primary" disabled={busy || !photo || preparing} onClick={() => save(photo)}>
        {busy ? '正在添加…' : '确认添加'}
      </button>
    </div>
  )
}
