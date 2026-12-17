import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FALLBACK_CONSTANTS,
  extractBundleConstants,
  findViewBundleUrl,
  latestConstants,
  refreshApiVersion,
  resetBundleCache,
  resolveConstants,
} from './yopu-bundle.mjs'

// ============================================================
// yopu-bundle.test.mjs — the fixtures are verbatim slices of the live
// viewer bundle, so a pattern that drifts from the real minified shape
// fails here rather than as a silent "试看版" in production.
// ============================================================

const VIEW_HTML =
  '<script src="https://cdn.yopu.co/js/hexi.es.c8deff2d.js"></script>' +
  '<script type="module" src="https://cdn.yopu.co/js/view.es.1e95fb66.js"></script>'

const BUNDLE =
  'const po="4",mo="invalid_signature",go="too_many_sessions";' +
  'a=o?Qn(si,{id:t,instrument:e||void 0,synd:s,v:po}):Qn(ri,{code:t,screen:pm(),version:n,synd:s,t:i,v:po});' +
  'const{sheet:i,freshSheet:r}=dm(t,Lf(yh,"$selectedInstrumentStore",n),or().version,' +
  '(u=e.st,u?Un(u,"W0IS9_FtQWdHhaLYkDjkxP"):u));'

test('findViewBundleUrl picks the viewer bundle, not its neighbours', () => {
  assert.equal(findViewBundleUrl(VIEW_HTML), 'https://cdn.yopu.co/js/view.es.1e95fb66.js')
  assert.equal(findViewBundleUrl('<html>请登录</html>'), null)
})

test('extractBundleConstants reads the token key and a hoisted version', () => {
  assert.deepEqual(extractBundleConstants(BUNDLE), {
    tokenKey: 'W0IS9_FtQWdHhaLYkDjkxP',
    apiVersion: '4',
  })
})

test('extractBundleConstants reads an inline version', () => {
  assert.equal(extractBundleConstants('Qn(Kr,{q:t,page:0,v:"5"})').apiVersion, '5')
})

test('extractBundleConstants reports what it could not find', () => {
  assert.deepEqual(extractBundleConstants('nothing here'), { tokenKey: null, apiVersion: null })
})

test('resolveConstants fetches a bundle once and caches it by URL', async () => {
  resetBundleCache()
  let fetches = 0
  const fetchText = async () => {
    fetches += 1
    return BUNDLE.replace('W0IS9_FtQWdHhaLYkDjkxP', 'NewKey_0123456789').replace('"4"', '"5"')
  }
  const first = await resolveConstants(VIEW_HTML, fetchText)
  const second = await resolveConstants(VIEW_HTML, fetchText)
  assert.equal(fetches, 1)
  assert.equal(first.tokenKey, 'NewKey_0123456789')
  assert.equal(second.apiVersion, '5')
  assert.equal(latestConstants().apiVersion, '5')
})

test('resolveConstants falls back, uncached, when the bundle is unreachable', async () => {
  resetBundleCache()
  const failed = await resolveConstants(VIEW_HTML, async () => {
    throw new Error('offline')
  })
  assert.equal(failed.source, 'fallback')
  assert.equal(failed.tokenKey, FALLBACK_CONSTANTS.tokenKey)
  const retried = await resolveConstants(VIEW_HTML, async () => BUNDLE)
  assert.equal(retried.source, 'bundle')
})

test('resolveConstants keeps what it found when the bundle is only half readable', async () => {
  resetBundleCache()
  const partial = await resolveConstants(VIEW_HTML, async () => 'Qn(ri,{t:i,v:"7"})')
  assert.equal(partial.source, 'partial')
  assert.equal(partial.apiVersion, '7')
  assert.equal(partial.tokenKey, FALLBACK_CONSTANTS.tokenKey)
})

test('refreshApiVersion reads `v` off the explore bundle and keeps the key', async () => {
  resetBundleCache()
  const html = '<script src="https://cdn.yopu.co/js/dt-explore.b7ffe9a1.js"></script>'
  const version = await refreshApiVersion(html, async () => 'Qn(Kr,{q:t,page:0,v:"9"})')
  assert.equal(version, '9')
  assert.equal(latestConstants().apiVersion, '9')
  assert.equal(latestConstants().tokenKey, FALLBACK_CONSTANTS.tokenKey)
  assert.equal(await refreshApiVersion('<html></html>', async () => ''), null)
})
