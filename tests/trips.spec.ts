import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { register } from './auth'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function create(page: Page) {
  await button(page, '新建旅行').click()
  await page.getByLabel('旅行名称').fill('厦门两日')
  await page.getByLabel('出发日期').fill('2025-01-30')
  await page.getByLabel('返程日期').fill('2025-01-31')
  await page.getByLabel('旅行预算（元）').fill('200')
  await button(page, '添加一站').click()
  await page.getByLabel('第 1 站行程').fill('海边散步')
  await button(page, '保存旅行').click()
  await expect(page.getByRole('heading', { name: '厦门两日' })).toBeVisible()
}

test('320 宽：跨月退款、主动添加照片、金额遮罩、解绑和删除不改流水', async ({ page }) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/b/personal/trips')
  await register(page)
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id
  const account_id = (await (await page.request.get(base + '/accounts')).json()).items[0].id
  async function post(path: string, data: object, version?: number) {
    const response = await page.request.post(base + path, {
      data,
      headers: {
        'Idempotency-Key': randomUUID(),
        'X-CSRF-Token': session.csrf_token,
        ...(version ? { 'If-Match': '"' + version + '"' } : {}),
      },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
    return response.json()
  }
  const expense = await post('/entries', {
    kind: 'expense',
    amount_minor: 8000,
    account_id,
    new_category: { name: '渡船' },
    merchant: '鼓浪屿船票',
    note: '不应出现在旅行',
    occurred_at: '2025-01-31T23:59:00+08:00',
  })
  await post(
    '/entries/' + expense.id + '/refunds',
    { account_id, amount_minor: 1234, occurred_at: '2025-02-03T11:00:00+08:00' },
    1,
  )
  await page.goto('/b/personal/trips')
  await create(page)
  await button(page, '关联已有支出').click()
  const picker = page.getByRole('dialog', { name: '关联已有支出' })
  await expect(picker).toContainText('鼓浪屿船票')
  await expect(picker).not.toContainText('不应出现在旅行')
  await button(page, '关联').click()
  const board = page.locator('.trips')
  await expect(board.locator('.trip-net')).toHaveText('¥67.66')
  await expect(board).toContainText('2025-02-03 · 退款 ¥12.34')
  await expect(board).toContainText('剩余 ¥132.34')
  await expect(board).toContainText('海边散步')
  await button(page, '添加照片').click()
  const pixel = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 512
    canvas.getContext('2d')!.fillRect(0, 0, 32, 32)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page
    .getByLabel('选择照片')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') })
  await expect(page.getByAltText('待添加的旅行照片')).toBeVisible()
  await button(page, '确认添加').click()
  const photo = page.getByAltText('旅行照片 1')
  await photo.scrollIntoViewIfNeeded()
  await expect.poll(() => photo.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(768)
  await page.reload()
  await expect(board.locator('.trip-net')).toHaveText('¥67.66')
  await expect(photo).toBeVisible()
  await button(page, '隐藏金额').click()
  await expect(board).not.toContainText('67.66')
  await expect(board).not.toContainText('200.00')
  await expect(board).not.toContainText('12.34')
  await expect(photo).toHaveCount(0)
  await button(page, '显示金额').click()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320)
  await photo.click()
  await button(page, '移除这张照片').click()
  await expect(photo).toHaveCount(0)
  await button(page, '解除关联').click()
  await button(page, '确认解除关联').click()
  await expect(board.locator('.trip-net')).toHaveText('¥0.00')
  await button(page, '删除旅行').click()
  await button(page, '确认删除旅行').click()
  await expect(board).toContainText('下一站，想去哪')
  const entries = await (await page.request.get(base + '/entries')).json()
  expect(entries.items).toHaveLength(2)
  expect(entries.items.map((item: { id: string }) => item.id)).toContain(expense.id)
})

test('旅行被另一端更改时保留未提交输入，不覆盖较新版本', async ({ page }) => {
  await page.goto('/b/personal/trips')
  await register(page)
  await create(page)
  await button(page, '编辑旅行').click()
  await page.getByLabel('旅行名称').fill('厦门三日')
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id + '/trips'
  const trip = (await (await page.request.get(base)).json()).items[0]
  const response = await page.request.put(base + '/' + trip.id, {
    headers: {
      'Idempotency-Key': randomUUID(),
      'X-CSRF-Token': session.csrf_token,
      'If-Match': '"' + trip.version + '"',
    },
    data: {
      title: '厦门看海',
      start_day: trip.start_day,
      end_day: trip.end_day,
      budget_minor: 12000,
      itinerary: [],
    },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  await button(page, '保存旅行').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('旅行已更新')
  await expect(page.getByLabel('旅行名称')).toHaveValue('厦门三日')
  await button(page, '放弃本次修改，重新查看').click()
  await expect(page.getByRole('heading', { name: '厦门看海' })).toBeVisible()
})
