import { request } from './api'

export const catChoices = {
  collar: { none: '不佩戴', bow: '蝴蝶结', bell: '金铃铛' },
  mat: { mint: '薄荷绿', peach: '蜜桃粉', sky: '晴空蓝' },
  furniture: { plant: '小绿植', lamp: '蘑菇灯', books: '故事书' },
} as const

export type CatStyle = {
  name: string
} & {
  [K in keyof typeof catChoices]: keyof (typeof catChoices)[K]
}

export type CatRoom = CatStyle & {
  version: number
  fish: number
  fish_today: boolean
  has_window: boolean
  time_of_day: 'morning' | 'day' | 'night'
}

const home = (bookId: string) => '/books/' + encodeURIComponent(bookId) + '/cat-home'
export const getCatHome = (bookId: string, signal: AbortSignal) =>
  request<CatRoom>('GET', home(bookId), { signal })

export const saveCatHome = (bookId: string, body: CatStyle, version: number, key: string) =>
  request<CatRoom>('PUT', home(bookId), { body, version, key })

// 切勿把奖励、版本或旧账本信息作为可写的装扮传回服务端。
export function catStyle({ name, collar, mat, furniture }: CatStyle): CatStyle {
  return { name: name.trim(), collar, mat, furniture }
}

export const catMoments = {
  morning: {
    pose: '伸了个懒腰',
    replies: ['早呀，蹭一下你的手。', '把爪爪也伸给你。', '今天一起晒晒太阳吧。'],
  },
  day: {
    pose: '坐在软垫上',
    replies: ['喵，给你一个头顶贴贴。', '听，呼噜呼噜……', '这块小垫子，给你留一半。'],
  },
  night: {
    pose: '窝在软垫上睡觉',
    replies: ['睡梦里，也认得你的手。', '尾巴悄悄动了一下。', '晚安，明天见呀。'],
  },
} as const
