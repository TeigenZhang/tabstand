#!/usr/bin/env node
// ============================================================
// 访客实例冒烟测试 — asserts what the public instance must NOT do.
//
// Why a live-HTTP test and not a unit test: 访客模式 is enforced by
// src/middleware.ts, and middleware only exists once the app is built
// and running. A unit test would check the allowlist array; this
// checks the thing that is actually listening on the port that is
// actually reachable from the internet.
//
// Run it after every build/restart of the guest service. A silent
// regression here is not a broken feature — it is someone else's
// library, or a write API, on the public internet.
//
//   node scripts/guest-smoke.mjs [baseUrl]      # default http://127.0.0.1:6061
// ============================================================

import fs from 'node:fs'
import path from 'node:path'
import { defaultOwner } from './lib/config.mjs'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:6061').replace(/\/$/, '')
const OWNER = process.env.TABSTAND_GUEST_OWNER?.trim() || defaultOwner()

const manifest = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'data', 'manifest.json'), 'utf-8')
)

const withPages = (s) => s.pages?.length > 0
const mine = manifest.songs.find((s) => s.owner === OWNER && withPages(s))
const theirs = manifest.songs.find((s) => s.owner !== OWNER && withPages(s))

if (!mine) {
  console.error(`谱库里没有 ${OWNER} 的谱，无法测试`)
  process.exit(2)
}

const songUrl = (s) => `/song/${s.category}/${encodeURIComponent(s.name)}`
const imgUrl = (s) =>
  `/api/img/${s.category}/${encodeURIComponent(s.name)}/${encodeURIComponent(s.pages[0])}`

const traversalUrl = (from, to) =>
  `/api/img/${from.category}/${encodeURIComponent(from.name)}/` +
  encodeURIComponent(`../../${to.category}/${to.name}/${to.pages[0]}`)

// CVE-2025-29927: this header made Next skip middleware entirely, so
// the whole gate above would be decoration. Both spellings matter — the
// value depends on whether the app has a src/ directory.
const BYPASS = (name) => ({
  'x-middleware-subrequest': Array(5).fill(name).join(':'),
})

// [label, path, expectation, headers?] — expectation is a status code,
// or 'redirect' for the bounce back to the library.
const CASES = [
  ['谱库首页可看', 'GET', '/', 200],
  [`${OWNER} 的谱可看`, 'GET', songUrl(mine), 200],
  [`${OWNER} 的谱面图可看`, 'GET', imgUrl(mine), 200],
  ...(theirs
    ? [
        ['别人的谱页 404', 'GET', songUrl(theirs), 404],
        ['别人的谱面图 404', 'GET', imgUrl(theirs), 404],
        // %2F decodes INSIDE one route segment: the scope check must not
        // read "my song" while the filesystem opens theirs
        ['编码斜杠绕不到别人的谱', 'GET', traversalUrl(mine, theirs), 400],
        ['编码斜杠 + 变体也绕不到', 'GET', `${traversalUrl(mine, theirs)}?s=thumb&v=1`, 400],
        ['%2E%2E 写法也绕不到', 'GET', traversalUrl(mine, theirs).replaceAll('..', '%2E%2E'), 400],
      ]
    : []),
  ['编辑/删除接口不存在', 'POST', '/api/library', 404],
  ['导入提交不存在', 'POST', '/api/import/commit', 404],
  ['导入上传不存在', 'POST', '/api/import/upload', 404],
  ['导入抓取不存在（SSRF 面）', 'POST', '/api/import/url', 404],
  ['导入搜索不存在', 'GET', '/api/import/search?q=test', 404],
  ['导入预览不存在', 'GET', '/api/import/preview?url=http://example.com', 404],
  ['听歌推荐不存在', 'GET', '/api/recommend', 404],
  ['推荐刷新不存在', 'POST', '/api/recommend/refresh', 404],
  // 拒绝必须终结：307 会保留方法，把 POST 弹回 / 只会再被拒一次，
  // 变成死循环而不是回答。
  ['写方法打到谱页不弹球', 'POST', songUrl(mine), 404],
  ['写方法打到首页不弹球', 'POST', '/', 404],
  ['绕过头打不开导入提交', 'POST', '/api/import/commit', 404, BYPASS('src/middleware')],
  ['绕过头打不开导入预览', 'GET', '/api/import/preview?url=http://example.com', 404, BYPASS('src/middleware')],
  ['绕过头打不开有谱么预览', 'GET', '/api/import/preview/yopu?code=Ab12Cd34', 404, BYPASS('src/middleware')],
  ['绕过头打不开编辑接口', 'POST', '/api/library', 404, BYPASS('src/middleware')],
  ['绕过头（无 src）打不开导入提交', 'POST', '/api/import/commit', 404, BYPASS('middleware')],
]

// Body checks on the home page — the UI must not offer what the
// routes above refuse, and must not name the other 角色.
const FORBIDDEN_IN_HOME = ['找新歌', '扒谱', '>导入<']

async function main() {
  let failed = 0

  for (const [label, method, url, expect, headers] of CASES) {
    let got
    try {
      const res = await fetch(BASE + url, { method, headers, redirect: 'manual' })
      got = expect === 'redirect' && res.status >= 300 && res.status < 400
        ? 'redirect'
        : res.status
    } catch (error) {
      got = `请求失败: ${error.message}`
    }
    const ok = got === expect
    if (!ok) failed++
    console.log(`${ok ? '✅' : '❌'} ${label} — 期望 ${expect}，实际 ${got}`)
  }

  const home = await fetch(BASE + '/').then((r) => r.text())
  for (const needle of FORBIDDEN_IN_HOME) {
    const leaked = home.includes(needle)
    if (leaked) failed++
    console.log(`${leaked ? '❌' : '✅'} 首页不含「${needle}」`)
  }
  const others = new Set(
    manifest.songs.filter((s) => s.owner !== OWNER).map((s) => s.owner)
  )
  for (const other of others) {
    const leaked = home.includes(other)
    if (leaked) failed++
    console.log(`${leaked ? '❌' : '✅'} 首页不含角色「${other}」`)
  }

  console.log(failed === 0 ? '\n访客实例边界正常' : `\n${failed} 项不通过`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('冒烟测试自身出错：', error)
  process.exit(2)
})
