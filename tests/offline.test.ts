import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import manifest from '../app/manifest'
import { ApiError, type Receipt } from '../lib/api'
import { offlineContent, partition, reconcileEntry } from '../lib/offline'
import type { Item } from '../lib/ledger'

const draft = { key: 'web-' + 'a'.repeat(32), created: Date.now() }
const posted = async (key: string) => {
  assert.equal(key, draft.key)
  return { receipt: { id: 'ent_1' } as Receipt }
}

test('离线只留个人普通收支的必要字段，分区隔离账号和账本', async () => {
  const row: Item = {
    id: 'local',
    time: '2025-01-01T12:20',
    kind: '支出',
    amount: 1750,
    account: '日常钱包',
    title: '餐食',
    category: '餐饮',
    source: '手记',
  }
  const kept = offlineContent(row)
  assert.equal(kept.amount, 1750)
  assert.equal('id' in kept, false)
  assert.equal('source' in kept, false)
  for (const change of [
    { kind: '还款' },
    { goal: 'g' },
    { bill: 'b' },
    { claim: 1 },
    { paid: 0 },
    { share: 0 },
    { origin: 'e' },
    { status: '待发生' },
    { amount: 0 },
    { amount: 0.5 },
    { amount: 1e12 },
    { time: '2099-01-01T11:10' },
    { time: '2025-02-30T10:00' },
    { planner: { id: 'p', version: 1 } },
  ] as Partial<Item>[])
    assert.throws(() => offlineContent({ ...row, ...change }))
  assert.notEqual(await partition('user', 'book'), await partition('other', 'book'))
  assert.notEqual(await partition('user', 'book'), await partition('user', 'other'))
})

test('网络响应中断后按原键查询，只在明确查无此单时重发', async () => {
  let postedCount = 0
  const post = async (key: string) => {
    postedCount++
    return posted(key)
  }
  const missing = async () => {
    throw new ApiError(404, { code: 'NOT_VISIBLE', message: '请求记录不存在', request_id: '' })
  }
  await reconcileEntry('b', draft, missing, post)
  const recovered = await reconcileEntry(
    'b',
    draft,
    async (book, key) => {
      assert.equal(key, draft.key)
      return {
        operation_id: 'POST /api/v1/books/' + book + '/entries',
        state: 'succeeded',
        resource_id: 'ent_1',
      }
    },
    post,
  )
  assert.match(recovered, /没有重复提交/)
  for (const invalid of ['null', 'false', '{}']) {
    await assert.rejects(reconcileEntry('b', draft, async () => JSON.parse(invalid), post))
  }
  await assert.rejects(
    reconcileEntry('b', draft, async () => ({ operation_id: 'other', state: 'processing' }), post),
  )
  await assert.rejects(
    reconcileEntry(
      'b',
      draft,
      async () => ({ operation_id: 'other', state: 'succeeded', resource_id: 'other' }),
      post,
    ),
  )
  await assert.rejects(
    reconcileEntry(
      'b',
      draft,
      async () => {
        throw Error('network')
      },
      post,
    ),
  )
  await assert.rejects(reconcileEntry('b', { ...draft, created: 0 }, missing, post), /30 天/)
  assert.equal(postedCount, 1)
})

test('桌面直开记账，离线壳只接管白名单导航与自身静态资源', async () => {
  const m = manifest()
  assert.equal(m.start_url, '/b/personal/new')
  assert.equal(m.display, 'standalone')
  for (const icon of m.icons ?? []) {
    const bytes = readFileSync('public' + icon.src)
    assert.equal(icon.sizes, bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20))
  }
  type FetchEvent = {
    request: { method: string; url: string; mode: string }
    respondWith: (x: Promise<unknown>) => void
  }
  let handler: (event: FetchEvent) => void
  const origin = 'https://ledger.local'
  const hits: string[] = []
  const self = {
    location: { origin },
    addEventListener: (type: string, listener: typeof handler) => {
      if (type === 'fetch') handler = listener
    },
  }
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    URL,
    self,
    caches: {
      match: async (path: string) => {
        hits.push(path)
        return 'public-shell'
      },
    },
    fetch: async () => {
      throw Error('offline')
    },
  })
  const dispatch = (method: string, url: string, mode = 'navigate') => {
    let pending: Promise<unknown> | undefined
    handler({
      request: { method, url: new URL(url, origin).href, mode },
      respondWith: (p) => {
        pending = p
      },
    })
    return pending
  }
  for (const url of [
    '/api/v1/session',
    '/api/v1/books/b/entries',
    '/storage/private',
    '/mcp',
    '/internal/v1',
    'https://other.local/',
  ]) {
    assert.equal(dispatch('GET', url), undefined)
  }
  assert.equal(dispatch('POST', '/b/personal/new'), undefined)
  assert.equal(dispatch('GET', '/b/personal?_rsc=1', 'cors'), undefined)
  assert.deepEqual(hits, [])
  assert.equal(await dispatch('GET', m.start_url!), 'public-shell')
  assert.deepEqual(hits, ['/offline.html'])
})
