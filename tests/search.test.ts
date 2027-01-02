import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monthWindow, searchQuery } from '../lib/search'

const options = {
  from: '2024-02-29',
  through: '2024-02-29',
  keyword: '  午餐 %_  ',
  category: '聚餐',
  kind: '退款',
  account: '日常钱包',
  source: 'CSV',
  min: '0',
  max: '19.99',
  sort: true,
}
const accounts = { 日常钱包: 'wallet' }

test('跨月查询用账本日历起止，闰年与跨年不多算一天', () => {
  assert.deepEqual(monthWindow('2024-02', 1), { from: '2024-02-01', through: '2024-02-29' })
  assert.deepEqual(monthWindow('2027-01', 3), { from: '2026-11-01', through: '2027-01-31' })
  assert.deepEqual(searchQuery(options, accounts), {
    from: '2024-02-29',
    to: '2024-03-01',
    q: '午餐 %_',
    category_name: '聚餐',
    kind: 'refund',
    account_id: 'wallet',
    source: 'import',
    min_minor: 0,
    max_minor: 1999,
    sort: 'amount_desc',
    limit: 50,
  })
})

test('错误筛选不能静默扩大查询范围', () => {
  for (const change of [
    { through: '2024-02-28' },
    { through: '2024-02-30' },
    { min: '20' },
    { max: '0.001' },
    { account: '其他账户' },
    { kind: '未知类型' },
    { source: '未知来源' },
    { keyword: '猫'.repeat(129) },
  ]) {
    assert.equal(typeof searchQuery({ ...options, ...change }, accounts), 'string')
  }
})
