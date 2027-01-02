import { test } from 'node:test'
import assert from 'node:assert/strict'
import { yearAmounts, yearMoney, yearPoster, yearSections, yearFacts, type YearReport } from '../lib/yearbook'
import { drawYearPoster } from '../lib/yearPoster'

const report: YearReport = {
  year: 2025,
  kind: 'pair',
  totals: {
    entries: 5,
    days: 4,
    expense_minor: '12345',
    refund_minor: '500',
    reimbursement_minor: '2100',
    income_minor: '897654',
  },
  months: [
    { month: 1, entries: 3 },
    { month: 2, entries: 2 },
  ],
  categories: [{ name: '隐私分类', amount_minor: '12345' }],
  goal_events: 3,
  reserved_delta_minor: '-34567',
  reached: 1,
  milestones: [{ name: '隐私目标', day: '2025-01-02' }],
  pair: {
    dates: 1,
    wishes: 1,
    memory_count: 1,
    memories: [{ day: '2025-02-14', memory: '我们留下了私人信息 ¥800，不能出现在分享里' }],
  },
}

test('净支出不抵扣收入和预留，跨年回款可为负；年度大额汇总准确到分', () => {
  assert.equal(yearAmounts(report).find((f) => f.id === 'net')?.minor, 9745n)
  const refundOnly = { ...report, totals: { ...report.totals, expense_minor: '0' } }
  assert.equal(yearAmounts(refundOnly).find((f) => f.id === 'net')?.minor, -2600n)
  assert.equal(yearMoney('900719925474099199', false), '¥9,007,199,254,740,991.99')
  assert.equal(yearMoney('-1', false), '¥-0.01')
  assert.equal(yearMoney('900719925474099199', true), '••••')
})

test('无数据不编故事，只有约会或只有目标也可以阅读', () => {
  const blank: YearReport = {
    ...report,
    kind: 'personal',
    categories: [],
    months: [],
    goal_events: 0,
    reserved_delta_minor: '0',
    reached: 0,
    milestones: [],
    pair: null,
    totals: {
      entries: 0,
      days: 0,
      expense_minor: '0',
      income_minor: '0',
      refund_minor: '0',
      reimbursement_minor: '0',
    },
  }
  assert.deepEqual(yearSections(blank), [])
  assert.deepEqual(yearFacts(blank, false), [])
  assert.deepEqual(yearSections({ ...blank, goal_events: 1 }), ['cover', 'goals'])
  const pair: YearReport = { ...blank, kind: 'pair', pair: report.pair }
  assert.deepEqual(yearSections(pair), ['cover', 'memories'])
  assert.deepEqual(yearSections(report), ['cover', 'flows', 'categories', 'goals', 'memories'])
})

test('海报只输出选中的统计，默认无金额，手动勾选也不泄露任何原始文本或账号', () => {
  const input = { ...report, note: '隐私备注', account: '隐私账号', user: '隐私用户' }
  const safe = yearPoster(input, false)
  assert.equal(safe.rows.find((r) => r.label === '完成约会')?.value, '1 次')
  assert.doesNotMatch(JSON.stringify(safe), /隐私|私人信息|¥|12345|34567|2025-02-14/)
  const ids = new Set(['income', 'reserved', 'dates', 'memory', 'account', 'note', 'unknown'])
  const custom = yearPoster(input, false, ids)
  assert.deepEqual(custom.rows, [
    { label: '完成约会', value: '1 次' },
    { label: '收入', value: '¥8,976.54' },
    { label: '目标预留净变化', value: '¥-345.67' },
  ])
  assert.deepEqual(yearPoster(input, true, ids).rows, [{ label: '完成约会', value: '1 次' }])
  assert.deepEqual(yearPoster(input, false, new Set()).rows, [])
  assert.deepEqual(yearPoster(input, true), safe)
})

test('绘图只用预览白名单，长图尺寸随内容变化，金额遮罩下画布不会写入金额', () => {
  const text: string[] = []
  const context = {
    createLinearGradient: () => ({ addColorStop() {} }),
    fillText: (value: string) => text.push(value),
    fillRect() {},
    beginPath() {},
    arc() {},
    fill() {},
    moveTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    lineTo() {},
  }
  const canvas = { getContext: () => context } as unknown as HTMLCanvasElement
  const options = new Set(yearFacts(report, false).map((f) => f.id))
  drawYearPoster(canvas, yearPoster(report, true, options))
  assert.equal(canvas.width, 900)
  assert.ok(canvas.height > canvas.width)
  const h = canvas.height
  assert.doesNotMatch(text.join(' '), /隐私|私人信息|¥/)
  assert.ok(text.includes('我们一起走过的日子'))
  drawYearPoster(canvas, yearPoster(report, false, options))
  assert.ok(text.includes('¥97.45'))
  assert.ok(canvas.height > h)
  assert.doesNotMatch(text.join(' '), /隐私|私人信息/)
})
