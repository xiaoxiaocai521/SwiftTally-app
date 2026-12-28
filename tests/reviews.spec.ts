import { test, expect, type Page } from '@playwright/test'
import { register } from './auth'
import { readFile } from 'node:fs/promises'
import { monthOf, monthShift, shanghai } from '../lib/ledger'

const click = async (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const fill = async (page: Page, name: string, value: string) =>
  page.getByLabel(name, { exact: true }).fill(value)

test('个人月报：默认上月，切换本月后汇总实际支出与分类，不写入账本', async ({ page }) => {
  test.setTimeout(60000)
  await page.goto('/')
  await register(page)
  const sess = await (await page.request.get('/api/v1/session')).json()
  const book = '/api/v1/books/' + sess.default_book_id
  const month = monthOf(shanghai())
  const accounts = await (await page.request.get(book + '/accounts')).json()
  const categories = await (await page.request.get(book + '/categories?direction=expense')).json()
  const cats = categories.items.find((x: { name: string }) => x.name === '餐饮')
  const response = await page.request.post(book + '/entries', {
    headers: { 'Idempotency-Key': 'monthly-smoke-' + Date.now(), 'X-CSRF-Token': sess.csrf_token },
    data: {
      kind: 'expense',
      currency: 'CNY',
      amount_minor: 2600,
      account_id: accounts.items[0].id,
      category_id: cats.id,
      occurred_at: new Date().toISOString(),
    },
  })
  expect(response.status()).toBe(201)
  const prior = await page.request.post(book + '/entries', {
    headers: { 'Idempotency-Key': 'monthly-prior-' + Date.now(), 'X-CSRF-Token': sess.csrf_token },
    data: {
      kind: 'expense',
      currency: 'CNY',
      amount_minor: 1000,
      account_id: accounts.items[0].id,
      category_id: cats.id,
      occurred_at: monthShift(month, -1) + '-01T12:00:00+08:00',
    },
  })
  expect(prior.status()).toBe(201)
  await page.reload()
  await page.locator('.planShortcuts .reportShortcut').click()
  await expect(page.getByRole('heading', { name: '月末财务复盘' })).toBeVisible()
  await expect(page.getByLabel('复盘月份')).toHaveValue(monthShift(month, -1))
  await expect(page.locator('main')).toContainText('10.00')
  await page.getByLabel('复盘月份').fill(month)
  await expect(page.getByRole('heading', { name: '本期收支' })).toBeVisible()
  const display = page.getByRole('button', { name: '显示金额', exact: true }).first()
  if (await display.isVisible()) await display.click()
  await expect(page.getByRole('heading', { name: '钱花在哪了' })).toBeVisible()
  await expect(page.locator('main')).toContainText('26.00')
  await expect(page.locator('main')).toContainText('餐饮')
  await expect(page.locator('main')).toContainText('16.00')
  await click(page, '隐藏金额')
  await expect(page.locator('main')).not.toContainText('26.00')
  const rows = await (await page.request.get(book + '/entries')).json()
  expect(rows.items).toHaveLength(2)
  await page.setViewportSize({ width: 320, height: 700 })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
})

test('情侣回忆册：共同已完成约会、回忆、地点、净支出和本地 PNG 导出', async ({ page: a, browser }) => {
  test.setTimeout(90000)
  const b = await browser.newPage()
  try {
    await a.goto('/b/personal/together')
    await register(a, undefined, '栗子')
    await click(a, '新建情侣本')
    await click(a, '创建并生成邀请码')
    const code = await a.getByTestId('invite-code').innerText()
    await b.goto('/b/personal/together')
    await register(b, undefined, '团团')
    await b.getByRole('button', { name: /用邀请码加入/ }).click()
    await fill(b, '邀请码', code)
    await click(b, '核对邀请码')
    await click(b, '确认加入')
    await expect(b.getByRole('heading', { name: '消息中心' })).toBeVisible()
    await a.goto('/inbox')
    await click(a, '同意')
    await expect(a.getByText('已同意', { exact: true })).toBeVisible()
    await a.goto('/b/pair/calendar')
    await click(a, '新增计划')
    await fill(a, '计划名称', '一起看晚霞')
    await fill(a, '预算（元）', '100')
    await fill(a, '地点（选填）', '江边公园')
    await click(a, '保存计划')
    await click(a, '记支出')
    await fill(a, '金额', '26')
    await a.getByRole('button', { name: /核对共同支出/ }).click()
    await click(a, '确认记入情侣本')
    await expect(a.locator('.dateCard')).toContainText('已花 ¥26')
    await click(a, '标记完成')
    await fill(a, '共同回忆（选填）', '金色晚霞很好看。')
    await click(a, '完成并保存')
    await a.goto('/b/pair/wishes')
    await click(a, '新增心愿')
    await fill(a, '心愿名称', '一起看日出')
    await fill(a, '预算（元）', '128')
    await click(a, '保存心愿')
    await b.goto('/b/pair/wishes')
    await click(b, '我也想去')
    await expect(b.locator('.wishVote')).toContainText('都想去')
    await click(b, '安排约会')
    await click(b, '加入情侣日历')
    await b
      .locator('.dateCard')
      .filter({ hasText: '一起看日出' })
      .getByRole('button', { name: '标记完成' })
      .click()
    await click(b, '完成并保存')
    await a.goto('/b/pair/together')
    await a.locator('.planShortcuts .reportShortcut').click()
    await expect(a.getByRole('heading', { name: '情侣年度回忆册' })).toBeVisible()
    await expect(a.locator('main')).toContainText('一起看晚霞')
    await expect(a.locator('main')).toContainText('江边公园')
    await expect(a.locator('main')).toContainText('金色晚霞很好看')
    await expect(a.locator('main')).toContainText('26.00')
    await expect(a.locator('main')).toContainText('一起看日出')
    const moneyChoice = a.getByLabel('在卡片中显示共同净支出')
    await expect(moneyChoice).not.toBeChecked()
    await moneyChoice.check()
    await click(a, '隐藏金额')
    await expect(moneyChoice).not.toBeChecked()
    await expect(moneyChoice).toBeDisabled()
    await expect(a.locator('main')).not.toContainText('26.00')
    await click(a, '显示金额')
    await expect(moneyChoice).not.toBeChecked()
    const downloadPromise = a.waitForEvent('download')
    await click(a, '下载分享卡片 PNG')
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.png$/)
    expect(await download.failure()).toBeNull()
    const png = await readFile((await download.path())!)
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(1080)
    const photo = await a.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#f8a'
      ctx.fillRect(0, 0, 64, 64)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    await a.getByLabel('添加一张本地纪念照片（可选）').check()
    await a.locator('input[type=file]').setInputFiles({
      name: 'synthetic.png',
      mimeType: 'image/png',
      buffer: Buffer.from(photo, 'base64'),
    })
    const photoDownload = a.waitForEvent('download')
    await click(a, '下载分享卡片 PNG')
    const photoPng = await readFile((await (await photoDownload).path())!)
    expect(photoPng.readUInt32BE(20)).toBe(1540)
    await b.goto('/b/pair/annual-memories')
    await expect(b.locator('main')).toContainText('一起看晚霞')
    await b.setViewportSize({ width: 320, height: 700 })
    expect(
      await b.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0)
  } finally {
    await b.close()
  }
})
