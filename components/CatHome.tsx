'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, FishSimple, HandHeart, HouseLine, PencilSimple } from '@phosphor-icons/react'
import { isApiError, newIdempotencyKey } from '@/lib/api'
import {
  catChoices,
  catMoments,
  catStyle,
  getCatHome,
  saveCatHome,
  type CatRoom,
  type CatStyle,
} from '@/lib/cat-home'
import { useApp } from './context'
import { Modal } from './UI'
import '@/app/cat.css'

const mats = {
  mint: ['#9bcab4', '#d1ead3'],
  peach: ['#e5a48d', '#ffd4bb'],
  sky: ['#91b5cf', '#d1e5f7'],
}

function Furniture({ kind }: { kind: CatStyle['furniture'] }) {
  return (
    <g transform="translate(298 110)">
      <path d="M-24 19v25h6l4-25m38 0v25h-6l-4-25" fill="#a87252" />
      <rect x="-32" y="10" width="64" height="10" rx="4" fill="#d59862" />
      {kind === 'plant' ? (
        <>
          <path d="M0-10v-29m1 20-13-11m12 19 14-14" fill="none" />
          <path d="M-3-34Q-16-46 1-58Q13-42-3-34M-8-26Q-29-21-28-41Q-11-44-8-26Z" fill="#97be8c" />
          <path d="M9-20Q11-39 28-34Q27-15 9-20Z" fill="#76a481" />
          <path d="M-17-10h34L13 8q-11 5-26 0Z" fill="#dd8764" />
          <rect x="-19" y="-15" width="38" height="7" rx="3" fill="#ffbe88" />
        </>
      ) : kind === 'lamp' ? (
        <>
          <circle cy="-28" r="41" stroke="none" fill="#fff7b9" fillOpacity=".26" />
          <path d="M-6-26h12l4 30h-20Z" fill="#fff6d9" />
          <rect x="-15" y="2" width="30" height="7" rx="3.5" fill="#dcb081" />
          <path d="M-25-23C-27-59 27-59 25-23Q23-16-25-23Z" fill="#e48162" />
          <g fill="#fff7d7" stroke="none">
            <circle cx="-10" cy="-32" r="4" />
            <circle cx="6" cy="-39" r="3" />
            <circle cx="16" cy="-28" r="3" />
          </g>
        </>
      ) : (
        <>
          <rect x="-24" y="-2" width="48" height="12" rx="3" fill="#f6cf77" />
          <rect x="-19" y="-14" width="44" height="12" rx="3" fill="#96bba9" />
          <rect x="-25" y="-26" width="43" height="12" rx="3" fill="#e6957b" />
          <path stroke="#fff7df" d="M-16-20H6m-14 12H12M-14 4H10" />
        </>
      )}
    </g>
  )
}

function WindowView({ night, unlocked }: { night: boolean; unlocked: boolean }) {
  if (!unlocked)
    return (
      <g transform="translate(65 61)">
        <path d="M-20-12 0-34 20-12" fill="none" />
        <rect x="-26" y="-17" width="52" height="48" rx="6" fill="#d6976a" />
        <rect x="-20" y="-11" width="40" height="36" rx="3" fill="#fff7e5" stroke="none" />
        <g fill="#d9875f" stroke="none" transform="rotate(-15)">
          <path d="M-9 13 Q-10 9-4 5 Q0 0 5 6 Q11 11 8 15 Q5 18 0 16 Q-8 19-9 13Z" />
          <ellipse cx="-10" cy="3" rx="3" ry="4" />
          <ellipse cx="-2" cy="-2" rx="3" ry="4" />
          <ellipse cx="7" cy="-1" rx="3" ry="4" />
          <ellipse cx="12" cy="5" rx="3" ry="4" />
        </g>
      </g>
    )
  return (
    <g transform="translate(23 20)">
      <path d="M0 90V40a40 40 0 0 1 80 0v50Z" fill="#c68560" />
      <path d="M7 83V40a33 33 0 0 1 66 0v43Z" fill={night ? '#345377' : '#b9e1ec'} />
      {night ? (
        <>
          <path d="M26 20a12 12 0 1 0 9 17Q20 38 26 20Z" fill="#ffe39d" stroke="none" />
          <path d="M53 26h6m-3-3v6M21 60h4m-2-2v4M61 55h4m-2-2v4" stroke="#fff9d2" />
        </>
      ) : (
        <>
          <circle cx="53" cy="29" r="9" fill="#ffdb7b" stroke="none" />
          <path d="M8 45q2-6 7-6q9-16 17 0q5-1 7 6Zm42 8q4-7 9-3q6-11 13 2Z" fill="#fff9ec" stroke="none" />
        </>
      )}
      <path d="M8 72q12-23 35 1q14-16 29-6v15H8Z" fill={night ? '#1b4548' : '#82b097'} stroke="none" />
      <path d="M40 9v74M8 47h64" stroke="#c68560" strokeWidth="5" />
      <rect x="-5" y="87" width="90" height="9" rx="4" fill="#e3ad76" />
    </g>
  )
}

