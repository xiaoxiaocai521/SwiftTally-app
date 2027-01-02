import { useEffect, useRef, useState } from 'react'
import { ImageSquare, Scan, WarningCircle } from '@phosphor-icons/react'
import { entries } from '@/lib/api'
import { cents, raw, shiftDay } from '@/lib/ledger'
import { parseReceipt } from '@/lib/capture'
import { recognizeReceipt } from '@/lib/recognize'
import { fromApiTime } from '@/lib/remote'
import { categoryNames } from './CategoryIcon'
import { useApp } from './context'
import { DateField } from './Calendar'
import { Modal, Field } from './UI'

export default function Receipt() {
  const { book, index, hidden, now, open } = useApp()
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState('')
  const [text, setText] = useState('')
  const [working, setWorking] = useState('')
  const [error, setError] = useState('')
  const [review, setReview] = useState(false)
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [account, setAccount] = useState('')
  const [time, setTime] = useState('')
  const [timeMissing, setTimeMissing] = useState(false)
  const [checking, setChecking] = useState(false)
  const [warning, setWarning] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const [category, setCategory] = useState('')
  const cats = categoryNames(index.categories)
  const key = index.bookId
  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  useEffect(() => () => request.current?.abort(), [])
  function fill(source: string) {
    const parsed = parseReceipt(source)
    if (parsed.blocked) {
      setError('这可能是退款、转账、收款或未完成的交易，请核对状态，从原单或完整记账入口处理。')
      setReview(false)
      return
    }
    setTitle(parsed.title)
    setTime(parsed.time || now)
    setTimeMissing(!parsed.time)
    setAmount(parsed.amount ? raw(parsed.amount) : '')
    setCategory('')
    setAccount('')
    setReview(true)
    setConfirmed(false)
    setError('')
  }
  async function select(value: File) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setReview(false)
    setText('')
    setError('')
    setPreview('')
    setFile(undefined)
    if (!/^image\/(png|jpeg|webp)$/.test(value.type) || value.size > 10 * 1024 * 1024) {
      setError('请选择不超过 10 MB 的 PNG、JPEG 或 WebP 截图')
      setWorking('')
      return
    }
    setFile(value)
    setWorking('正在加载本地识别工具…')
    const timeout = setTimeout(() => {
      controller.abort()
      setWorking('')
      setError('等待识别超时，请裁剪截图后重试，或粘贴付款详情。')
    }, 45000)
    controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    try {
      const result = await recognizeReceipt(value, controller.signal, setWorking)
      if (controller.signal.aborted) return
      if (!result.trim()) throw Error('未识别到文字')
      setText(result)
      fill(result)
    } catch {
      if (!controller.signal.aborted) setError('未能识别，请裁剪到单笔付款详情后重试，或粘贴文字。')
    } finally {
      clearTimeout(timeout)
      if (!controller.signal.aborted) setWorking('')
    }
  }
  let minor = 0
  try {
    minor = cents(amount)
  } catch {}
  useEffect(() => {
    setWarning('')
    setConfirmed(false)
    if (!review || !minor || !time || !account) {
      setChecking(false)
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    setChecking(true)
    const timer = setTimeout(async () => {
      try {
        const day = time.slice(0, 10)
        const page = await entries.list(
          key,
          {
            kind: 'expense',
            status: 'posted',
            from: day,
            to: shiftDay(day, 1),
            min_minor: minor,
            max_minor: minor,
            account_id: index.accountId[account],
            limit: 3,
          },
          signal,
        )
        if (signal.aborted || !page.items.length) return
        const times = page.items.map((e) => fromApiTime(String(e.data.occurred_at)).slice(11, 16))
        setWarning('疑似重复：这个账户当天 ' + times.join('、') + ' 已有同额支出。')
      } catch {
        if (!signal.aborted) setWarning('暂时无法查重，请先自行核对账本。')
      } finally {
        if (!signal.aborted) setChecking(false)
      }
    }, 240)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, account, minor, time, review, index.accountId])
  if (book.shared || hidden || book.archived)
    return <Modal title="截图起草">请在可编辑的个人账本显示金额后使用。</Modal>
  return (
    <Modal title="截图起草">
      <div className="stack">
        <p>选择单笔微信或支付宝付款详情。图片和识别原文只在本机处理，不上传、不保存。</p>
        <label className="soft relative cursor-pointer focus-within:ring-2">
          <ImageSquare size={22} weight="duotone" />
          {file ? '换一张截图' : '选择付款截图'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="absolute inset-0 opacity-0 w-full cursor-pointer"
            aria-label="选择付款截图"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void select(f)
            }}
          />
        </label>
        {preview && (
          <details>
            <summary>对照截图</summary>
            <img className="w-full rounded-xl mt-2" src={preview} alt="本机付款截图" />
          </details>
        )}
        {working && (
          <div role="status" className="between">
            <span>{working}</span>
            <button
              className="link"
              onClick={() => {
                request.current?.abort()
                setWorking('')
              }}
            >
              取消识别
            </button>
          </div>
        )}
        {!working && (
          <details>
            <summary>{text ? '校对识别原文' : '粘贴付款详情起草'}</summary>
            <div className="stack mt-3">
              <textarea
                aria-label="付款详情文字"
                value={text}
                rows={5}
                maxLength={4000}
                onChange={(e) => {
                  setText(e.target.value)
                  setReview(false)
                  setError('')
                }}
                placeholder="粘贴商户、实付金额和付款时间，不必填写单号"
              />
              <button className="soft" disabled={!text.trim()} onClick={() => fill(text)}>
                <Scan size={18} />
                提取支出信息
              </button>
            </div>
          </details>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {review && !working && (
          <>
            <Field title="商户或用途">
              <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field title="实付金额（元）">
              <input
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="请核对实付金额"
              />
            </Field>
            {!!amount && !minor && <small className="error">请输入正数，最多保留两位小数。</small>}
            <DateField
              withTime
              compact
              max={now}
              label="付款时间"
              value={time}
              onChange={(v) => {
                setTime(v)
                setTimeMissing(false)
              }}
            />
            {timeMissing && <small>没有识别到完整时间，暂用当前时间，请核对。</small>}
            {time > now && <small className="error">付款时间不能晚于现在，请校正。</small>}
            <div className="grid grid-cols-2 gap-2">
              <Field title="付款账户">
                <select value={account} onChange={(e) => setAccount(e.target.value)}>
                  <option value="">选择账户</option>
                  {book.accounts.map((a) => (
                    <option key={a.name}>{a.name}</option>
                  ))}
                </select>
              </Field>
              <Field title="支出分类">
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">选择分类</option>
                  {cats.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
            </div>
            {warning && (
              <div className="notice" role="alert">
                <WarningCircle size={19} />
                {warning}
                <label className="flex items-center gap-2 mt-2">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  已核对，仍要起草
                </label>
              </div>
            )}
            <button
              className="primary"
              disabled={
                checking ||
                !account ||
                !minor ||
                !time ||
                time > now ||
                !category ||
                !title.trim() ||
                (!!warning && !confirmed)
              }
              onClick={() =>
                open({
                  kind: 'new',
                  draft: { kind: '支出', title: title.trim(), amount: minor, time, account, category },
                })
              }
            >
              {checking ? '正在核对重复流水…' : '带入记账页核对'}
            </button>
            <small>这里只起草，下一步点「保存支出」才会入账。</small>
          </>
        )}
      </div>
    </Modal>
  )
}
