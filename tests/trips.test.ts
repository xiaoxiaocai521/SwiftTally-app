import assert from 'node:assert/strict'
import { test } from 'node:test'
import { photoSize, tripAPI, tripMoney, tripSummary, type TripLine } from '../lib/trips'

const charge: TripLine = {
  id: 'e',
  version: 2,
  day: '2025-01-31',
  merchant: '',
  category: '火车',
  amount_minor: 10001,
  kind: 'expense',
  status: 'posted',
  disputed: false,
  origin_id: null,
  splits: [
    { mine: true, paid_minor: 10001, share_minor: 5001 },
    { mine: false, paid_minor: 0, share_minor: 5000 },
  ],
}
const refund: TripLine = {
  ...charge,
  id: 'r',
  origin_id: 'e',
  day: '2025-02-08',
  amount_minor: 1001,
  kind: 'refund',
  splits: [
    { mine: true, paid_minor: 0, share_minor: -501 },
    { mine: false, paid_minor: -1001, share_minor: -500 },
  ],
}

test('跨月退款只扣一次，按原始有符号分摊保留尾差和实际收款人', () => {
  const result = tripSummary([refund, charge], 10000)
  assert.equal(result.gross, 10001n)
  assert.equal(result.refunded, 1001n)
  assert.equal(result.net, 9000n)
  assert.equal(result.remaining, 1000n)
  assert.deepEqual(result.mine, { paid: 10001n, share: 4500n })
  assert.deepEqual(result.partner, { paid: -1001n, share: 4500n })
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].net, 9000n)
  assert.deepEqual(result.entries[0].credits, [refund])
})

test('个人报销、退款按原单冲减，未入账支出、作废子单和无关退款不计入', () => {
  const original = { ...charge, splits: [] }
  const credit = { ...refund, splits: [] }
  const result = tripSummary(
    [
      { ...original, id: 'pending', status: 'pending_review' },
      { ...original, id: 'cancelled', status: 'voided' },
      { ...credit, id: 'unrelated', origin_id: 'another' },
      { ...credit, id: 'cancelled-return', origin_id: 'cancelled' },
      { ...credit, id: 'voided', status: 'voided' },
      { ...credit, id: 'back', kind: 'reimbursement', amount_minor: 3000 },
      original,
      credit,
    ],
    5000,
  )
  assert.equal(result.refunded, 1001n)
  assert.equal(result.reimbursed, 3000n)
  assert.equal(result.net, 6000n)
  assert.equal(result.remaining, -1000n)
  assert.equal(result.entries.filter((e) => e.active).length, 1)
  assert.equal(
    result.entries.filter((e) => !e.active).every((e) => !e.net && !e.credits.length),
    true,
  )
})

test('账本中仍为 posted 的争议原单保留消费额，暂停分摊', () => {
  const result = tripSummary([{ ...charge, disputed: true }], 10000)
  assert.equal(result.disputed, true)
  assert.equal(result.net, 10001n)
  assert.deepEqual(result.mine, { paid: 0n, share: 0n })
  assert.deepEqual(result.partner, { paid: 0n, share: 0n })
})

test('大额合计不丢分，金额遮罩不透露正负或大小', () => {
  const large = { ...charge, amount_minor: Number.MAX_SAFE_INTEGER, splits: [] }
  const total = tripSummary([large, { ...large, id: 'next' }], 0)
  assert.equal(tripMoney(total.net, false), '¥180,143,985,094,819.82')
  assert.equal(tripMoney(-1n, false), '¥-0.01')
  assert.equal(tripMoney(total.net, true), '••••')
  assert.equal(tripMoney(-1n, true), '••••')
})

test('照片等比缩小，拒绝非法尺寸，预览地址绑定账本和旅行', () => {
  assert.deepEqual(photoSize(3024, 4032), { width: 576, height: 768 })
  assert.deepEqual(photoSize(40, 32), { width: 40, height: 32 })
  assert.deepEqual(photoSize(10000, 1), { width: 768, height: 1 })
  assert.throws(() => photoSize(0, 1))
  assert.throws(() => photoSize(1, Infinity))
  assert.equal(tripAPI('pair').photo('trip_1', 'pic_2'), '/api/v1/books/pair/trips/trip_1/photos/pic_2')
  assert.notEqual(tripAPI('personal').photo('trip_1', 'pic_2'), tripAPI('pair').photo('trip_1', 'pic_2'))
})
