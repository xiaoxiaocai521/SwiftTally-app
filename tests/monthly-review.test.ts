import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actualMinor, categoryReview, reviewPeriods } from '../lib/monthly-review'
import type { Report } from '../lib/api'

test('月报完整区间和未完成月份对照区间使用右开日期，跨年不丢最后一日', () => {
  assert.deepEqual(reviewPeriods('2026-12', '2027-01-05'), {
    provisional: false,
    current: { from: '2026-12-01', to: '2027-01-01' },
    previous: { from: '2026-11-01', to: '2026-12-01' },
  })
  assert.deepEqual(reviewPeriods('2027-03', '2027-03-31'), {
    provisional: true,
    current: { from: '2027-03-01', to: '2027-04-01' },
    previous: { from: '2027-02-01', to: '2027-03-01' },
  })
  assert.equal(reviewPeriods('2027-01', '2027-01-05').previous.to, '2026-12-06')
})

function report(groups: Array<[string, string, number]>): Report {
  return {
    from: '',
    to: '',
    group_by: 'category',
    net_expense_minor: 0,
    income_minor: 0,
    report_id: '',
    groups: groups.map(([key, label, net_expense_minor]) => ({
      key,
      label,
      net_expense_minor,
      filter: { group_by: 'category', key },
    })),
  }
}
test('按分类 ID 比较整数分，保留退款负值、无分类及仅上期存在的分类', () => {
  const rows = categoryReview(
    report([
      ['a', '餐饮', 2600],
      ['b', '旅行', -800],
      ['', '未分类', 500],
    ]),
    report([
      ['a', '餐饮', 1000],
      ['c', '日用', 1200],
    ]),
  )
  assert.deepEqual(
    rows.map((r) => [r.key, r.current, r.previous, r.delta]),
    [
      ['a', 2600, 1000, 1600],
      ['', 500, 0, 500],
      ['c', 0, 1200, -1200],
      ['b', -800, 0, -800],
    ],
  )
})
test('临时对账输入支持零与负余额，不接受多余小数位', () => {
  assert.equal(actualMinor('0'), 0)
  assert.equal(actualMinor('-12.34'), -1234)
  assert.equal(actualMinor('12.345'), null)
  assert.equal(actualMinor(''), null)
})
