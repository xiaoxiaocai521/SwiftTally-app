import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { seed, blank } from './fixtures'
import { active, saveEntry, summary } from '../lib/ledger'
import { commit, headings, importPreview, importResult, parse, preview, rollback } from '../lib/csv'
const { headers, rows } = parse(readFileSync('tests/sample.csv', 'utf-8'))
const mapping = headings.map((h) => headers.indexOf(h))
test('知识库样例文件重导与部分撤回', () => {
  const now = '2026-12-17T19:30'
  const existing = preview(seed().personal, rows, mapping, now)
  assert.equal(existing.filter((x) => x.reason === '重复').length, 10)
  const b = blank().personal
  const checked = preview(b, rows, mapping, now)
    .filter((x) => x.select)
    .map((x) => x.entry!)
  commit(b, checked, 'a')
  assert.equal(active(b).length, 10)
  assert.equal(summary(b, '2026-12', now.slice(0, 10)).spent, 334160)
  saveEntry(b, { ...b.entries.find((x) => x.id === 'P10')!, amount: 2800 })
  assert.equal(rollback(b, 'a'), 1)
  assert.equal(active(b)[0].id, 'P10')
})

test('CSV 服务端输入保留类型、转入账户与原事件号，不让待核对类型变成支出', () => {
  const data = [
    ['R', '退款', '30', 'E'],
    ['U', '还款', '10', ''],
    ['E', '支出', '100', ''],
    ['B', '报销回款', '3', 'E'],
    ['T', '转账', '10', ''],
    ['X', '退款', '10', ''],
    ['D', '借入', '10', ''],
    ['E', '支出', '100', ''],
  ].map(([id, kind, amount, origin]) => [
    id,
    '2026-12-01T01:00',
    kind,
    amount,
    '日常钱包',
    kind === '转账' ? '微信支付' : '',
    '购物',
    '商户',
    origin,
    '成功',
  ])
  const items = importPreview(blank().personal, data, mapping, '2026-12-17T19:30')
  assert.deepEqual(
    items.filter((row) => row.select).map((r) => [r.input?.row_no, r.input?.kind]),
    [
      [1, 'refund'],
      [3, 'expense'],
      [5, 'transfer'],
    ],
  )
  assert.equal(items[0].input?.original_external_id, 'E')
  assert.equal(items[4].input?.to_account_name, '微信支付')
  for (const i of [1, 3, 5, 6]) {
    assert.equal(items[i].input, null)
    assert.match(items[i].reason, /待核对/)
  }
  assert.equal(items[7].reason, '重复')
  const other = [...data[2]]
  other[4] = '支付宝'
  const accounts = importPreview(blank().personal, [data[2], other], mapping, '2026-12-17T19:30')
  assert.ok(accounts.every((r) => r.select && r.input?.external_id === 'E'))
})

test('CSV 回执区分本地跳过、服务端跳过、失败及成功', () => {
  const batch = {
    id: 'batch',
    state: 'preview',
    version: 1,
    rows: [
      { row_no: 1, state: 'ready' },
      { row_no: 2, state: 'duplicate' },
      { row_no: 4, state: 'ready' },
    ],
  }
  const result = importResult(
    batch,
    {
      ...batch,
      state: 'partial',
      rows: [
        { row_no: 1, state: 'posted' },
        { row_no: 2, state: 'duplicate' },
        { row_no: 4, state: 'invalid', message: '退款超过可退上限' },
      ],
    },
    4,
  )
  assert.equal(result.partial, true)
  assert.equal(result.message, '部分导入：成功 1 条，跳过 2 条，失败 1 条')
  assert.deepEqual(result.failures, ['第 4 行：退款超过可退上限'])
})
