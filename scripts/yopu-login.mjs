// ============================================================
// yopu-login.mjs — log in to 有谱么 and save the session.
// Usage: npm run yopu:login
//
// Opens a visible browser at the login page and waits for the session
// cookie to appear, then writes it to data/yopu.json (0600, gitignored).
// The site has phone/email login with no QR flow to poll, so a real
// browser is the simplest thing that works. Re-run when it expires.
// ============================================================
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeYopuAuth } from './lib/yopu-auth.mjs'

const run = promisify(execFile)
const SESSION = 'yopu-auth'
const LOGIN_URL = 'https://yopu.co/start'
const POLL_INTERVAL_MS = 3000
const POLL_TIMEOUT_MS = 10 * 60 * 1000

const READ_COOKIES = `async page => {
  const all = await page.context().cookies('https://yopu.co');
  return JSON.stringify(all.filter(c => c.name === 'c' || c.name === 'connect.sid')
    .map(c => ({ name: c.name, value: c.value, expires: c.expires })));
}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = (...args) => run('playwright-cli', [`-s=${SESSION}`, ...args], { maxBuffer: 1 << 20 })

// The tool prints a markdown report; the value is the JSON-quoted line
// directly under "### Result".
function parseResult(stdout) {
  const lines = stdout.split('\n')
  const at = lines.indexOf('### Result')
  if (at < 0) throw new Error('浏览器窗口已关闭或无响应，请重新运行')
  return JSON.parse(JSON.parse(lines[at + 1]))
}

async function waitForSession() {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS)
    const { stdout } = await browser('run-code', READ_COOKIES)
    const cookies = parseResult(stdout)
    if (cookies.some((c) => c.name === 'connect.sid')) return cookies
  }
  throw new Error('等待登录超时，请重新运行')
}

async function main() {
  await browser('open', LOGIN_URL, '--headed')
  console.log('\n  已打开浏览器：点「手机或邮箱登录」完成登录，这里会自动继续。\n')
  try {
    const cookies = await waitForSession()
    const session = cookies.find((c) => c.name === 'connect.sid')
    writeYopuAuth({
      cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      expires: session.expires,
      savedAt: Date.now(),
    })
    const until = new Date(session.expires * 1000).toLocaleDateString('zh-CN')
    console.log(`✅ 有谱么登录成功，已保存（有效期到 ${until} 前后）。无需重启服务。`)
  } finally {
    await browser('close').catch(() => {})
  }
}

main().catch((error) => {
  console.error(`❌ ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
