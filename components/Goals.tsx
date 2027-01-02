import { useRef, useState } from 'react'
import { CalendarBlank, CaretRight, CheckCircle, Circle } from '@phosphor-icons/react'
import { active, cents, dayLabel, free, raw, reserve, spentOn, sum, type Goal, type Plan } from '@/lib/ledger'
import { payDates, simulate, type Forecast } from '@/lib/forecast'
import { DateField } from './Calendar'
import { useApp } from './context'
import { Add, Bar, Empty, EntryRow, Field, Form, Info, Modal, Segment } from './UI'
import { Cat } from './Art'
import { GoalCard } from './Home'
import * as api from '@/lib/api'
import { goalStateToApi, toApiDate } from '@/lib/remote'
import { refOf, type PlannerRow } from '@/lib/planner'
const modes = ['轻松', '按期', '提前']
export function Goals() {
  const { book, open } = useApp()
  const [tab, setTab] = useState('进行中')
  const list = book.goals.filter((g) => {
    const reached = g.target > 0 && reserve(book, g) >= g.target
    return (g.state === '归档' ? '已归档' : reached ? '已达成' : '进行中') === tab
  })
  return (
    <div className="stack">
      <div className="between">
        <h2>我的目标</h2>
        {!book.archived && <Add onClick={() => open({ kind: 'createGoal' })}>新建目标</Add>}
      </div>
      <Segment current={tab} values={['进行中', '已达成', '已归档']} choose={setTab} />
      {list.map((g) => (
        <div key={g.id}>
          {g.state !== '进行中' && <small>{g.state}</small>}
          <GoalCard goal={g} />
        </div>
      ))}
      {!list.length && (
        <div className="card">
          <Empty
            title={tab === '进行中' ? '为下一件想做的事定个目标' : '暂无' + tab + '目标'}
            action={!book.archived ? '新建目标' : undefined}
            onClick={() => open({ kind: 'createGoal' })}
          />
        </div>
      )}
    </div>
  )
}
function useWriteKey() {
  const ref = useRef<{ signature: string; key: string } | null>(null)
  return (input: unknown) => {
    const signature = JSON.stringify(input)
    if (ref.current?.signature !== signature) ref.current = { signature, key: api.newIdempotencyKey() }
    return ref.current.key
  }
}

