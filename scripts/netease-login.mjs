// ============================================================
// netease-login.mjs — bind a 网易云音乐 account to a 角色.
// Usage: npm run netease:login [-- --owner 我]
//
// Prints a QR in the terminal, polls until the phone confirms, then
// writes the cookie to data/netease.json (0600, gitignored). One-time
// per account; re-run when the cookie expires.
// ============================================================
import qrcode from 'qrcode-terminal'
import { defaultOwner } from './lib/config.mjs'
import {
  QR_STATUS,
  loginStatus,
  qrCheck,
  qrKey,
  qrUrl,
  readAuth,
  writeAuth,
} from './lib/netease.mjs'

const POLL_INTERVAL_MS = 3000
const POLL_TIMEOUT_MS = 5 * 60 * 1000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// --owner <name>; defaults to the install's primary 角色
function parseArgs(argv) {
  const i = argv.indexOf('--owner')
  const owner = i >= 0 ? argv[i + 1]?.trim() : ''
  return { owner: owner || defaultOwner() }
}

async function main() {
  const { owner } = parseArgs(process.argv.slice(2))
  const auth = readAuth()

  // Already bound and still valid → don't burn a login (网易云 风控s
  // repeated login calls). Say so and exit.
  const existing = auth.accounts[owner]
  if (existing?.cookie) {
    const who = await loginStatus(existing.cookie, auth.realIP).catch(() => null)
    if (who) {
      console.log(`✅ 「${owner}」已绑定：${who.nickname || who.uid}（cookie 仍有效，无需重新登录）`)
      return
    }
    console.log(`⚠️  「${owner}」的 cookie 已失效，重新扫码登录…\n`)
  }

  const key = await qrKey()
  const url = await qrUrl(key)

  console.log(`\n  用网易云音乐 App 扫码，绑定到角色「${owner}」\n`)
  qrcode.generate(url, { small: true })
  // Terminal QR renders as半角块字符 — a light-background or unusual
  // color scheme can make it unscannable. The raw URL is the escape
  // hatch: paste it into any QR generator and scan that instead.
  console.log(`  扫不出来就把这个链接转成二维码：\n  ${url}\n`)

  const deadline = Date.now() + POLL_TIMEOUT_MS
  let lastCode = 0
  let cookie = ''

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS)
    const res = await qrCheck(key)
    if (res.code !== lastCode) {
      lastCode = res.code
      console.log(`  ${QR_STATUS[res.code] ?? `状态 ${res.code}`}`)
    }
    if (res.code === 800) throw new Error('二维码已过期，请重新运行')
    if (res.code === 803) {
      cookie = res.cookie
      break
    }
  }
  if (!cookie) throw new Error('等待扫码超时，请重新运行')

  const who = await loginStatus(cookie, auth.realIP)
  if (!who) throw new Error('拿到 cookie 但读取账号信息失败，请重试')

  // Merge, don't replace: an account object may carry per-account
  // settings (intentPlaylists, realIP) that a re-login must not wipe.
  writeAuth({
    ...auth,
    accounts: {
      ...auth.accounts,
      [owner]: {
        ...(auth.accounts[owner] ?? {}),
        uid: who.uid,
        nickname: who.nickname,
        cookie,
        savedAt: Date.now(),
      },
    },
  })

  console.log(`\n✅ 登录成功 → data/netease.json`)
  console.log(`   角色「${owner}」← ${who.nickname || '（无昵称）'}  uid=${who.uid}`)
  console.log(`\n   下一步：npm run recommend`)
}

main().catch((error) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
})
