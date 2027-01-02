import { activeGrant, keepDraft } from './offline-store.mjs'

const form = document.querySelector('form')
const button = form.querySelector('button')
const result = document.getElementById('result')
const time = document.getElementById('time')
const note = document.getElementById('note')
const shanghai = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16)
let binding
let saving = false

async function prepare() {
  try {
    binding = await activeGrant()
    if (!binding) {
      note.textContent = '暂时无法连接。请联网登录，在设置中开启「本设备允许离线」后再使用。'
      return
    }
    note.textContent = '仅限本机上次登录的个人账本。请在自己的设备上填写，联网后登录原账号，核对账户和分类。'
    time.value = shanghai()
    form.hidden = false
  } catch {
    note.textContent = '本机存储不可用，请联网后再记账。'
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (saving || !binding) return
  saving = button.disabled = true
  result.removeAttribute('data-error')
  result.textContent = ''
  try {
    const input = document.getElementById('amount').value.trim()
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(input)) throw Error('金额最多保留两位小数')
    const [yuan, fen = ''] = input.split('.')
    const amount = Number(yuan) * 100 + Number(fen.padEnd(2, '0'))
    if (!amount) throw Error('请输入大于零的金额')
    if (!time.value || time.value > shanghai()) throw Error('请填写已发生的收支时间')
    const content = {
      kind: document.getElementById('kind').value,
      amount,
      time: time.value,
      title: document.getElementById('title').value.trim(),
    }
    await keepDraft(binding, 'web-' + crypto.randomUUID().replaceAll('-', ''), content)
    form.reset()
    time.value = shanghai()
    result.textContent = '已保存到本机，尚未入账。你可以继续记一笔。'
  } catch (e) {
    result.setAttribute('data-error', '')
    result.textContent = (e instanceof DOMException ? '本机存储不可用' : e.message) + '，请保留本页并重试。'
  } finally {
    saving = button.disabled = false
  }
})

void prepare()