export function GoalEditor({ wish }: { wish?: PlannerRow<'date'> }) {
  const { book, close, today, index, act, hidden } = useApp()
  const [mode, setMode] = useState('我要攒钱')
  const pledge = book.shared && mode !== '控制开销'
  const writeKey = useWriteKey()
  if (hidden || (wish && !book.shared)) return <Modal title="新建目标">请回到原账本并显示金额。</Modal>
  return (
    <Modal title={wish ? '共同存钱罐' : '新建目标'}>
      <Form
        onSave={async (d) => {
          const name = String(d.get('name')).trim(),
            target = d.has('target') ? cents(String(d.get('target'))) : 0,
            cap = d.has('cap') ? cents(String(d.get('cap'))) : 0
          if (!name) throw Error('请填写目标名称')
          const start = String(d.get('start'))
          const deadline = String(d.get('deadline'))
          if (deadline && start > deadline) throw Error('截止日不能早于开始日期')

          // 后端现状：mode 取 saving / spending / combo，无 start_on
          const apiMode: api.GoalMode =
            mode === '我要攒钱' ? 'saving' : mode === '控制开销' ? 'spending' : 'combo'
          const body: api.GoalInput = { name, mode: apiMode, target_minor: target, priority: 0 }
          if (wish) body.wish = refOf(wish)
          if (apiMode !== 'saving') body.cap_minor = cap
          if (deadline) body.deadline = deadline
          if (pledge) {
            if (!index.partnerId) throw Error('请先完成情侣配对，再提交出资承诺')
            body.pledge_percent = Number(d.get('ratio'))
          }
          const ok = await act(
            () => api.goals.create(index.bookId, body, writeKey([index.bookId, body])),
            pledge ? '已提交出资承诺，等待对方确认' : '已创建目标',
          )
          if (ok) close()
        }}
        submit={pledge ? '请对方确认' : '创建目标'}
      >
        {wish ? (
          <p className="notice">从两人都想去的心愿发起。对方同意后才开始攒钱，不会扣除任何个人账户余额。</p>
        ) : (
          <Segment values={['我要攒钱', '控制开销', '先攒后花']} current={mode} choose={setMode} />
        )}
        <Field title="目标名称">
          <input
            name="name"
            placeholder="例如，换台新电脑"
            required
            maxLength={48}
            readOnly={!!wish}
            defaultValue={wish?.data.title}
          />
        </Field>
        {mode !== '控制开销' && (
          <Field title="目标金额">
            <input
              name="target"
              required
              inputMode="decimal"
              readOnly={!!wish?.data.budget_minor}
              defaultValue={wish?.data.budget_minor ? raw(wish.data.budget_minor) : ''}
            />
          </Field>
        )}
        {mode !== '我要攒钱' && (
          <Field title="专项限额">
            <input name="cap" required inputMode="decimal" />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <DateField label="开始日期" name="start" defaultValue={today} />
          <DateField label="截止日（可选）" name="deadline" clearable />
        </div>
        {pledge && (
          <>
            <Field title="我承诺的出资比例 (%)">
              <input type="number" name="ratio" min="0" max="100" step="1" required defaultValue="50" />
            </Field>
            <small>
              剩余部分由对方承担。双方都能看到承诺金额，对方在消息中心同意后生效。承诺不等于已存。
            </small>
          </>
        )}
      </Form>
    </Modal>
  )
}
function GoalBanner({ g }: { g: Goal }) {
  const { book, space, money } = useApp()
  const saved = reserve(book, g),
    total = g.target || g.cap,
    v = g.target ? saved : spentOn(book, g)
  return (
    <div className="goalBanner">
      <div className="between gap-2">
        <div>
          <h2>{g.name}</h2>
          <small>
            {g.target ? '目标' : '限额'} {money(total, true)}{' '}
            {g.deadline ? ' · ' + dayLabel(g.deadline) + ' 前' : ''}
          </small>
        </div>
        {space.decorations && <Cat className="w-19 shrink-0" />}
      </div>
      <Bar value={v} total={total} />
      <div className="between mt-3 text-sm font-bold">
        <span className="text-green">
          {g.target ? '已存' : '已花'} {money(v, true)}
        </span>
        <span>
          {g.target && total <= v ? '已达成' : (g.target ? '还差 ' : '可花 ') + money(total - v, true)}
        </span>
      </div>
    </div>
  )
}
export function GoalDetails({ id }: { id: string }) {
  const { book, open, money, close, index, act, go, hidden } = useApp()
  const g = book.goals.find((x) => x.id === id)!
  const saved = reserve(book, g),
    entries = active(book).filter((e) => e.goal === id)
  const change = async (state: Goal['state']) => {
    const version = index.goalVersion[id] ?? 1
    const ok = await act(
      () => api.goals.update(index.bookId, id, { state: goalStateToApi(state) }, version),
      '目标已更新',
    )
    if (ok) close()
  }
  return (
    <Modal title="目标详情">
      <div className="stack">
        <GoalBanner g={g} />
        {g.cap > 0 && (
          <Info label="专项已花 / 限额">
            {money(spentOn(book, g))} / {money(g.cap)}
          </Info>
        )}
        {book.shared &&
          !!g.target &&
          [false, true].map((other) => {
            const amount = sum(
              g.events.filter((e) => !!e.other === other),
              (e) => e.amount,
            )
            const percent = g.ratio == null ? undefined : other ? 100 - g.ratio : g.ratio
            return (
              <Info key={String(other)} label={(other ? '对方' : '我') + '已留 / 承诺'}>
                {money(amount)} / {g.pledge ? money(other ? g.pledge.partner : g.pledge.mine) : '无公开比例'}
                {!hidden && percent !== undefined && <small>（{percent}%）</small>}
              </Info>
            )
          })}
        {g.plan && <SavedPlan goal={g} plan={g.plan} saved={saved} />}
        {!book.archived &&
          (g.state === '待确认' ? (
            <button className="soft" onClick={() => go('inbox')}>
              承诺尚未生效 · 前往消息中心
            </button>
          ) : g.pledgeStatus === 'rejected' || g.pledgeStatus === 'expired' ? (
            <p className="notice">
              出资承诺{g.pledgeStatus === 'rejected' ? '未获同意' : '已过期'}，如需调整请新建目标。
            </p>
          ) : g.state === '归档' ? (
            <button className="soft" onClick={() => change('进行中')}>
              重新开启
            </button>
          ) : (
            <>
              {g.target > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  <button
                    className="primary"
                    disabled={g.state === '暂停'}
                    onClick={() => open({ kind: 'reserve', id })}
                  >
                    存入
                  </button>
                  <button
                    className="soft"
                    disabled={saved <= 0}
                    onClick={() => open({ kind: 'reserve', id, take: true })}
                  >
                    取回
                  </button>
                </div>
              )}
              {g.state === '进行中' && (
                <button className="soft" onClick={() => open({ kind: 'new', draft: { goal: id } })}>
                  用这笔钱 · 记支出
                </button>
              )}
              {!!g.target && !book.shared && (
                <button className="link" onClick={() => open({ kind: 'forecast', id })}>
                  存钱试算 <CaretRight />
                </button>
              )}
              <div className="between">
                <button className="link" onClick={() => change(g.state === '暂停' ? '进行中' : '暂停')}>
                  {g.state === '暂停' ? '继续' : '暂停'}目标
                </button>
                <button className="minor" disabled={saved > 0} onClick={() => change('归档')}>
                  归档{saved > 0 ? '前需取回预留' : ''}
                </button>
              </div>
            </>
          ))}
        <h3>目标记录</h3>
        {g.events.map((e, i) => (
          <Info key={i} label={e.date + ' · ' + (e.account || (e.other ? '对方' : '我'))}>
            {e.amount > 0 ? '存入' : '取回'} {money(Math.abs(e.amount))}
          </Info>
        ))}
        {entries.map((e) => (
          <EntryRow e={e} key={e.id} />
        ))}
        {!g.events.length && !entries.length && <small>还没有目标记录</small>}
      </div>
    </Modal>
  )
}
// 同一意图因网络错误重试时复用幂等键。计划版本独立于目标，避免覆盖另一台设备的调整。
function useSavePlan(goal: Goal) {
  const { act, index } = useApp()
  const [busy, setBusy] = useState(false)
  const writeKey = useWriteKey()
  async function save(plan: Omit<Plan, 'version'>) {
    const body = {
      mode: plan.mode,
      payday: plan.payday,
      dates: plan.dates,
      amounts_minor: plan.amounts,
      saved_minor: plan.saved,
      skipped: plan.skipped,
    }
    const version = goal.plan?.version ?? 0
    const key = writeKey([index.bookId, goal.id, version, body])
    setBusy(true)
    try {
      return await act(
        () => api.goals.savePlan(index.bookId, goal.id, body, version, key),
        '已保存存钱计划，余额不变',
      )
    } finally {
      setBusy(false)
    }
  }
  return { busy, save }
}

function SavedPlan({ goal, plan, saved }: { goal: Goal; plan: Plan; saved: number }) {
  const { money, book, hidden } = useApp()
  const { busy, save } = useSavePlan(goal)
  return (
    <details open>
      <summary>
        已采纳{modes[plan.mode]}计划 {plan.saved !== saved ? '· 待重算' : ''}
      </summary>
      <small>
        每月 {plan.payday} 日 · 共 {plan.dates.length} 期，仅作计划，不自动存入。
      </small>
      {plan.dates.map((day, i) => {
        const skipped = plan.skipped.includes(day)
        const action = skipped ? '恢复本期' : '跳过本期'
        return (
          <Info key={day} label={day}>
            {skipped ? '已跳过' : money(plan.amounts[i])}
            {goal.state === '进行中' && !book.archived && !hidden && plan.amounts[i] > 0 && (
              <button
                className="link ml-2"
                aria-label={day + ' ' + action}
                disabled={busy}
                onClick={() =>
                  void save({
                    ...plan,
                    skipped: skipped ? plan.skipped.filter((d) => d !== day) : [...plan.skipped, day],
                  })
                }
              >
                {action}
              </button>
            )}
          </Info>
        )
      })}
    </details>
  )
}
export function CoolingReserve({ item }: { item: PlannerRow<'cool'> }) {
  const { book, index, hidden, close, open, today, act, money } = useApp()
  const goals = book.goals.filter(
    (g) => g.state === '进行中' && index.goalMode[g.id] !== 'spending' && g.target > reserve(book, g),
  )
  const accounts = book.accounts.filter((a) => Object.hasOwn(index.reserveFree, index.accountId[a.name]))
  const [goalId, setGoal] = useState(goals[0]?.id || '')
  const [account, setAccount] = useState('')
  const [value, setValue] = useState(
    raw(
      Math.min(
        item.data.amount_minor,
        goals[0] ? goals[0].target - reserve(book, goals[0]) : item.data.amount_minor,
      ),
    ),
  )
  const writeKey = useWriteKey()
  if (book.shared || hidden || book.archived || !item.data.dismissed || item.goal_id)
    return <Modal title="为目标预留">请回到个人账本查看最新状态。</Modal>
  if (!goals.length)
    return (
      <Modal title="为目标预留">
        <div className="stack">
          <p>已放弃购买，不会自动扣款。还没有需要攒钱的目标，可以先创建，再从「已放弃」回来预留。</p>
          <button className="soft" onClick={() => open({ kind: 'createGoal' })}>
            新建存钱目标
          </button>
          <button className="link" onClick={close}>
            仅放弃购买
          </button>
        </div>
      </Modal>
    )
  const goal = goals.find((g) => g.id === goalId)
  const saved = goal ? reserve(book, goal) : 0
  const cap = goal ? Math.min(item.data.amount_minor, goal.target - saved) : 0
  const available = index.reserveFree[account] ?? null
  let amount = 0
  try {
    amount = cents(value)
  } catch {}
  const valid = !!goal && amount > 0 && amount <= cap && available !== null && amount <= available
  return (
    <Modal title="为目标预留">
      <Form
        disabled={!valid}
        submit="确认预留"
        onSave={async () => {
          if (!goal || !valid || available === null) throw Error('请核对金额和账户')
          const version = index.goalVersion[goalId]
          const body = {
            type: 'reserve' as const,
            account_id: account,
            amount_minor: amount,
            occurred_at: toApiDate(today),
            cooling: refOf(item),
            expected_free_minor: available,
          }
          const key = writeKey([index.bookId, goalId, version, body])
          if (
            await act(
              () => api.goals.recordEvent(index.bookId, goalId, body, version, key),
              '预留已确认，账户实际余额不变',
            )
          )
            close()
        }}
      >
        <p className="break-all">
          已放弃「{item.data.title}」· {money(item.data.amount_minor)}。预留只减少自由余额，不新增收支。
        </p>
        <Field title="存钱目标">
          <select value={goalId} onChange={(e) => setGoal(e.target.value)}>
            {!goal && <option value="">重新选择目标</option>}
            {goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
        {goal && (
          <Info label="已攒 / 目标">
            {money(saved)} / {money(goal.target)}
          </Info>
        )}
        <Field title="资金账户">
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">请选择资金账户</option>
            {accounts.map((a) => (
              <option key={a.name} value={index.accountId[a.name]}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        {!!account && available === null && <small>请先在账户页补录余额，或选择其他账户。</small>}
        {available !== null && <Info label="当前自由余额">{money(available)}</Info>}
        <Field title="预留金额（元）">
          <input required inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        {goal && (
          <button type="button" className="link" onClick={() => setValue(raw(cap))}>
            按原价和目标缺口取较小值 · {money(cap)}
          </button>
        )}
        {value && (!amount || amount > cap) ? (
          <small className="error">请输入正数，最多两位小数，不超过 {money(cap)}。</small>
        ) : (
          available !== null &&
          amount > available && <small className="error">自由余额不足，可以调低预留金额。</small>
        )}
        {valid && goal && available !== null && (
          <div className="notice" aria-live="polite">
            <Info label="预留后自由余额">{money(available - amount)}</Info>
            <Info label="预留后已攒">{money(saved + amount)}</Info>
            <Info label="距目标还差">{money(goal.target - saved - amount)}</Info>
          </div>
        )}
        <button type="button" className="link" onClick={close}>
          仅放弃购买
        </button>
      </Form>
    </Modal>
  )
}

export function ReserveEditor({ id, take }: { id: string; take?: boolean }) {
  const { book, close, today, money, index, act } = useApp()
  const writeKey = useWriteKey()
  const g = book.goals.find((g) => g.id === id)!
  const [account, setAccount] = useState(
    book.accounts.find((a) => reserve(book, g, a.name) > 0)?.name || book.accounts[0]?.name || '',
  )
  const [val, setVal] = useState('')
  const available = book.shared
    ? sum(
        g.events.filter((e) => !e.other),
        (e) => e.amount,
      )
    : take
      ? reserve(book, g, account)
      : free(book, account)
  return (
    <Modal title={(take ? '取回' : '存入') + ' · ' + g.name}>
      <Form
        onSave={async (d) => {
          const amount = cents(val)
          if (available === null || ((take || !book.shared) && amount > available))
            throw Error(
              available === null ? '请先补录账户余额' : '超过上限，最多 ' + money(Math.max(0, available)),
            )

          const version = index.goalVersion[id] ?? 1
          const accountId = index.accountId[account]
          const ok = await act(
            () =>
              api.goals.recordEvent(
                index.bookId,
                id,
                {
                  type: take ? 'release' : book.shared ? 'declare' : 'reserve',
                  amount_minor: amount,
                  occurred_at: toApiDate(String(d.get('date'))),
                  ...(book.shared || !accountId ? {} : { account_id: accountId }),
                },
                version,
                writeKey([index.bookId, id, version, take, amount, accountId, d.get('date')]),
              ),
            take ? '已释放预留' : '已记录预留，账户余额不变',
          )
          if (ok) close()
        }}
        submit={take ? '确认取回' : '确认已存'}
      >
        {book.shared ? (
          <p className="notice">仅公布本人自报金额，不改动个人账户。</p>
        ) : (
          <Field title="资金账户">
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              {book.accounts.map((a) => (
                <option key={a.name}>{a.name}</option>
              ))}
            </select>
          </Field>
        )}
        <Field title="金额">
          <input inputMode="decimal" required value={val} onChange={(e) => setVal(e.target.value)} />
        </Field>
        {(take || !book.shared) && (
          <small>
            {take ? '可取回' : '账户自由余额'} {available === null ? '余额待补' : money(available)}
            {available !== null && +val > 0
              ? ' · 操作后剩余 ' + money(available - Math.round(+val * 100))
              : ''}
          </small>
        )}
        <DateField label="日期" name="date" defaultValue={today} max={today} />
      </Form>
    </Modal>
  )
}
const inputLabels: Record<keyof Forecast, string> = {
  cash: '发薪前自由余额',
  income: '每期收入',
  fixed: '固定必付',
  living: '日常计划',
  other: '其他目标',
  annual: '年费预留',
  extra: '首期一次性支出',
  floor: '最低保留额',
  loss: '首期收入减少',
}
export function Planner({ id }: { id: string }) {
  const { space, book, today, open, money } = useApp()
  const g = book.goals.find((g) => g.id === id)!
  const { busy, save } = useSavePlan(g)
  const [mode, setMode] = useState(g.plan?.mode ?? 1),
    [adjust, setAdjust] = useState(false)
  const [data, setData] = useState<Forecast | null>(null)
  const [payday, setPayday] = useState(g.plan?.payday ?? space.payday),
    [deadline, setDeadline] = useState(g.deadline)
  const [adopted, setAdopted] = useState(false)
  const saved = reserve(book, g),
    gap = Math.max(0, g.target - saved)
  const dates = payDates(g.start > today ? g.start : today, deadline, payday)
  const plans =
    data && dates.length && gap ? modes.map((_, i) => simulate(data, dates, gap, i, payday)) : null
  const selected = plans?.[mode],
    first = selected?.rows[0]
  const back = () => open({ kind: 'goal', id })
  const available = sum(
    book.accounts.filter((a) => a.kind !== '信用卡'),
    (a) => free(book, a.name) ?? 0,
  )
  if (adjust)
    return (
      <Modal title="调整试算" onClose={() => setAdjust(false)}>
        <Form
          submit="重新试算"
          onSave={(d) => {
            const end = String(d.get('deadline') || '')
            if (!end || end < today) throw Error('请选择今天或之后的试算截止日')
            const vals = {} as Forecast
            for (const k of Object.keys(inputLabels) as (keyof Forecast)[])
              vals[k] = cents(String(d.get(k)), true)
            setData(vals)
            setPayday(Number(d.get('day')))
            setDeadline(end)
            setAdopted(false)
            setAdjust(false)
          }}
        >
          <p className="notice">只改变本次试算。请核对未来每期收支，假设每月发薪后支付当期账单。</p>
          <div className="grid grid-cols-2 gap-3">
            <Field title="每月发薪日">
              <input required type="number" min="1" max="31" name="day" defaultValue={payday} />
            </Field>
            <DateField label="试算截止日" name="deadline" min={today} defaultValue={deadline} />
            {(Object.keys(inputLabels) as (keyof Forecast)[]).map((k) => (
              <Field key={k} title={inputLabels[k]}>
                <input
                  name={k}
                  inputMode="decimal"
                  required
                  defaultValue={
                    data
                      ? raw(data[k])
                      : k === 'cash' && available > 0
                        ? raw(available)
                        : ['other', 'annual', 'extra', 'loss'].includes(k)
                          ? '0'
                          : ''
                  }
                />
              </Field>
            ))}
          </div>
        </Form>
      </Modal>
    )
  return (
    <Modal
      title="存钱试算"
      onClose={back}
      action={
        <button className="link" disabled={busy} onClick={() => setAdjust(true)}>
          调整
        </button>
      }
    >
      <div className="stack planner">
        <GoalBanner g={{ ...g, deadline }} />
        <div className="between">
          <h2>每次发薪留多少？</h2>
          <small>还剩 {dates.length} 次</small>
        </div>
        {plans && first && selected && data ? (
          <>
            {plans.map((p, i) => (
              <button
                key={i}
                className="choice"
                disabled={busy}
                aria-pressed={mode === i}
                onClick={() => {
                  setMode(i)
                  setAdopted(false)
                }}
              >
                {mode === i ? <CheckCircle size={22} weight="fill" /> : <Circle size={22} />}
                <b>{modes[i]}</b>
                <strong className="text-xl">{money(p.rows[0].amount, true)}</strong>
                <small className="ml-auto">
                  {p.reached ? dayLabel(p.reached) + '达成' : '到期差 ' + money(p.remaining, true)}
                </small>
              </button>
            ))}
            {first.low < data.floor ? (
              <p className="error">本期暂停存入，预计比保留额少 {money(data.floor - first.low, true)}。</p>
            ) : null}
            <details>
              <summary>为什么{first.amount ? '建议留 ' + money(first.amount, true) : '本期暂缓'}？</summary>
              <small>按手动填写的每期金额估算。</small>
              {(Object.keys(inputLabels) as (keyof Forecast)[]).map((k) => (
                <Info key={k} label={inputLabels[k]}>
                  {money(data[k], true)}
                </Info>
              ))}
              <Info label="周期余量">{money(selected.surplus, true)}</Info>
              <Info label="首期上限">{money(selected.initialCap, true)}</Info>
              <div className="divider my-3" />
              <h3>发薪日 · 存入 / 最低余额</h3>
              {selected.rows.map((r) => (
                <Info key={r.date} label={r.date}>
                  {money(r.amount, true)} / {money(r.low, true)}
                </Info>
              ))}
            </details>
            <p>
              {dayLabel(first.until)} 预计余额最低，还剩 {money(first.low, true)}，比保留额
              {first.low >= data.floor ? '多' : '少'} {money(Math.abs(first.low - data.floor), true)}。
            </p>
            <small className="flex items-center gap-2">
              <CalendarBlank size={20} />
              每月 {payday} 日计划存入。采用后保存各期金额，不自动扣款。
            </small>
            {g.plan && !adopted && <small>重新采用会替换原计划，并清除已跳过的期次。</small>}
            <button
              className="primary"
              disabled={busy || !first.amount || book.archived || g.state !== '进行中'}
              onClick={async () => {
                if (adopted) return back()
                const ok = await save({
                  mode,
                  payday,
                  dates,
                  amounts: selected.rows.map((r) => r.amount),
                  saved,
                  skipped: [],
                })
                if (ok) setAdopted(true)
              }}
            >
              {busy ? '正在保存…' : adopted ? '查看计划' : '采用' + modes[mode] + '计划'}
            </button>
          </>
        ) : (
          <>
            <p className="notice">
              {!gap
                ? '已达到目标'
                : !dates.length
                  ? '请补充或延长截止日，当前没有可存日期。'
                  : '每次需要 ' +
                    money(Math.ceil(gap / dates.length)) +
                    '。请先确认现金余额、预计收支和保留额，再比较三档方案。'}
            </p>
            {!!gap && (
              <button className="primary" onClick={() => setAdjust(true)}>
                补充试算依据
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
