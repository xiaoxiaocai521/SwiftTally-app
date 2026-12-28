import test from 'node:test'
import assert from 'node:assert/strict'
import { annualRange, collectAnnualMemory } from '../lib/annual-memories'
import type { MemoryDate } from '../lib/annual-memories'
function date(id: string, day: string, done: boolean, wish: boolean, place: string, version = 1): MemoryDate {
  return {
    id,
    kind: 'date',
    version,
    author_id: 'synthetic',
    likes: [],
    entries: [{ id: 'unused', occurred_at: day, amount_minor: 99999, net_minor: 90000 }],
    data: { day, done, wish, place, title: id, memory: done ? '回忆' : '', budget_minor: 123456, note: '' },
  }
}
test('year bounds are exclusive on report end; ongoing year ends tomorrow', () => {
  assert.deepEqual(annualRange('2025', '2026-12-28'), {
    from: '2025-01-01',
    to: '2026-01-01',
    through: '2025-12-31',
  })
  assert.deepEqual(annualRange('2026', '2026-12-28'), {
    from: '2026-01-01',
    to: '2026-12-29',
    through: '2026-12-28',
  })
  assert.throws(() => annualRange('2027', '2026-12-28'))
})
test('annual recap deduplicates rows, distinct completed places, actual ledger spend not planned or linked amounts', () => {
  const d = collectAnnualMemory(
    '2026',
    '2026-12-28',
    [
      date('a', '2026-01-01', true, true, ' 上海 '),
      date('a', '2026-01-01', true, true, '上海', 2),
      date('b', '2026-02-01', true, false, '上海'),
      date('c', '2026-03-01', true, true, ''),
      date('pending', '2026-04-01', false, true, '杭州'),
      date('future', '2026-12-30', true, true, '南京'),
      date('old', '2025-10-01', true, true, '北京'),
      date('undated', '', false, true, '未去过'),
    ],
    { net_expense_minor: '-2600' },
  )
  assert.deepEqual(
    d.finished.map((r) => r.id),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(
    d.wishes.map((r) => r.id),
    ['a', 'c'],
  )
  assert.deepEqual(d.places, ['上海'])
  assert.equal(d.memoryCount, 3)
  assert.equal(d.upcoming, 1)
  assert.equal(d.netExpense, -2600)
})
test('empty years preserve zero net expense and reject unsafe integer totals', () => {
  const d = collectAnnualMemory('2025', '2026-12-28', [], { net_expense_minor: 0 })
  assert.equal(d.finished.length, 0)
  assert.equal(d.netExpense, 0)
  assert.throws(() =>
    collectAnnualMemory('2025', '2026-12-28', [], { net_expense_minor: '9007199254740992' }),
  )
})
