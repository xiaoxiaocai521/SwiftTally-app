import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { shanghai } from '../lib/ledger'
import { register } from './auth'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('个人年报：跨年退款、翻页、隐藏金额、逐项预览和同图 PNG 下载', async ({ page }) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/b/personal')
  await register(page)
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id
  const account_id = (await (await page.request.get(base + '/accounts')).json()).items[0].id
  const year = Number(shanghai().slice(0, 4))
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
  const expense = await post('/entries', {
    kind: 'expense',
    currency: 'CNY',
    amount_minor: 9087,
    account_id,
    new_category: { name: '远途车票' },
    note: '上次的私人备注',
    occurred_at: year - 1 + '-12-31T18:30:00+08:00',
  })
  await post(
    '/entries/' + expense.id + '/refunds',
    {
      amount_minor: 3091,
      currency: 'CNY',
      account_id,
      note: '退票备注',
      occurred_at: year + '-01-01T00:00:00+08:00',
    },
    '"1"',
  )
  await page.reload()
  await page
    .getByRole('button', { name: /年度回顾/ })
    .first()
    .click()
  await expect(page).toHaveURL(/\/b\/personal\/yearbook/)
  const region = page.getByRole('region', { name: '年度回顾翻页' })
  await expect(region).toContainText('我的年度手记')
  await region.press('ArrowRight')
  await expect(region).toContainText('¥-30.91')
  await expect(region).not.toContainText('¥90.87')
  await button(page, '上一年').click()
  await expect(region).toContainText(String(year - 1))
  await button(page, '下一页').click()
  await expect(region).toContainText('¥90.87')
  await expect(region).not.toContainText('¥30.91')
  await button(page, '下一页').click()
  await expect(region).toContainText('远途车票')
  await expect(region).not.toContainText('上次的私人备注')
  await button(page, '预览分享长图').click()
  const dialog = page.getByRole('dialog', { name: '预览分享长图' })
  const preview = dialog.getByRole('img', { name: /长图预览/ })
  await expect(preview).not.toHaveAttribute('aria-label', /¥|车票|私人备注/)
  await expect(dialog).not.toContainText('¥90.87')
  await dialog.getByLabel('实际净支出').check()
  await expect(preview).toHaveAttribute('aria-label', /实际净支出 ¥90.87/)
  await expect(preview).not.toHaveAttribute('aria-label', /支出原额|车票|私人备注/)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const link = dialog.getByRole('link', { name: '下载长图 PNG' })
  const png = await link.evaluate(async (el) => {
    const blob = await (await fetch((el as HTMLAnchorElement).href)).blob()
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error)
      reader.onload = () => resolve(String(reader.result))
      reader.readAsDataURL(blob)
    })
  })
  expect(png).toMatch(/^data:image\/png;base64,/)
  const waiting = page.waitForEvent('download')
  await link.click()
  const download = await waiting
  expect(download.suggestedFilename()).toBe('SwiftTally-' + (year - 1) + '.png')
  const bytes = await readFile(await download.path())
  expect(bytes.toString('base64')).toBe(png.split(',')[1])
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(bytes.readUInt32BE(16)).toBe(900)
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(900)
  await button(page, '关闭').click()
  await button(page, '隐藏金额').click()
  await expect(region).toContainText('••••')
  await button(page, '预览分享长图').click()
  await expect(dialog).toContainText('已隐藏金额')
  await expect(dialog.getByLabel('实际净支出')).toHaveCount(0)
  await expect(preview).not.toHaveAttribute('aria-label', /¥/)
  await button(page, '关闭').click()
  await page.getByLabel('回顾年份').selectOption(String(year - 2))
  await expect(page.getByText(year - 2 + ' 年还没有可回顾的记录')).toBeVisible()
  await expect(button(page, '预览分享长图')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('情侣回忆录：无付款也能回顾已完成约会，不把共同回忆和备注带入分享图', async ({ page: a, browser }) => {
  test.setTimeout(60000)
  const b = await browser.newPage({ viewport: { width: 320, height: 680 } })
  try {
    await a.goto('/b/personal/together')
    await register(a)
    await button(a, '新建情侣本').click()
    await button(a, '创建并生成邀请码').click()
    const code = await a.getByTestId('invite-code').innerText()
    await b.goto('/b/personal/together')
    await register(b)
    await b.getByRole('button', { name: /用邀请码加入/ }).click()
    await b.getByLabel('邀请码', { exact: true }).fill(code)
    await button(b, '核对邀请码').click()
    await button(b, '确认加入').click()
    await expect(b.getByRole('heading', { name: '消息中心' })).toBeVisible()
    await a.goto('/inbox')
    await button(a, '同意').click()
    await expect(a.getByText('已同意', { exact: true })).toBeVisible()
    await a.goto('/b/pair/calendar')
    await button(a, '新增计划').click()
    await a.getByLabel('计划名称').fill('看江景')
    await a.getByLabel('计划备注（双方可见）').fill('不应公开的备注')
    await button(a, '保存计划').click()
    await button(a, '标记完成').click()
    await a.getByLabel('共同回忆（选填）').fill('水面上有两只小船。')
    await button(a, '完成并保存').click()
    await expect(a.locator('.dateMemory')).toContainText('水面上有两只小船')
    await b.goto('/b/pair/yearbook')
    await expect(b.getByRole('heading', { name: '情侣回忆录' })).toBeVisible()
    const region = b.getByRole('region', { name: '年度回顾翻页' })
    await expect(region).toContainText('1 次')
    await expect(region).not.toContainText('收支记录')
    await button(b, '下一页').click()
    await expect(region).toContainText('水面上有两只小船')
    await expect(region).not.toContainText('不应公开的备注')
    await button(b, '预览分享长图').click()
    const preview = b.getByRole('img', { name: /长图预览/ })
    await expect(preview).toHaveAttribute('aria-label', /完成约会 1 次/)
    await expect(preview).not.toHaveAttribute('aria-label', /¥|小船|不应公开|看江景/)
    await button(b, '关闭').click()
    await b.goto('/b/personal/yearbook')
    await expect(b.getByText(/年还没有可回顾的记录/)).toBeVisible()
    await expect(b.locator('main')).not.toContainText('小船')
  } finally {
    await b.close()
  }
})
