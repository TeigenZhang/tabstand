import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  YOPU_GUEST_REFUSAL,
  YOPU_LOGIN_HINT,
  mergeSessionCookies,
  parseSetCookie,
  readYopuCookie,
  renewYopuSession,
  writeYopuAuth,
} from './yopu-auth.mjs'

// ============================================================
// yopu-auth.test.mjs — the session cookie IS the account, so what is
// locked down here is file permissions and the failure message.
// ============================================================

const tempFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yopu-auth-')), 'yopu.json')

test('writeYopuAuth stores the cookie readable by the owner only', () => {
  const file = tempFile()
  writeYopuAuth({ cookie: 'c=1; connect.sid=2' }, file)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(readYopuCookie(file), 'c=1; connect.sid=2')
})

test('readYopuCookie tells the user how to log in when nothing is saved', () => {
  assert.throws(() => readYopuCookie(tempFile()), (error) => error.message === YOPU_LOGIN_HINT)
})

test('readYopuCookie treats a corrupt file like a missing login', () => {
  const file = tempFile()
  fs.writeFileSync(file, 'not json')
  assert.throws(() => readYopuCookie(file), (error) => error.message === YOPU_LOGIN_HINT)
})

test('the public guest process can never read the session', () => {
  const file = tempFile()
  writeYopuAuth({ cookie: 'c=1; connect.sid=2' }, file)
  process.env.TABSTAND_GUEST = '1'
  try {
    assert.throws(() => readYopuCookie(file), (error) => error.message === YOPU_GUEST_REFUSAL)
  } finally {
    delete process.env.TABSTAND_GUEST
  }
  assert.equal(readYopuCookie(file), 'c=1; connect.sid=2')
})

// ------------------------------------------------------------
// Rolling session renewal
// ------------------------------------------------------------

const inDays = (days) => Math.floor(Date.now() / 1000) + days * 86400
const httpDate = (unix) => new Date(unix * 1000).toUTCString()

test('the login hint is runnable from any directory', () => {
  assert.match(YOPU_LOGIN_HINT, /cd \S+ && npm run yopu:login/)
})

test('mergeSessionCookies takes a renewed session value and expiry', () => {
  const later = inDays(30)
  const next = mergeSessionCookies({ cookie: 'c=1; connect.sid=old', expires: inDays(3) }, [
    `connect.sid=new; Path=/; Expires=${httpDate(later)}; HttpOnly; Secure`,
  ])
  assert.equal(next.cookie, 'c=1; connect.sid=new')
  assert.equal(next.expires, later)
})

test('mergeSessionCookies records a pushed-out expiry even with the same value', () => {
  const later = inDays(30)
  const next = mergeSessionCookies({ cookie: 'connect.sid=same', expires: inDays(3) }, [
    `connect.sid=same; Expires=${httpDate(later)}`,
  ])
  assert.equal(next.expires, later)
})

test('mergeSessionCookies skips a write for a same-day renewal', () => {
  const expires = inDays(30)
  assert.equal(
    mergeSessionCookies({ cookie: 'connect.sid=same', expires }, [
      `connect.sid=same; Max-Age=${30 * 86400 + 60}`,
    ]),
    null
  )
})

test('mergeSessionCookies never adds cookies or honours a deletion', () => {
  const auth = { cookie: 'connect.sid=keep', expires: inDays(30) }
  assert.equal(mergeSessionCookies(auth, ['tracker=1; Path=/']), null)
  assert.equal(mergeSessionCookies(auth, ['connect.sid=; Max-Age=0']), null)
  assert.equal(mergeSessionCookies(auth, [`connect.sid=x; Expires=${httpDate(inDays(-1))}`]), null)
})

test('renewYopuSession rewrites the file with owner-only permissions', () => {
  const file = tempFile()
  writeYopuAuth({ cookie: 'c=1; connect.sid=old', expires: inDays(2) }, file)
  assert.equal(renewYopuSession([`connect.sid=new; Expires=${httpDate(inDays(30))}`], file), true)
  assert.equal(readYopuCookie(file), 'c=1; connect.sid=new')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(parseSetCookie('broken'), null)
})