function Kitten({
  time,
  collar,
  pet,
}: {
  time: CatRoom['time_of_day']
  collar: CatStyle['collar']
  pet: boolean
}) {
  const asleep = time === 'night'
  const stretching = time === 'morning'
  return (
    <g stroke="#553a30" strokeWidth="2.8" fill="#fffbeb">
      {asleep ? (
        <>
          <path d="M133 146C143 90 171 92 189 92C239 92 252 153 217 156H139Z" fill="#f8ba72" />
          <path d="M191 97q7 7 7 15m8-12q6 5 6 11" fill="none" stroke="#d78e52" strokeWidth="5" />
          <path d="M209 133c16-13 32-1 27 10q-4 18-31 17h-43q-11-5 1-13h26q15 0 20-14Z" />
          <path d="M125 158q-21 1-13-10q6-8 17 1m29 10q21 1 13-10q-6-8-17 1" />
          <path d="M98 76h11L98 87h11M85 59h8l-8 8h8" fill="none" stroke="#fff2bc" />
        </>
      ) : stretching ? (
        <>
          <path d="M220 100Q244 68 226 52C214 43 225 32 236 42Q264 72 232 112Z" fill="#f8ba72" />
          <path d="M137 141C153 83 192 60 219 80Q243 91 233 145Q246 158 215 156Q206 143 204 117L174 149Q136 169 109 163C99 162 99 150 112 148Z" />
          <path
            d="M156 110C179 77 208 68 223 86Q226 111 203 112Q186 96 156 110Z"
            fill="#f8ba72"
            stroke="none"
          />
          <path d="M217 83q-1 5-8 10m-2-13q-3 6-9 10" stroke="#d78e52" fill="none" strokeWidth="4" />
          <path d="M194 124q-24 35-44 42h-19q-8-11 14-13l19-18" />
        </>
      ) : (
        <>
          <path d="M197 137Q233 155 233 114C230 101 240 97 246 106C258 140 230 172 198 155Z" fill="#f8ba72" />
          <path d="M143 112C120 161 150 159 176 159C202 159 225 166 202 109Z" fill="#f8ba72" />
          <path d="M161 112q-13 32-8 40h42q5-19-9-40Z" stroke="none" />
          <path d="M149 132q-2 12 2 17q-10 1-9 9q9 7 25 3q8-8 4-24m12 0q-3 12 4 24q20 3 24-4q0-8-10-8q3-9 1-16" />
          <path d="M151 155v5m6-5v6m37-6v6m6-7v6" fill="none" strokeWidth="1.4" />
        </>
      )}
      <g className={pet ? 'cat-nuzzle' : ''}>
        <g
          transform={
            asleep
              ? 'translate(143 125) rotate(-5) scale(.81)'
              : stretching
                ? 'translate(139 117) rotate(-8) scale(.84)'
                : 'translate(175 87)'
          }
        >
          <path d="M-43-10Q-49-25-44-47Q-42-51-38-49L-15-34Q0-37 15-34L38-49Q43-52 44-46Q49-24 43-10C62 45-62 45-43-10Z" />
          <path
            d="M-42-11q-5-16 0-36l26 16q-8 18-26 20M42-11q5-16 0-36L16-31q9 18 26 20"
            fill="#f8ba72"
            stroke="none"
          />
          <path d="M-38-39l12 8-12 9Zm76 0-12 8 12 9Z" fill="#e48e78" stroke="none" />
          <path d="M-5-34v6m10-6v6" stroke="#dd9153" strokeWidth="4" />
          <g stroke="none" fill="#f7b99e">
            <ellipse cx="-28" cy="8" rx="7" ry="4" />
            <ellipse cx="28" cy="8" rx="7" ry="4" />
          </g>
          {asleep ? (
            <path d="M-26-1q5 7 11 0m30 0q5 7 11 0" fill="none" />
          ) : pet || stretching ? (
            <path d="M-26 2q6-8 11 0m30 0q6-8 11 0" fill="none" />
          ) : (
            <g fill="#50392e">
              <ellipse cx="-20" rx="1.8" ry="3.2" />
              <ellipse cx="20" rx="1.8" ry="3.2" />
            </g>
          )}
          <path d="M-3 5h6L0 8Z" fill="#553a30" />
          <path
            d="M0 8q-4 7-9 2m9-2q4 7 9 2M-39 4l-12-3m12 10-12 1M39 4l12-3m-12 10 12 1"
            fill="none"
            strokeWidth="2.2"
          />
          <g transform={time === 'day' ? 'translate(0 32)' : 'translate(38 -23) rotate(28)'}>
            {collar === 'bow' && (
              <>
                <path d="M0 0Q-22-21-18 5Q-18 15 0 3Q20 18 18-1Q18-16 0 0Z" fill="#ef917f" />
                <circle fill="#ffcaad" cy="1" r="5" />
              </>
            )}
            {collar === 'bell' && (
              <>
                <path d="M-14-5Q0 0 14-5" stroke="#608d7b" strokeWidth="5" fill="none" />
                <circle fill="#ffce67" cy="5" r="9" />
                <path d="M-8 4H8M0 8v5" strokeWidth="1.9" />
              </>
            )}
          </g>
        </g>
      </g>
      {pet && (
        <path
          className="cat-heart"
          d="M235 64C200 45 229 30 235 45C245 32 268 47 235 64Z"
          fill="#ed7e6f"
          stroke="#fff9ed"
        />
      )}
    </g>
  )
}

