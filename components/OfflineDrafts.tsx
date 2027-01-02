'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CloudCheck, WifiSlash } from '@phosphor-icons/react'
import {
  activateOwner,
  confirmOfflineEntry,
  confirmRemoval,
  enableOwner,
  localState,
  offlineError,
  offlineSupported,
  partition,
  readOfflineDraft,
  removeDraft,
  subscribe,
  type OfflineDraft,
} from '@/lib/offline'
import { categoryNames } from './CategoryIcon'
import { useApp } from './context'
import { Field, Info, Modal } from './UI'

export function OfflineDrafts({ personalBookId }: { personalBookId: string }) {
  const { index, book, panel, user, page, hidden, notify } = useApp()
  const personal = !book.shared && index.bookId === personalBookId
  const [owner, setOwner] = useState('')
  const [state, setState] = useState({ enabled: false, count: 0 })
  const [supported, setSupported] = useState(true)
  const [ready, setReady] = useState(false)
  const [online, setOnline] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<OfflineDraft | null>(null)
  const close = useCallback(() => setDraft(null), [])

  useEffect(() => {
    let alive = true
    let unsubscribe: (() => void) | undefined
    function network() {
      setOnline(navigator.onLine)
    }
    network()
    window.addEventListener('online', network)
    window.addEventListener('offline', network)
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.ready
        .then(() => {
          if (alive) setReady(true)
        })
        .catch(() => {})
    }
    async function bind() {
      if (!offlineSupported()) {
        setSupported(false)
        return
      }
      const id = await partition(user.id, personalBookId)
      if (!alive) return
      await activateOwner(id)
      if (!alive) return
      const refresh = async () => {
        try {
          const current = await localState(id)
          if (!alive) return
          setState(current)
          if (!current.count) close()
        } catch (err) {
          if (alive) setError(offlineError(err))
        }
      }
      setOwner(id)
      unsubscribe = subscribe(refresh)
      await refresh()
    }
    void bind().catch(() => {
      if (alive) setSupported(false)
    })
    return () => {
      alive = false
      unsubscribe?.()
      window.removeEventListener('online', network)
      window.removeEventListener('offline', network)
    }
  }, [user.id, personalBookId, close])

  useEffect(() => {
    if (!personal || hidden || panel) close()
  }, [personal, hidden, panel, close])
  async function change() {
    setBusy(true)
    setError('')
    try {
      if (state.enabled) {
        if (await confirmRemoval(owner, '关闭离线')) notify('已关闭本设备的离线草稿')
      } else {
        await enableOwner(owner)
        notify('本设备已开启离线草稿')
      }
    } catch (err) {
      setError(offlineError(err))
    } finally {
      setBusy(false)
    }
  }
  async function view() {
    setBusy(true)
    setError('')
    try {
      const first = await readOfflineDraft(owner, personalBookId)
      if (first) setDraft(first)
      else setState(await localState(owner))
    } catch (err) {
      setError(offlineError(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {page === 'settings' && (
        <section className="card stack mb-4">
          <h2>桌面与离线记账</h2>
          <small>在浏览器菜单选择「安装应用」或「添加到主屏幕」。iPhone 可在 Safari 的分享菜单中添加。</small>
          <label className="between gap-3">
            本设备允许离线
            <input
              className="preferenceSwitch"
              type="checkbox"
              checked={state.enabled}
              disabled={busy || !owner || !supported}
              onChange={change}
            />
          </label>
          {!supported ? (
            <small>本机无法安全保存草稿，请使用 HTTPS 并允许浏览器存储。</small>
          ) : (
            <small>
              仅在自己的设备启用。仅个人普通收支可加密暂存，联网后逐笔确认。退出账号、关闭此项或清理网站数据会清除本机草稿。
            </small>
          )}
          {state.enabled && (
            <small className="text-green">
              {ready ? '离线启动已就绪。' : '离线启动尚未就绪，请联网刷新后检查。'}
            </small>
          )}
        </section>
      )}
      {personal && !panel && (state.count > 0 || !online) && (
        <div className="notice mb-4">
          <div className="flex items-center gap-2">
            {online ? <CloudCheck size={22} /> : <WifiSlash size={22} />}
            <b>
              {online ? '联网可核对' : '当前离线'}
              {state.count > 0 ? ' · ' + state.count + ' 笔草稿待确认' : ''}
            </b>
          </div>
          {!online && (
            <small className="block mt-1">
              {state.enabled
                ? '记一笔可保存个人收支草稿，尚未入账。'
                : '尚未开启离线草稿，请保留本页并联网后重试。'}
            </small>
          )}
          {state.count > 0 &&
            online &&
            (hidden ? (
              <small>请先显示金额，再核对离线草稿。</small>
            ) : (
              <button className="link" onClick={view} disabled={busy}>
                核对离线草稿
              </button>
            ))}
        </div>
      )}
      {error && (page === 'settings' || personal) && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {draft && personal && !hidden && !panel && (
        <Review key={draft.key} owner={owner} draft={draft} online={online} close={close} />
      )}
    </>
  )
}

function Review({
  owner,
  draft,
  online,
  close,
}: {
  owner: string
  draft: OfflineDraft
  online: boolean
  close: () => void
}) {
  const { money, index, book, act, setMonth, notify } = useApp()
  const row = draft.content
  const [account, setAccount] = useState(book.accounts.some((a) => a.name === row.account) ? row.account : '')
  const [category, setCategory] = useState(row.category)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function handle(drop: boolean) {
    if (lock.current) return
    if (drop && !window.confirm('确定丢弃这笔本机草稿？如曾提交但未收到回执，请先核对流水。')) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (drop) {
        await removeDraft(owner, draft.key)
        notify('已丢弃本机草稿')
      } else {
        const result = await confirmOfflineEntry(index, owner, draft, account, category)
        await act(async () => result)
        setMonth(row.time.slice(0, 7))
      }
      close()
    } catch (err) {
      setError(offlineError(err) + '。草稿仍在本机，重试会先核对原请求。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Modal
      title="核对离线草稿"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <div className="notice">
          <small>
            {book.name} · {row.time.replace('T', ' ')}
          </small>
          <Info label={row.kind}>{money(row.amount)}</Info>
          {row.title && <Info label="用途">{row.title}</Info>}
          {row.note && <Info label="备注">{row.note}</Info>}
          {row.tags && <Info label="标签">{row.tags}</Info>}
          {row.channel && <Info label="渠道">{row.channel}</Info>}
        </div>
        <Field title="入账账户">
          <select value={account} onChange={(e) => setAccount(e.target.value)} disabled={busy}>
            <option value="">请选择账户</option>
            {book.accounts.map((a) => (
              <option key={a.name}>{a.name}</option>
            ))}
          </select>
        </Field>
        <Field title="入账分类">
          <input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            maxLength={40}
            list="offline-categories"
            placeholder="选择或填写分类"
            disabled={busy}
            autoComplete="off"
          />
          <datalist id="offline-categories">
            {categoryNames(index.categories, row.kind === '收入').map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>
        <small>请先核对已有流水，避免与其他设备上手动录入的收支重复。</small>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button
          className="primary"
          disabled={busy || !online || !account || !category.trim()}
          onClick={() => handle(false)}
        >
          {busy ? '正在核对…' : online ? '确认这笔入账' : '请联网后确认'}
        </button>
        <button className="danger" disabled={busy} onClick={() => handle(true)}>
          丢弃这笔草稿
        </button>
      </div>
    </Modal>
  )
}
