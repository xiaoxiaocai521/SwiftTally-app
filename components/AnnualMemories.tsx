import { useEffect, useRef, useState } from 'react'
import { ArrowClockwise, DownloadSimple, Heart, MapPin, Camera, CalendarCheck } from '@phosphor-icons/react'
import { isApiError } from '@/lib/api'
import { loadAnnualMemory, type AnnualMemory } from '@/lib/annual-memories'
import { useApp } from './context'

export function AnnualMemories() {
  const { book, index, today } = useApp()
  if (!book.shared) {
    return (
      <section className="card stack">
        <h1>情侣年度回忆册</h1>
        <p>请先切换到共同账本。</p>
      </section>
    )
  }
  return <MemoryBook key={index.bookId} today={today} bookId={index.bookId} />
}

function MemoryBook({ today, bookId }: { today: string; bookId: string }) {
  const { money, hidden, notify, index } = useApp()
  const currentYear = today.slice(0, 4)
  const [year, setYear] = useState(currentYear)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{ year: string; value?: AnnualMemory; error?: string }>()
  const [includeMoney, setIncludeMoney] = useState(false)
  const [includePhoto, setIncludePhoto] = useState(false)
  const [photo, setPhoto] = useState<File>()
  const [exporting, setExporting] = useState(false)
  const exportGeneration = useRef(0)
  const latestHidden = useRef(hidden)
  latestHidden.current = hidden

  useEffect(() => {
    const controller = new AbortController()
    loadAnnualMemory(bookId, year, today, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setResult({ year, value })
      },
      (error) => {
        if (!controller.signal.aborted)
          setResult({ year, error: isApiError(error) ? error.message : '读取年度回忆失败，请重试' })
      },
    )
    return () => controller.abort()
  }, [bookId, year, today, attempt, index.bookSeq])

  useEffect(() => {
    return () => {
      exportGeneration.current += 1
    }
  }, [])

  useEffect(() => {
    if (hidden) {
      setIncludeMoney(false)
      exportGeneration.current += 1
      setExporting(false)
    }
  }, [hidden])

  const updateYear = (next: string) => {
    setYear(next)
    setResult(undefined)
    setIncludeMoney(false)
    setIncludePhoto(false)
    setPhoto(undefined)
    exportGeneration.current += 1
    setExporting(false)
  }
  const data = result?.year === year ? result.value : undefined
  const error = result?.year === year ? result.error : undefined

  async function download() {
    if (!data || exporting) return
    const generation = ++exportGeneration.current
    setExporting(true)
    const exportingAmount = !hidden && includeMoney
    try {
      const blob = await createCard(
        data,
        exportingAmount ? money(data.netExpense) : undefined,
        includePhoto ? photo : undefined,
      )
      if (exportGeneration.current !== generation || (exportingAmount && latestHidden.current)) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = '爪爪记账-情侣年度回忆-' + year + '.png'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      notify('分享卡片已生成，请自行选择分享对象')
    } catch {
      if (exportGeneration.current === generation) notify('生成卡片失败，请稍后重试或换一张照片')
    } finally {
      if (exportGeneration.current === generation) setExporting(false)
    }
  }

  return (
    <div className="planPage stack">
      <div className="between planHeading flex-wrap gap-3">
        <h1>情侣年度回忆册</h1>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2">
            <span>年份</span>
            <input
              aria-label="回忆册年份"
              type="number"
              min="1000"
              max={currentYear}
              step={1}
              defaultValue={year}
              key={year}
              className="w-24"
              onBlur={(event) => {
                const next = event.target.value
                if (/^[1-9][0-9]{3}$/.test(next) && next <= currentYear) updateYear(next)
                else event.target.value = year
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
          </label>
          <button
            type="button"
            className="icon"
            aria-label="刷新回忆册"
            title="刷新回忆册"
            onClick={() => {
              setResult(undefined)
              retry((v) => v + 1)
            }}
          >
            <ArrowClockwise size={20} />
          </button>
        </div>
      </div>
      {error && (
        <section className="card stack" role="alert">
          <p>{error}</p>
          <button
            className="soft"
            onClick={() => {
              setResult(undefined)
              retry((v) => v + 1)
            }}
          >
            重新读取
          </button>
        </section>
      )}
      {!error && !data && (
        <div className="planSkeleton" role="status">
          正在收集共同账本与约会回忆…
        </div>
      )}
      {data && (
        <>
          <section
            className="card stack overflow-hidden"
            style={{ background: 'linear-gradient(125deg, rgba(255,210,220,.28), rgba(249,231,184,.28))' }}
          >
            <div className="flex items-center gap-2">
              <Heart weight="fill" size={25} color="#d46a86" />
              <small>一起走过的 {year} 年</small>
            </div>
            <h2>每一件小事，都是我们的故事</h2>
            <p>统计至 {data.through} · 按共同账本中的实际流水日期统计支出，按约会计划日期统计已完成约会。</p>
            <div className="grid grid-cols-2 gap-3">
              <Metric label="已完成约会" value={data.finished.length + ' 次'} />
              <Metric label="实现的心愿" value={data.wishes.length + ' 个'} />
              <Metric label="已完成约会的地点" value={data.places.length + ' 处'} />
              <Metric label="共同净支出" value={money(data.netExpense)} />
            </div>
            <small>
              地点数为已完成约会中填写的不同地点，不是位置追踪记录；未填写地点不计入。共同净支出含退款冲减。
            </small>
          </section>
          <section className="card stack">
            <h2>
              我们的足迹 <MapPin className="inline" />
            </h2>
            {data.places.length ? (
              <div className="flex flex-wrap gap-2">
                {data.places.map((place) => (
                  <span key={place} className="soft break-all">
                    {place}
                  </span>
                ))}
              </div>
            ) : (
              <p>还没有填写地点的已完成约会。</p>
            )}
            <small>另有 {data.upcoming} 个本年计划尚未标记完成，不计入足迹和心愿成就。</small>
          </section>
          <section className="card stack">
            <h2>
              心愿成就 <Heart className="inline" />
            </h2>
            {data.wishes.length ? (
              <ul className="stack">
                {data.wishes.map((row) => (
                  <li key={row.id} className="between gap-2">
                    <span className="break-all">{row.data.title}</span>
                    <small>{row.data.day}</small>
                  </li>
                ))}
              </ul>
            ) : (
              <p>本年还没有标记完成的心愿。</p>
            )}
          </section>
          <section className="card stack">
            <h2>
              纪念时刻 <CalendarCheck className="inline" />
            </h2>
            {data.finished.length ? (
              <>
                <p>
                  已完成 {data.finished.length} 个计划，其中 {data.memoryCount} 个写下了回忆。
                </p>
                {data.finished.map((row) => (
                  <article key={row.id} className="stack border-b border-current/10 py-3">
                    <small>
                      {row.data.day}
                      {row.data.place && ' · ' + row.data.place}
                    </small>
                    <strong className="break-all">{row.data.title}</strong>
                    {row.data.memory && <p className="whitespace-pre-wrap break-all">{row.data.memory}</p>}
                  </article>
                ))}
              </>
            ) : (
              <p>还没有完成的约会。从情侣日历完成计划并记录回忆，就会出现在这里。</p>
            )}
          </section>
          <section className="card stack">
            <h2>做一张属于我们的分享卡片</h2>
            <p>
              默认仅导出年度及统计数字，不含姓名、账户、具体地点、心愿名称或回忆正文。图片只在浏览器内生成，不会自动发布。
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!hidden && includeMoney}
                disabled={hidden || exporting}
                onChange={(e) => setIncludeMoney(e.target.checked)}
              />
              在卡片中显示共同净支出
            </label>
            {hidden && <small>当前已隐藏金额，分享卡片也不会包含金额。</small>}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={includePhoto}
                disabled={exporting}
                onChange={(e) => {
                  setIncludePhoto(e.target.checked)
                  if (!e.target.checked) setPhoto(undefined)
                }}
              />
              <Camera size={18} />
              添加一张本地纪念照片（可选）
            </label>
            {includePhoto && (
              <label className="stack">
                <span>当前回忆没有照片字段，选择一张图片仅用于本次卡片，不上传到服务器。</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={exporting}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (
                      file &&
                      (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
                        file.size > 12 * 1024 * 1024)
                    ) {
                      notify('请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片')
                      e.target.value = ''
                      setPhoto(undefined)
                    } else setPhoto(file)
                  }}
                />
              </label>
            )}
            <button
              className="primary"
              disabled={exporting || (includePhoto && !photo)}
              onClick={() => void download()}
            >
              <DownloadSimple size={20} />
              {exporting ? '正在生成…' : '下载分享卡片 PNG'}
            </button>
          </section>
        </>
      )}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="stack rounded-xl p-3 bg-white/50 text-slate-800">
      <small>{label}</small>
      <b className="text-xl break-all">{value}</b>
    </div>
  )
}

