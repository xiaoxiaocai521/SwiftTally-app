import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catStyle, type CatRoom } from '../lib/cat-home'

test('重新布置小屋只回传昵称和摆件，不携带只读奖励或其他上下文', () => {
  const state: CatRoom = {
    name: '  花卷 ',
    mat: 'mint',
    collar: 'bow',
    furniture: 'lamp',
    time_of_day: 'night',
    fish: 4,
    fish_today: true,
    has_window: true,
    version: 8,
  }
  assert.deepEqual(catStyle(state), { name: '花卷', mat: 'mint', collar: 'bow', furniture: 'lamp' })
  assert.equal(state.name, '  花卷 ')
})
