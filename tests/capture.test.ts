import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseReceipt, quickDraft, repeatDraft } from '../lib/capture'
import { expenseCats, incomeCats } from '../lib/ledger'

test('快捷记账只复制可复用字段，特殊交易不能按消费入账', () => {
  assert.deepEqual(
    repeatDraft(
      {
        id: 'e',
        kind: '支出',
        title: '面馆',
        category: '餐饮',
        amount: 3500,
        account: '旧账户',
        note: '隐私',
        claim: 100,
        origin: 'x',
        share: 88,
        goal: 'g',
        time: '2026-02-02T02:02',
      },
      ['日常钱包'],
    ),
    { kind: '支出', title: '面馆', category: '餐饮', amount: 3500 },
  )
  assert.deepEqual(quickDraft('午餐 28.50', expenseCats), {
    title: '午餐',
    kind: '支出',
    amount: 2850,
    category: '餐饮',
  })
  assert.deepEqual(quickDraft('收入 兼职 300 元', incomeCats), {
    title: '兼职',
    kind: '收入',
    amount: 30000,
    category: '兼职',
  })
  for (const bad of ['退款 18', '借入 100', '午餐 5.556', '午餐 0', '123', '仅文字', '还款 100', '空 2+3'])
    assert.throws(() => quickDraft(bad, expenseCats))
})
test('微信和支付宝付款详情按实付金额、商户、时间起草', () => {
  assert.deepEqual(
    parseReceipt(
      '微信支付\n春日面馆\n-35.80\n当前状态 支付成功\n支付时间 2026年2月18日 9:08:17\n余额 ¥200.00',
    ),
    { title: '春日面馆', time: '2026-02-18T09:08', amount: 3580, blocked: false },
  )
  assert.deepEqual(
    parseReceipt(
      '支付宝\n商 户 名 称：星光酒店\n交易金额 1,290.00元\n优惠 ￥10.00\n实付：￥1,280.00\n交易时间 2026/2/9 11:23',
    ),
    { title: '星光酒店', time: '2026-02-09T11:23', amount: 128000, blocked: false },
  )
})
test('快捷金额遇到千分位不会漏掉高位，分组或金额有歧义时拒绝', () => {
  assert.equal(quickDraft('酒店 1,280.03', expenseCats).amount, 128003)
  for (const bad of ['票 12,34', '酒店 2.30 30.50', '奶茶 1,2,003', '奶茶 12元 34元'])
    assert.throws(() => quickDraft(bad, expenseCats))
})
test('非成功付款、歧义、无效日期和订单号不自动猜测', () => {
  for (const line of [
    '订单号 123456789123456',
    '交易失败\n-100.00',
    '退款成功\n实付:10.00',
    '转账\n¥80',
    '-10.00\n-20.00',
    '账户余额 ¥500.00',
    '收入\n+200.00',
  ])
    assert.equal(parseReceipt(line).amount, 0)
  assert.equal(parseReceipt('2026-02-29 12:30').time, '')
})