function RoomScene({ home, style, taps }: { home: CatRoom; style: CatStyle; taps: number }) {
  const night = home.time_of_day === 'night'
  const [edge, surface] = mats[style.mat]
  return (
    <svg
      className="cat-art"
      viewBox="0 0 360 205"
      fill="none"
      stroke="#78523a"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="360" height="145" fill={night ? '#63748a' : '#ffe9c8'} stroke="none" />
      <path d="M0 134h360v9H0Z" stroke="none" fill={night ? '#425265' : '#d6a681'} />
      <path d="M0 143h360v62H0Z" fill={night ? '#ae896d' : '#f0c596'} stroke="none" />
      <path
        d="M0 164h360M0 191h360M49 143v21m270 0v27M104 191v14M257 143v21"
        strokeOpacity=".17"
        strokeWidth="1.5"
      />
      <path d="M128-2Q220 56 360 3" stroke={night ? '#f5db9a' : '#ae7954'} />
      <g fill="#ffe796" stroke={night ? '#ffd27f' : '#bc7852'} strokeWidth="1.3">
        <circle cx="160" cy="14" r="4" />
        <circle cx="207" cy="25" r="4" />
        <circle cx="260" cy="27" r="4" />
        <circle cx="315" cy="18" r="4" />
      </g>
      <WindowView night={night} unlocked={home.has_window} />
      <Furniture kind={style.furniture} />
      <ellipse cx="172" cy="173" rx="98" ry="19" fill="#623f28" opacity=".09" stroke="none" />
      <ellipse cx="172" cy="165" rx="98" ry="21" fill={edge} />
      <ellipse cx="172" cy="159" rx="98" ry="21" fill={surface} />
      <ellipse cx="172" cy="159" rx="87" ry="16" stroke={edge} strokeDasharray="4 6" />
      <Kitten key={taps} time={home.time_of_day} collar={style.collar} pet={taps > 0} />
      <path d="M28 160h42l-6 14H34Z" fill="#78aa9d" />
      <ellipse cx="49" cy="160" rx="21" ry="4" fill="#fff5d4" />
      {home.fish_today && (
        <g transform="translate(49 154) rotate(-16)">
          <path d="M-9 0Q-2-13 15 0Q2 12-9 0L-17 6V-6Z" fill="#e59955" />
          <circle cx="7" cy="-1" r="1" fill="#78523a" />
        </g>
      )}
    </svg>
  )
}

type Choice = keyof typeof catChoices
const labels = { collar: '装扮', mat: '软垫', furniture: '摆件' }

function Decorate({
  style,
  setStyle,
  disabled,
}: {
  style: CatStyle
  setStyle: (s: CatStyle) => void
  disabled: boolean
}) {
  return (
    <fieldset className="cat-dress" disabled={disabled}>
      <label>
        猫咪名字
        <input
          value={style.name}
          autoComplete="off"
          required
          maxLength={24}
          placeholder="给小猫起个名字"
          onChange={(e) => setStyle({ ...style, name: e.target.value })}
        />
      </label>
      {(Object.keys(labels) as Choice[]).map((group) => (
        <div className="cat-options" role="group" key={group} aria-label={labels[group]}>
          <span>{labels[group]}</span>
          {Object.entries(catChoices[group]).map(([value, text]) => (
            <button
              key={value}
              type="button"
              aria-pressed={style[group] === value}
              onClick={() => setStyle({ ...style, [group]: value })}
            >
              {style[group] === value && <Check aria-hidden size={14} weight="bold" />}
              {text}
            </button>
          ))}
        </div>
      ))}
    </fieldset>
  )
}

