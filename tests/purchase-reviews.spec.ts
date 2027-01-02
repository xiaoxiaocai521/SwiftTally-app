import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { shanghai, shiftDay } from '../lib/ledger'
import { register } from './auth'

test('个人买后回访满 7 天显示，允许跳过和改选，重载保留且余额不变', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 790 })
  await page.goto('/b/personal/insights')
  await register(page)
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id
  const accounts = async () => (await (await page.request.get(base + '/accounts')).json()).items
  const account_id = (await accounts())[0].id
  for (const [days, merchant] of [
    [6, '没有满一周'],
    [7, '山脚下的礼品店'],
    [50, '去年的下午茶'],
  ] as const) {
    const res = await page.request.post(base + '/entries', {
      headers: { 'X-CSRF-Token': session.csrf_token, 'Idempotency-Key': randomUUID() },
      data: {
        kind: 'expense',
        currency: 'CNY',
        amount_minor: 3071,
        account_id,
        merchant,
        new_category: { name: '休闲' },
        occurred_at: shiftDay(shanghai(), -days) + 'T00:15:00+08:00',
      },
    })
    expect(res.status()).toBe(201)
  }
  const start = await accounts()
  await page.getByRole('button', { name: '买后回访', exact: true }).click()
  const sample = page.getByRole('article', { name: '山脚下的礼品店' })
  const other = page.getByRole('article', { name: '去年的下午茶' })
  await expect(sample).toContainText('30.71')
  await expect(page.getByText('没有满一周')).toHaveCount(0)
  await page.getByRole('button', { name: '隐藏金额', exact: true }).click()
  await expect(sample).not.toContainText('30.71')
  await sample.getByRole('button', { name: '值得' }).click()
  await expect(sample).toHaveCount(0)
  await other.getByRole('button', { name: '跳过' }).click()
  await expect(page.getByText('暂时没有待回访的购买')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '最近回访' }).click()
  await expect(other.getByRole('button', { name: '跳过' })).toHaveAttribute('aria-pressed', 'true')
  await expect(sample.getByRole('button', { name: '值得' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('共 1 笔')).toBeVisible()
  await sample.getByRole('button', { name: '后悔' }).click()
  await expect(page.getByText('值得 0 · 一般 0 · 后悔 1')).toBeVisible()
  expect(await accounts()).toEqual(start)
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320)
})
