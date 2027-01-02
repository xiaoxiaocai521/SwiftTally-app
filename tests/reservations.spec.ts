import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from './auth'

test('放弃后可退出、调低金额或预留，实际余额和收支不变，刷新不重复', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 790 })
  await page.goto('/b/personal/cooling')
  await register(page)
  const session = await (await page.request.get('/api/v1/session')).json()
  const base = '/api/v1/books/' + session.default_book_id
  const get = async (path: string) => (await (await page.request.get(base + path)).json()).items
  const account = (await get('/accounts'))[0]
  const post = async (path: string, data: object, version?: number) => {
    const res = await page.request.post(base + path, {
      data,
      headers: {
        'X-CSRF-Token': session.csrf_token,
        'Idempotency-Key': randomUUID(),
        ...(version ? { 'If-Match': '"' + version + '"' } : {}),
      },
    })
    expect(res.ok(), await res.text()).toBeTruthy()
    return res.json()
  }
  const at = new Date(Date.now() - 60000).toISOString()
  await post(
    '/accounts/' + account.id + '/reconcile',
    { mode: 'baseline', at, actual_minor: 300000 },
    account.version,
  )
  const goal = await post('/goals', { name: '三亚旅行基金', mode: 'saving', target_minor: 500000 })
  await post(
    '/goals/' + goal.id + '/events',
    { type: 'reserve', account_id: account.id, amount_minor: 230000, occurred_at: at },
    1,
  )
  await page.reload()
  const click = async (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('添加想买')
  await page.getByLabel('物品名称').fill('降噪耳机')
  await page.getByLabel('预计价格（元）').fill('699')
  await click('保存到清单')
  await click('放弃')
  await click('确认放弃')
  await expect(page.getByRole('region', { name: '放弃后的选择' })).toContainText('降噪耳机')
  await click('仅放弃购买')
  expect((await get('/accounts'))[0]).toMatchObject({ balance_minor: 300000, free_minor: 70000 })
  await click('已放弃')
  await click('为目标预留')
  const modal = page.getByRole('dialog', { name: '为目标预留' })
  await expect(modal.getByLabel('预留金额（元）')).toHaveValue('699')
  await expect(modal.getByRole('button', { name: '确认预留' })).toBeDisabled()
  await modal.getByLabel('资金账户').selectOption(account.id)
  await modal.getByLabel('预留金额（元）').fill('99.01')
  await expect(modal).toContainText('600.99')
  await modal.getByLabel('预留金额（元）').fill('699')
  for (const value of ['¥1.00', '¥2,999.00', '¥2,001.00']) await expect(modal).toContainText(value)
  expect(await modal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await click('确认预留')
  await expect(modal).toHaveCount(0)
  await expect(page.getByRole('button', { name: '查看已关联的存钱目标' })).toBeVisible()
  await page.reload()
  await click('已放弃')
  await expect(page.getByRole('button', { name: '为目标预留' })).toHaveCount(0)
  expect((await get('/accounts'))[0]).toMatchObject({ balance_minor: 300000, free_minor: 100 })
  expect((await get('/goals'))[0]).toMatchObject({ reserved_minor: 299900 })
  expect(await get('/entries')).toHaveLength(0)
  expect(await get('/goals/' + goal.id + '/events')).toHaveLength(2)
})
