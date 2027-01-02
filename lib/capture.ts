import { cents, pad, type Item } from './ledger'

// 快捷入口只取可复用字段，不能把旧订单的关联、报销、私人备注或共同分摊复制到新流水。
export function repeatDraft(item: Partial<Item>, accounts: string[]): Partial<Item> {
  const { kind = '支出', category, title, amount, account } = item
  if (kind !== '收入' && kind !== '支出') throw Error('请从原单处理退款、还款或转账')
  const draft: Partial<Item> = { kind, title, amount }
  if (category) draft.category = category
  if (account && accounts.includes(account)) draft.account = account
  return draft
}

export function quickDraft(text: string, categories: string[]) {
  const input = text.normalize('NFKC').trim()
  const kind = /^(收入|\+)/.test(input) ? '收入' : '支出'
  // 只接受标准三位分组。不能让标题正则吃掉千位，把 1,280.03 读成 280.03。
  const line = input
    .replace(/^(收入|支出|[+-])\s*/, '')
    .replace(/(?<![\d,])\d{1,3}(?:,\d{3})+(?=(?:\.\d{1,2})?\s*元?$)/, (amount) => amount.replaceAll(',', ''))
  const match = line.match(/^(.{1,100}?)\s*[¥￥]?\s*(\d{1,10}(?:\.\d{1,2})?)\s*元?$/u)
  const title = match?.[1].trim()
  if (
    !match ||
    !title ||
    !/\p{L}/u.test(title) ||
    /[.,+\-*/]$|\d[,.]\d|\d\s*元$|[¥￥]\s*\d/.test(title) ||
    (/\d$/.test(title) && !/[\s¥￥]\d+(?:\.\d{1,2})?\s*元?$/.test(line))
  )
    throw Error('请按「午餐 28」或「收入 兼职 300」填写')
  if (/退款|还款|转账|报销回款|借入|借出|归还/.test(title))
    throw Error('此类流水需要关联原单或账户，请使用完整记账')
  const category =
    categories.find((c) => title.includes(c)) ||
    (kind === '收入'
      ? '其他收入'
      : /早餐|午餐|晚餐|饭|咖啡|奶茶|外卖|餐厅|面馆/.test(title)
        ? '餐饮'
        : /地铁|打车|公交|骑行|出行/.test(title)
          ? '交通'
          : '其他')
  return {
    kind,
    title,
    amount: cents(match[2]),
    category: categories.includes(category) ? category : '',
  } as const
}

function localTime(text: string) {
  const m = text.match(
    /(20\d{2})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?\s*T?\s*(\d{1,2})\s*:\s*(\d{2})/,
  )
  if (!m) return ''
  const value = m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]) + 'T' + pad(+m[4]) + ':' + m[5]
  const d = new Date(value + ':00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 16) === value ? value : ''
}

const labels =
  /^(?:商户全称|商家名称|商户名称|商户名|收款方|收款商户|收款单位|交易对方|对方名称|商户|商家|商品说明|商品名称)\s*[:：]?\s*/
const metadata =
  /支付成功|交易成功|已支付|支付时间|付款时间|交易时间|创建时间|微信支付|支付宝|微信账单|账单详情|订单|单号|交易号|银行卡|付款方式|支付方式|当前状态|红包|余额|优惠|折扣|手续费|支付有礼|付款金额|实付|金额|零钱|查看|联系|返回|完成|账单服务|申请|时间/

// 识别结果是不可信的候选值；金额有歧义时留空，不拿订单号、折扣、账户余额猜金额。
export function parseReceipt(raw: string) {
  const lines = raw
    .normalize('NFKC')
    .replace(/[−–—]/g, '-')
    .split(/\r?\n/)
    .map((x) => x.trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, ''))
    .filter(Boolean)
  const text = lines.join('\n')
  const blocked =
    /退款|退回|已关闭|交易失败|支付失败|已撤销|待支付|未支付|转账|还款|报销|收款成功|入账成功/.test(text)
  const time = localTime(text)
  const paid = new Set<number>(),
    other = new Set<number>()
  let title = ''
  for (const [i, line] of lines.entries()) {
    if (!title && labels.test(line)) {
      const name = line.replace(labels, '') || lines[i + 1] || ''
      if (/\p{L}/u.test(name) && !metadata.test(name) && !/\d{7}/.test(name)) title = name
    }
    if (/折扣|优惠|手续费|余额|原价|商品总额|单号|订单号|交易号|银行卡|积分/.test(line)) continue
    const value = line.replace(/\s+/g, '').replace(/(?<=\d),(?=\d{3}(?:[.,元]|$))/g, '')
    const m = value.match(
      /^(实付(?:金额|款)?|实际支付|付款金额|支付金额|交易金额|金额|消费金额|支付成功)?[:]?([¥￥+-]{0,2})(\d{1,10}(?:\.\d{1,2})?)(元?)$/,
    )
    if (!m || !(m[1] || m[2] || m[4] || /\.\d{2}$/.test(m[3]))) continue
    if (m[2].includes('+')) continue
    const n = cents(m[3], true)
    if (!n) continue
    const label = m[1] || lines[i - 1] || ''
    if (!m[1] && /金额优惠|原价|优惠|余额|手续费/.test(label)) continue
    ;(/实付|实际支付|付款金额|支付金额/.test(label) ? paid : other).add(n)
  }
  const choices = paid.size ? paid : other
  title ||=
    lines.find(
      (x) =>
        /^[\p{L}][\p{L}\d ·()（）&-]{1,47}$/u.test(x) &&
        !metadata.test(x) &&
        !labels.test(x) &&
        !/\d{7}/.test(x),
    ) || ''
  return {
    amount: !blocked && choices.size === 1 ? [...choices][0] : 0,
    time,
    title: title.slice(0, 100),
    blocked,
  }
}