async function createCard(d: AnnualMemory, amount?: string, photo?: File): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = photo ? 1540 : 1000
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Canvas 不可用')
  const gradient = ctx.createLinearGradient(0, 0, 1080, canvas.height)
  gradient.addColorStop(0, '#fce7ef')
  gradient.addColorStop(1, '#fff0d4')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#ad426a'
  ctx.font = 'bold 74px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(d.year + ' · 我们的故事', 540, 150, 960)
  ctx.fillStyle = '#744b58'
  ctx.font = '36px sans-serif'
  ctx.fillText('一起走过的每件小事，都是回忆', 540, 218)
  const values = [
    [d.finished.length + ' 次', '已完成约会'],
    [d.wishes.length + ' 个', '实现的心愿'],
    [d.places.length + ' 处', '已完成约会填写地点'],
    [d.memoryCount + ' 则', '记录的回忆'],
  ]
  values.forEach(([value, label], i) => {
    const x = i % 2 ? 805 : 275
    const y = i < 2 ? 338 : 588
    ctx.fillStyle = '#fffbf8'
    ctx.beginPath()
    ctx.roundRect(x - 225, y - 70, 450, 208, 24)
    ctx.fill()
    ctx.fillStyle = '#9c365c'
    ctx.font = 'bold 60px sans-serif'
    ctx.fillText(value, x, y + 14, 410)
    ctx.fillStyle = '#664955'
    ctx.font = '32px sans-serif'
    ctx.fillText(label, x, y + 91, 410)
  })
  if (amount !== undefined) {
    ctx.fillStyle = '#664955'
    ctx.font = 'bold 38px sans-serif'
    ctx.fillText('共同净支出 ' + amount, 540, 810, 920)
  }
  if (photo) {
    const url = URL.createObjectURL(photo)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      // Center-crop locally; canvas output contains no source-file metadata.
      const w = 900,
        h = 480,
        scale = Math.max(w / image.width, h / image.height)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(90, 865, w, h, 28)
      ctx.clip()
      ctx.drawImage(
        image,
        90 + (w - image.width * scale) / 2,
        865 + (h - image.height * scale) / 2,
        image.width * scale,
        image.height * scale,
      )
      ctx.restore()
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  ctx.fillStyle = '#744b58'
  ctx.font = '28px sans-serif'
  ctx.fillText('爪爪记账 · SwiftTally  |  截至 ' + d.through, 540, canvas.height - 48, 960)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('无法生成图片'))), 'image/png'),
  )
}
