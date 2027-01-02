// 供主应用和不依赖 Next.js 的离线页共用。设备授权按账号＋个人账本分区。
// 不存登录凭据。非导出密钥和密文同在浏览器内，不防能执行同源脚本的攻击者。
const encoder = new TextEncoder()
const name = 'swift-offline-v1'
const changed = 'swift:offline-drafts'

function getDB() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1)
    open.onupgradeneeded = () => {
      const db = open.result
      db.createObjectStore('device')
      const items = db.createObjectStore('items', { keyPath: 'serial', autoIncrement: true })
      items.createIndex('byOwner', 'owner')
      items.createIndex('byKey', 'key', { unique: true })
    }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// 只有 oncomplete 表示写入成功。事务期间只等待同一事务内的 IDB 请求，不等待网络或加密。
async function withStore(mode, run) {
  const db = await getDB()
  try {
    const tx = db.transaction(['device', 'items'], mode)
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || Error('本机存储操作被取消'))
    })
    try {
      const result = await run(tx.objectStore('device'), tx.objectStore('items'))
      await done
      return result
    } catch (error) {
      try {
        tx.abort()
      } catch {}
      await done.catch(() => {})
      throw error
    }
  } finally {
    db.close()
  }
}

export async function partition(userId, bookId) {
  if (!userId || !bookId) throw Error('请登录原账号使用离线草稿')
  const input = encoder.encode(JSON.stringify([userId, bookId]))
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function signal() {
  window.dispatchEvent(new Event(changed))
  // 跨标签页通知失败不能让已经提交的本机写入被误报为失败。
  try {
    const channel = new BroadcastChannel(changed)
    channel.postMessage('changed')
    channel.close()
  } catch {}
}

export function subscribe(callback) {
  window.addEventListener(changed, callback)
  let channel
  try {
    channel = new BroadcastChannel(changed)
    channel.onmessage = callback
  } catch {}
  window.addEventListener('focus', callback)
  return () => {
    window.removeEventListener(changed, callback)
    window.removeEventListener('focus', callback)
    channel?.close()
  }
}

// 登录后绑定当前设备，未开通的账号也必须解除旧绑定。绝不在冷启动页显示历史信息。
export async function activateOwner(owner) {
  await withStore('readwrite', async (device) => {
    const profile = await request(device.get(owner))
    if (profile) await request(device.put(owner, 'active'))
    else await request(device.delete('active'))
  })
}

export async function enableOwner(owner) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await withStore('readwrite', async (device) => {
    if (!(await request(device.get(owner)))) {
      await request(device.add({ key, revision: crypto.randomUUID() }, owner))
    }
    await request(device.put(owner, 'active'))
  })
  signal()
}

export async function localState(owner) {
  return withStore('readonly', async (device, items) => {
    const grant = await request(device.get(owner))
    const count = await request(items.index('byOwner').count(owner))
    return { enabled: !!grant, count }
  })
}

export async function disableOwner(owner, count) {
  await withStore('readwrite', async (device, items) => {
    const keys = await request(items.index('byOwner').getAllKeys(owner))
    if (keys.length !== count) throw Error('本机草稿有变化，请重新确认')
    for (const key of keys) await request(items.delete(key))
    await request(device.delete(owner))
    if (owner === (await request(device.get('active')))) await request(device.delete('active'))
  })
  signal()
}

export async function activeGrant() {
  return withStore('readonly', async (device) => {
    const owner = await request(device.get('active'))
    const grant = owner && (await request(device.get(owner)))
    return grant ? { owner, revision: grant.revision } : null
  })
}

async function requireGrant(device, owner, revision) {
  const grant = await request(device.get(owner))
  if (!grant || owner !== (await request(device.get('active'))) || revision !== grant.revision) {
    throw Error('离线授权已变更，请联网登录原账号后重试')
  }
  return grant
}

function cipher(owner, key, iv) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(owner + ':' + key) }
}

export async function keepDraft(binding, key, content) {
  const { owner, revision } = binding
  const profile = await withStore('readonly', (device) => requireGrant(device, owner, revision))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    cipher(owner, key, iv),
    profile.key,
    encoder.encode(JSON.stringify(content)),
  )
  await withStore('readwrite', async (device, items) => {
    // 防止加密期间发生退出、换号或重新授权。
    await requireGrant(device, owner, revision)
    if (await request(items.index('byKey').get(key))) throw Error('这笔草稿已在本机，请联网后核对')
    if ((await request(items.index('byOwner').count(owner))) >= 100)
      throw Error('本机已有 100 笔草稿，请先联网核对')
    await request(items.add({ owner, key, iv, ciphertext, created: Date.now() }))
  })
  signal()
}

// 只在已登录且明确点击核对后解密最早的一笔。
export async function firstDraft(owner) {
  const data = await withStore('readonly', async (device, items) => {
    const item = await request(items.index('byOwner').get(owner))
    if (!item) return null
    const active = await request(device.get('active'))
    const grant = await request(device.get(owner))
    if (!grant || active !== owner) throw Error('请重新登录原账号核对草稿')
    return { item, grant }
  })
  if (!data) return null
  const { item, grant } = data
  const clear = await crypto.subtle.decrypt(cipher(owner, item.key, item.iv), grant.key, item.ciphertext)
  return { key: item.key, created: item.created, content: JSON.parse(new TextDecoder().decode(clear)) }
}

export async function removeDraft(owner, key) {
  await withStore('readwrite', async (_device, items) => {
    const row = await request(items.index('byKey').get(key))
    if (row?.owner === owner) await request(items.delete(row.serial))
  })
  signal()
}
