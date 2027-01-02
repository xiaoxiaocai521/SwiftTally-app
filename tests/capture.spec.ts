import { expect, test } from '@playwright/test'
import { shanghai } from '../lib/ledger'
import { register } from './auth'

test('快捷输入、再记一笔与截图查重都要在编辑器确认才入账', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/b/personal/home')
  await register(page)
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/entries')) writes.push(req.postData() || '')
  })
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: '快捷记账' }).click()
  await dialog.getByLabel('快捷记账').fill('退款 30')
  await dialog.getByRole('button', { name: '核对这笔收支' }).click()
  await expect(dialog).toContainText('需要关联原单')
  await dialog.getByLabel('快捷记账').fill('午餐 28.01')
  await dialog.getByRole('button', { name: '核对这笔收支' }).click()
  await expect(dialog.getByLabel('用途')).toHaveValue('午餐')
  await expect(dialog.getByLabel('金额', { exact: true })).toHaveValue('28.01')
  const account = await dialog.getByLabel('账户', { exact: true }).inputValue()
  await dialog.getByRole('button', { name: '更多信息' }).click()
  await dialog.getByLabel('备注').fill('只属于第一笔')
  expect(writes).toHaveLength(0)
  await dialog.getByRole('button', { name: /保存支出/ }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toHaveLength(1)
  await page.getByRole('button', { name: '快捷记账' }).click()
  await dialog.getByRole('button', { name: /午餐/ }).click()
  await expect(dialog.getByLabel('用途')).toHaveValue('午餐')
  await dialog.getByRole('button', { name: '更多信息' }).click()
  await expect(dialog.getByLabel('备注')).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '截图起草' }).click()
  await dialog.getByText('粘贴付款详情起草').click()
  await dialog.getByLabel('付款详情文字').fill('支付失败\n-28.01')
  await dialog.getByRole('button', { name: '提取支出信息' }).click()
  await expect(dialog).toContainText('请核对状态')
  await dialog
    .getByLabel('付款详情文字')
    .fill(
      '微信支付\n商户名称:春日食堂\n实付:￥28.01\n付款时间 ' +
        shanghai().replace('T', ' ') +
        '\n订单号:123456789123456',
    )
  await dialog.getByRole('button', { name: '提取支出信息' }).click()
  await expect(dialog.getByLabel('商户或用途')).toHaveValue('春日食堂')
  const accept = dialog.getByRole('button', { name: '带入记账页核对' })
  await expect(accept).toBeDisabled()
  await dialog.getByLabel('支出分类').selectOption({ label: '餐饮' })
  await dialog.getByLabel('付款账户').selectOption(account)
  await expect(dialog).toContainText('疑似重复')
  await expect(accept).toBeDisabled()
  await dialog.getByLabel('已核对，仍要起草').check()
  await expect(accept).toBeEnabled()
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1)
  await accept.click()
  await expect(dialog.getByLabel('用途')).toHaveValue('春日食堂')
  await expect(dialog.getByLabel('金额', { exact: true })).toHaveValue('28.01')
  await page.keyboard.press('Escape')
  expect(writes).toHaveLength(1)
  await page.getByRole('button', { name: '隐藏金额' }).first().click()
  await page.getByRole('button', { name: '截图起草' }).click()
  await expect(page.getByText('请先显示金额，再查看或修改原始数字')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('input[type=file][aria-label="选择付款截图"]')).toHaveCount(0)
})

test('付款图片真实运行本机 OCR：从本站加载模型、无图片上传、无自动记账', async ({ page }) => {
  test.setTimeout(75000)
  await page.goto('/b/personal/home')
  await register(page)
  await page.getByRole('button', { name: '截图起草' }).click()
  const dialog = page.getByRole('dialog')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 900
    canvas.height = 580
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.textAlign = 'center'
    ctx.fillStyle = 'black'
    ctx.font = '52px "Microsoft YaHei",sans-serif'
    ctx.fillText('春日咖啡店', 450, 125)
    ctx.font = '80px Arial'
    ctx.fillText('128.35', 450, 290)
    ctx.font = '48px Arial'
    ctx.fillText('2024-02-18 09:08', 450, 450)
    return canvas.toDataURL().split(',')[1]
  })
  const origin = new URL(page.url()).origin
  const outbound: string[] = []
  const assets: string[] = []
  page.context().on('request', (r) => {
    const u = new URL(r.url())
    if (!/^https?:$/.test(u.protocol)) return
    if (u.origin !== origin || r.method() !== 'GET') outbound.push(r.method() + ' ' + u.pathname)
    if (u.pathname.startsWith('/ocr-v6/')) assets.push(u.pathname)
  })
  await dialog.getByLabel('选择付款截图').setInputFiles({
    name: 'sample.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  await expect(dialog.getByText(/校对识别原文|未能识别|等待识别超时/)).toBeVisible({ timeout: 52000 })
  await expect(dialog.getByText('校对识别原文')).toBeVisible()
  await dialog.getByText('校对识别原文').click()
  await expect(dialog.getByLabel('付款详情文字')).toHaveValue(/128\s*[.]\s*35/)
  await expect(dialog.getByLabel('实付金额（元）')).toHaveValue('128.35')
  await expect(dialog.getByRole('button', { name: '带入记账页核对' })).toBeDisabled()
  expect(assets).toContain('/ocr-v6/worker.min.js')
  expect(assets).toContain('/ocr-v6/chi_sim.traineddata.gz')
  expect(outbound).toEqual([])
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('128.35')
})