function CatContents({ bookId, shared }: { bookId: string; shared: boolean }) {
  const [home, setHome] = useState<CatRoom>()
  const [style, setStyle] = useState<CatStyle>()
  const [taps, setTaps] = useState(0)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  useEffect(() => {
    const request = new AbortController()
    getCatHome(bookId, request.signal)
      .then((room) => {
        if (!request.signal.aborted) setHome(room)
      })
      .catch((err) => {
        if (!request.signal.aborted) setError(isApiError(err) ? err.message : '暂时打不开小屋，请重试')
      })
    return () => request.abort()
  }, [bookId, reload])
  const retry = () => {
    setHome(undefined)
    setStyle(undefined)
    setError('')
    setConflict(false)
    setReload((v) => v + 1)
    attempt.current = null
  }
  if (!home)
    return error ? (
      <div className="stack">
        <p className="error" role="alert">
          {error}
        </p>
        <button className="soft" onClick={retry}>
          重新查看
        </button>
      </div>
    ) : (
      <p role="status">正在打开小屋…</p>
    )

  const room = home
  const preview = style || room
  const mood = catMoments[room.time_of_day]
  const reply = taps
    ? mood.replies[(taps - 1) % mood.replies.length]
    : room.fish_today
      ? '今天的小鱼干，已经叼回来啦。'
      : '今天没有要记的？那就坐一会儿吧。'
  async function save() {
    if (!style || saving || conflict) return
    const body = catStyle(style)
    if (!body.name || [...body.name].length > 12) {
      setError('猫咪名字请填写 1 到 12 个可见字符')
      return
    }
    const payload = JSON.stringify([room.version, body])
    setSaving(true)
    setError('')
    try {
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: newIdempotencyKey() }
      const next = await saveCatHome(bookId, body, room.version, attempt.current.key)
      attempt.current = null
      setHome(next)
      setStyle(undefined)
      setTaps(0)
    } catch (err) {
      setError(isApiError(err) ? err.message : '暂时无法保存，请重试')
      setConflict(isApiError(err) && err.code === 'VERSION_CONFLICT')
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="cat-room">
      <div className="cat-heading">
        <div>
          <h3>{room.name}</h3>
          <small>
            {shared ? '共同养的小猫' : '我的小猫'} · {mood.pose}
          </small>
        </div>
        {!style && (
          <button type="button" className="soft" onClick={() => setStyle(catStyle(room))}>
            <PencilSimple aria-hidden size={16} />
            布置小屋
          </button>
        )}
      </div>
      <button
        type="button"
        className="cat-scene"
        aria-label={'摸摸' + room.name}
        onClick={() => setTaps((v) => v + 1)}
      >
        <RoomScene home={room} style={preview} taps={taps} />
        <span>
          <HandHeart aria-hidden size={17} />
          摸摸头
        </span>
      </button>
      <p className="cat-reply" role="status">
        {reply}
      </p>
      {style ? (
        <form
          className="cat-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Decorate style={style} setStyle={setStyle} disabled={saving || conflict} />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {shared && <small>改名和布置对两个人都可见，请不要填写私人信息。</small>}
          {conflict ? (
            <button type="button" className="soft w-full" onClick={retry}>
              重新查看
            </button>
          ) : (
            <div className="cat-actions">
              <button
                type="button"
                className="soft"
                disabled={saving}
                onClick={() => {
                  setStyle(undefined)
                  setError('')
                }}
              >
                取消
              </button>
              <button type="submit" className="primary" disabled={saving}>
                {saving ? '保存中…' : '保存布置'}
              </button>
            </div>
          )}
        </form>
      ) : (
        <>
          <div className="cat-reward">
            <FishSimple aria-hidden weight="duotone" size={24} />
            <div>
              <strong>小鱼干 · {room.fish} 条</strong>
              <small>
                {room.fish_today ? '今天已收到。' : '当天首次记账会收到一条。'}
                每天最多一条，休息几天也不会少。
              </small>
            </div>
          </div>
          <div className="cat-reward">
            <HouseLine aria-hidden weight="duotone" size={24} />
            <div>
              <strong>{room.has_window ? '小窗已打开' : '小屋的第一扇窗'}</strong>
              <small>
                {room.has_window
                  ? '攒成了一个心愿，往后都能看见窗外的风景。'
                  : '攒够第一个存钱目标，爪印画框就会变成一扇窗。'}
              </small>
            </div>
          </div>
          {shared && <small>这里仅展示共同账本的奖励，个人账本不参与。</small>}
        </>
      )}
    </div>
  )
}

export function CatHome() {
  const { user, index, book, space } = useApp()
  return (
    <Modal title="猫咪小屋">
      {space.decorations ? (
        <CatContents key={user.id + ':' + index.bookId} bookId={index.bookId} shared={book.shared} />
      ) : (
        <p>猫咪装饰已关闭。</p>
      )}
    </Modal>
  )
}
