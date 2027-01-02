import { expect, test, type Page } from '@playwright/test'
import { login, logout, register } from './auth'

async function enroll(page: Page) {
  await page.goto('/settings')
  const user = await register(page)
  const toggle = page.getByRole('checkbox', { name: '本设备允许离线' })
  await expect(toggle).toBeEnabled()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('离线启动已就绪。')).toBeVisible({ timeout: 15000 })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  return user
}

test('PWA 冷启动可起草，联网不会自动提交；响应中断后查原请求不重复记账', async ({ page, context }) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width: 320, height: 700 })
  await enroll(page)
  const manifest = await page.locator('link[rel=manifest]').getAttribute('href')
  const start = (await (await page.request.get(manifest!)).json()).start_url
  expect(start).toBe('/b/personal/new')
  const cache = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((n) => n.startsWith('swift-offline-shell-'))
    return Promise.all(
      names.map(async (n) => (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname)),
    )
  })
  expect(cache.flat().sort()).toEqual([
    '/offline-192.png',
    '/offline-page.mjs',
    '/offline-store.mjs',
    '/offline.css',
    '/offline.html',
  ])
  await context.setOffline(true)
  await page.goto(start)
  await expect(page.getByRole('heading', { name: '先留一笔草稿' })).toBeVisible()
  await page.getByLabel('金额（元）').fill('23.40')
  await page.getByLabel('用途（可选）').fill('离线早餐')
  await page.getByRole('button', { name: '保存离线草稿' }).click()
  await expect(page.getByRole('status')).toContainText('尚未入账')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await context.setOffline(false)
  await page.getByRole('link', { name: '联网后返回个人账本核对' }).click()
  const review = page.getByRole('button', { name: '核对离线草稿' })
  await expect(review).toBeVisible()
  await expect(page.locator('.heroNumber')).toContainText('0.00')
  await review.click()
  const dialog = page.getByRole('dialog', { name: '核对离线草稿' })
  await expect(dialog).toContainText('离线早餐')
  await dialog.getByLabel('入账账户').selectOption({ label: '日常钱包' })
  await dialog.getByLabel('入账分类').fill('餐饮')
  let writes = 0
  await page.route('**/api/v1/books/*/entries', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    writes++
    const result = await route.fetch()
    expect(result.status()).toBe(201)
    await route.abort('failed')
  })
  const confirm = dialog.getByRole('button', { name: '确认这笔入账' })
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('重试会先核对原请求')
  await confirm.click()
  await expect(dialog).toHaveCount(0)
  await expect(review).toHaveCount(0)
  await expect(page.locator('.heroNumber')).toContainText('23.40')
  await page.reload()
  await expect(page.locator('.heroNumber')).toContainText('23.40')
  expect(writes).toBe(1)
})

test('离线普通收支仅归原账号，切换账号不可见，退出需明确放弃', async ({ page, context }) => {
  test.setTimeout(60000)
  const first = await enroll(page)
  await page.goto('/b/personal/new')
  await page.getByLabel('金额', { exact: true }).fill('35')
  await page.getByLabel('用途').fill('私密离线午餐')
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  await page.getByRole('button', { name: /保存支出|保存离线草稿/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText(/1 笔草稿待确认/)).toBeVisible()
  const stored = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const db = indexedDB.open('swift-offline-v1')
        db.onsuccess = () => {
          const items = db.result.transaction('items').objectStore('items').getAll()
          items.onsuccess = () => {
            resolve(JSON.stringify(items.result))
            db.result.close()
          }
          items.onerror = () => reject(items.error)
        }
        db.onerror = () => reject(db.error)
      }),
  )
  expect(stored).toContain('ciphertext')
  expect(stored).not.toContain('私密离线午餐')
  await context.setOffline(false)
  await context.clearCookies()
  await page.goto('/')
  await register(page)
  await expect(page.locator('main')).not.toContainText('私密离线午餐')
  await expect(page.getByRole('button', { name: '核对离线草稿' })).toHaveCount(0)
  await logout(page)
  await login(page, first)
  await expect(page.getByRole('button', { name: '核对离线草稿' })).toBeVisible()
  await page.getByRole('button', { name: '隐藏金额' }).click()
  await expect(page.getByText('请先显示金额，再核对离线草稿。')).toBeVisible()
  await page.getByRole('button', { name: '进入设置' }).click()
  const exit = page.locator('main').getByRole('button', { name: '退出登录' })
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('放弃')
    await dialog.dismiss()
  })
  await exit.click()
  await expect(page.locator('.shell')).toBeVisible()
  page.once('dialog', async (dialog) => {
    await dialog.accept()
  })
  await exit.click()
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  await login(page, first)
  await expect(page.locator('.shell')).toBeVisible()
  await expect(page.getByText(/1 笔草稿待确认/)).toHaveCount(0)
})
