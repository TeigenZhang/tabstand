import test from 'node:test'
import assert from 'node:assert/strict'
import { sourcesForSearch, withoutOptIn } from './optInSources'

const OPT_IN = new Set(['yopu'])
const sel = (...ids: string[]) => new Set(ids)

test('新歌名的搜索：有谱么自动去掉', () => {
  const out = sourcesForSearch(sel('yopu', 'jitashe'), OPT_IN, {
    term: '晴天',
    lastTerm: '稻香',
    armed: false,
  })
  assert.deepEqual([...out], ['jitashe'])
})

test('同一首歌重搜：保留手动勾上的有谱么', () => {
  const out = sourcesForSearch(sel('yopu', 'jitashe'), OPT_IN, {
    term: '晴天',
    lastTerm: '晴天',
    armed: false,
  })
  assert.deepEqual([...out].sort(), ['jitashe', 'yopu'])
})

test('先勾有谱么再搜新歌：这次搜索带上它', () => {
  const out = sourcesForSearch(sel('yopu', 'jitashe'), OPT_IN, {
    term: '晴天',
    lastTerm: '稻香',
    armed: true,
  })
  assert.deepEqual([...out].sort(), ['jitashe', 'yopu'])
})

test('入库后（lastTerm 清空）再搜同名歌：也去掉', () => {
  const out = sourcesForSearch(sel('yopu', 'jitashe'), OPT_IN, {
    term: '晴天',
    lastTerm: '',
    armed: false,
  })
  assert.deepEqual([...out], ['jitashe'])
})

test('没有可去的就原样返回同一个 Set', () => {
  const input = sel('jitashe')
  const out = sourcesForSearch(input, OPT_IN, { term: 'a', lastTerm: 'b', armed: false })
  assert.equal(out, input)
})

test('withoutOptIn 只去掉有谱么', () => {
  assert.deepEqual([...withoutOptIn(sel('yopu', 'jitashe'), OPT_IN)], ['jitashe'])
})
