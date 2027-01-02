import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { monthOf, monthShift, shanghai } from '../lib/ledger'
import { register } from './auth'

test('跨月搜索原单与退款，可就地查看关联，并在 320 宽按日期、类型与金额过滤', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.goto('/b/personal/entries')
  await register(page)
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id
  const account_id = (await (await page.request.get(base + '/accounts')).json()).items[0].id
  const post = async (path: string, data: object, version?: string) => {
    const response = await page.request.post(base + path, {
      data,
      headers: {
        'Idempotency-Key': randomUUID(),
        'X-CSRF-Token': session.csrf_token,
        ...(version ? { 'If-Match': version } : {}),
      },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
    return response.json()
  }
  const month = monthOf(shanghai())
  const prev = monthShift(month, -1)
  const expense = await post('/entries', {
    kind: 'expense',
    currency: 'CNY',
    amount_minor: 5000,
    account_id,
    new_category: { name: '餐饮' },
    merchant: '海边咖啡 50%',
    occurred_at: prev + '-01T00:00:00+08:00',
  })
  await post(
    '/entries/' + expense.id + '/refunds',
    {
      amount_minor: 1300,
      currency: 'CNY',
      account_id,
      note: '退回甜点款',
      occurred_at: month + '-01T00:00:00+08:00',
    },
    '"1"',
  )
  await page.reload()
  const rows = page.locator('.entry')
  await expect(rows).toHaveCount(1)
  const requests: URLSearchParams[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (r.method() === 'GET' && u.pathname === base + '/entries' && !u.searchParams.has('changed_after'))
      requests.push(u.searchParams)
  })
  await page.getByRole('button', { name: '近三个月', exact: true }).click()
  await page.getByLabel('搜索流水').fill('海边咖啡 50%')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('退款')
  await expect(page.getByText(/共 2 笔/)).toContainText('37.00')
  await rows.first().click()
  const dialog = page.getByRole('dialog', { name: '流水详情' })
  await dialog.getByRole('button', { name: /关联 · 海边咖啡/ }).click()
  await expect(dialog).toContainText('剩余可退')
  await expect(dialog).toContainText('37.00')
  await page.keyboard.press('Escape')
  await expect(rows).toHaveCount(2)
  expect(
    requests.some((q) => q.get('q') === '海边咖啡 50%' && q.get('from') === monthShift(month, -2) + '-01'),
  ).toBeTruthy()
  expect(
    requests.every((q) => q.has('related_to') || (q.has('from') && q.has('to') && q.get('limit') === '50')),
  ).toBeTruthy()
  await page.getByRole('button', { name: '筛选', exact: true }).click()
  await page.getByLabel('按金额降序').check()
  await expect(rows.first()).toContainText('海边咖啡')
  await page.getByLabel('最低金额').fill('20.00')
  await expect(rows).toHaveCount(1)
  await page.getByLabel('最高金额').fill('10')
  await expect(page.getByRole('alert').filter({ hasText: '最低金额不能高于最高金额' })).toBeVisible()
  await page.getByRole('button', { name: '清除条件', exact: true }).click()
  await page.getByRole('combobox', { name: '全部类型' }).selectOption({ label: '退款' })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('13.00')
  await page.getByRole('button', { name: '隐藏金额', exact: true }).click()
  await expect(rows).not.toContainText('13.00')
  await expect(page.getByRole('button', { name: '导出本页' })).toBeDisabled()
  await page.getByRole('button', { name: '显示金额', exact: true }).click()
  await page.getByRole('button', { name: '清除条件', exact: true }).click()
  await page.getByRole('button', { name: '自定义', exact: true }).click()
  await page.getByRole('button', { name: '结束日期（含）' }).click()
  const picker = page.getByRole('dialog', { name: '结束日期（含）' })
  await picker.getByRole('button', { name: '上个月', exact: true }).click()
  await picker.locator('[data-date="' + prev + '-01"]').click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('海边咖啡')
  expect(requests.some((q) => q.get('to') === prev + '-02')).toBeTruthy()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320)
  await page.getByRole('button', { name: '本月', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('13.00')
})

test('万笔历史搜索只按需取当前页，翻页、清空、失败重试不串页', async ({ page }) => {
  const month = monthOf(shanghai())
  const fetched: string[] = []
  let retry = true
  await page.route('**/entries?*', async (route) => {
    const q = new URL(route.request().url()).searchParams
    if (q.get('from') !== monthShift(month, -2) + '-01') return route.continue()
    const start = Number(q.get('cursor') || 0)
    const limit = Number(q.get('limit'))
    const filter = q.get('q') || ''
    fetched.push([filter, start, limit].join(':'))
    if (filter === '重试查询' && retry) {
      retry = false
      return route.fulfill({ status: 503, json: { code: 'TEMPORARY', message: '暂时无法查询' } })
    }
    const count = filter ? 1 : 10001
    const items = Array.from({ length: Math.min(limit, count - start) }, (_, i) => ({
      id: 'entry_' + (start + i),
      status: 'posted',
      version: 1,
      kind: 'expense',
      data: {
        amount_minor: 100,
        merchant: filter || '第' + (start + i) + '笔',
        occurred_at: month + '-01T00:00:00+08:00',
      },
    }))
    return route.fulfill({
      json: { items, next_cursor: start + limit < count ? String(start + limit) : undefined },
    })
  })
  await page.goto('/b/personal/entries')
  await register(page)
  await page.getByRole('button', { name: '近三个月' }).click()
  const rows = page.locator('.entry')
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText('第0笔')
  expect(fetched).toEqual([':0:50'])
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(rows.first()).toContainText('第50笔')
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(rows.first()).toContainText('第0笔')
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(rows.first()).toContainText('第50笔')
  await page.getByLabel('搜索流水').fill('重试查询')
  await expect(page.getByText('暂时无法查询')).toBeVisible()
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('重试查询')
  expect(fetched).toEqual([':0:50', ':50:50', ':0:50', ':50:50', '重试查询:0:50', '重试查询:0:50'])
})
