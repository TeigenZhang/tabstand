import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSongSource } from './song-source.mjs'

// ============================================================
// song-source.test.mjs — node --test
//
// This value becomes an href on the song page, and meta.json is a
// plain file anyone can hand-edit. So the tests care about exactly two
// things: a real link survives intact, and anything that isn't one
// becomes null rather than markup.
// ============================================================

test('一条能打开的链接原样留下', () => {
  assert.deepEqual(normalizeSongSource({ site: '有谱么', url: 'https://yopu.co/view/Ab12Cd34' }), {
    site: '有谱么',
    url: 'https://yopu.co/view/Ab12Cd34',
  })
  assert.deepEqual(normalizeSongSource({ site: '易唱网', url: 'http://www.echangwang.com/pic/1/2.html' }), {
    site: '易唱网',
    url: 'http://www.echangwang.com/pic/1/2.html',
  })
})

test('没给站名就用域名——总比一个光秃秃的箭头强', () => {
  assert.deepEqual(normalizeSongSource({ url: 'https://www.jitashe.org/tab/123/' }), {
    site: 'www.jitashe.org',
    url: 'https://www.jitashe.org/tab/123/',
  })
  assert.equal(normalizeSongSource({ site: '   ', url: 'https://yopu.co/view/x' })?.site, 'yopu.co')
})

test('不是 http(s) 的一律不算链接', () => {
  assert.equal(normalizeSongSource({ url: 'javascript:alert(1)' }), null)
  assert.equal(normalizeSongSource({ url: 'data:text/html,<script>x</script>' }), null)
  assert.equal(normalizeSongSource({ url: 'file:///etc/passwd' }), null)
})

test('压根不成形的输入不该炸，返回 null 就好', () => {
  assert.equal(normalizeSongSource(null), null)
  assert.equal(normalizeSongSource(undefined), null)
  assert.equal(normalizeSongSource('https://yopu.co/view/x'), null) // 字符串不是 {site,url}
  assert.equal(normalizeSongSource({}), null)
  assert.equal(normalizeSongSource({ url: 42 }), null)
  assert.equal(normalizeSongSource({ url: '/view/x' }), null) // 相对地址无从打开
})
