import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HALF_LIFE_DAYS,
  WINDOW_DAYS,
  artistHeat,
  decay,
  emptyLedger,
  ledgerTracks,
  monthEndTime,
  monthKey,
  parseMonthReport,
  pruneLedger,
  recordMonth,
  recordRecent,
  songHeat,
} from './listen-heat.mjs'
import { artistKey } from './text.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-07T12:00:00+08:00')
const track = (id, title, artist, playedAt) => ({ id, title, artist, artistIds: [], picUrl: null, playedAt })

// ------------------------------------------------------------
// Time helpers
// ------------------------------------------------------------

test('decay: one half-life halves the weight', () => {
  assert.equal(decay(0), 1)
  assert.ok(Math.abs(decay(HALF_LIFE_DAYS * DAY) - 0.5) < 1e-9)
})

test('monthKey cuts months in China time', () => {
  // 2026-10-31 20:00 UTC is already 11-01 in Beijing
  assert.equal(monthKey(Date.parse('2026-10-31T20:00:00Z')), '2026-11')
})

test('monthEndTime lands on the last day of the month N back', () => {
  assert.equal(monthKey(monthEndTime(NOW, 1)), '2026-11')
  assert.equal(monthKey(monthEndTime(NOW, 3)), '2026-09')
  // across a year boundary
  assert.equal(monthKey(monthEndTime(Date.parse('2027-01-10T12:00:00+08:00'), 2)), '2026-11')
})

// ------------------------------------------------------------
// Month report parsing — the shape 网易云 actually returns
// ------------------------------------------------------------

const REPORT = {
  startTime: Date.parse('2026-11-01T00:00:00+08:00'),
  endTime: Date.parse('2026-11-30T00:00:00+08:00'),
  topSongBlock: {
    songId: 1,
    playCount: 20,
    sections: [
      { songId: 2, text: '19次收听' },
      { songId: 3, text: '9次收听' },
      { songId: 4, text: '5次收听' },
    ],
  },
  wallpaperBlock: {
    items: [1, 2, 3, 4, 5].map((id) => ({
      songId: id,
      songName: `歌${id}`,
      artists: [{ artistId: 100 + id, artistName: id === 3 ? '银河快递' : `歌手${id}` }],
      picUrl: null,
    })),
  },
}

test('parseMonthReport: order from the wallpaper, counts from the top block', () => {
  const r = parseMonthReport(REPORT)
  assert.deepEqual(
    r.songs.map((s) => [s.id, s.rank, s.plays]),
    [
      [1, 1, 20],
      [2, 2, 19],
      [3, 3, 9],
      [4, 4, 5],
      [5, 5, null],
    ]
  )
  assert.equal(r.songs[2].artist, '银河快递')
})

test('parseMonthReport: an empty month is null, not a crash', () => {
  assert.equal(parseMonthReport(null), null)
  assert.equal(parseMonthReport({}), null)
})

// ------------------------------------------------------------
// Ledger
// ------------------------------------------------------------

test('recordRecent: the same song seen at two different times is two plays', () => {
  let l = recordRecent(emptyLedger(), [track(9, 'A', '甲', NOW - 20 * DAY)], NOW)
  l = recordRecent(l, [track(9, 'A', '甲', NOW - 2 * DAY)], NOW)
  l = recordRecent(l, [track(9, 'A', '甲', NOW - 2 * DAY)], NOW) // re-pulled, no new play
  assert.equal(l.songs[9].plays.length, 2)
})

test('recordRecent: does not mutate the ledger it was given', () => {
  const before = emptyLedger()
  recordRecent(before, [track(9, 'A', '甲', NOW)], NOW)
  assert.deepEqual(before, emptyLedger())
})

test('pruneLedger: drops plays and months that fell out of the window', () => {
  const old = NOW - (WINDOW_DAYS + 10) * DAY
  let l = recordRecent(emptyLedger(), [track(1, 'old', '甲', old), track(2, 'new', '乙', NOW)], old)
  l = recordMonth(l, { ...parseMonthReport(REPORT), start: old - 30 * DAY, end: old })
  l = pruneLedger(l, NOW)
  assert.deepEqual(Object.keys(l.songs), ['2'])
  assert.deepEqual(l.months, {})
})

// ------------------------------------------------------------
// Heat
// ------------------------------------------------------------

test('songHeat: a month-old obsession outranks one play this week', () => {
  const l = recordMonth(emptyLedger(), parseMonthReport(REPORT))
  const heat = songHeat(l, [{ id: 99, playCount: 1 }], NOW)
  // 南京恋爱通告: 9 plays in November ≈ 9 × ~0.5
  assert.ok(heat.get(3).heat > 3)
  assert.ok(heat.get(3).heat > heat.get(99).heat)
  assert.equal(heat.get(3).plays, 9)
})

test('songHeat: uncounted ranks are estimated, never above the counted floor', () => {
  const l = recordMonth(emptyLedger(), parseMonthReport(REPORT))
  const h = songHeat(l, [], NOW)
  assert.equal(h.get(5).plays, 2)
  assert.ok(h.get(5).heat < h.get(4).heat)
})

test('songHeat: the report and the ledger seeing the same plays are not added', () => {
  const mid = Date.parse('2026-11-15T12:00:00+08:00')
  let l = recordMonth(emptyLedger(), parseMonthReport(REPORT))
  l = recordRecent(l, [track(3, '歌3', '银河快递', mid)], NOW)
  assert.equal(songHeat(l, [], NOW).get(3).plays, 9) // still 9, not 10
})

test('songHeat: week chart plays already in the ledger are not double counted', () => {
  const l = recordRecent(emptyLedger(), [track(7, 'A', '甲', NOW - DAY)], NOW)
  const h = songHeat(l, [{ id: 7, playCount: 3 }], NOW)
  assert.equal(h.get(7).plays, 3)
})

test('songHeat: plays outside the window carry nothing', () => {
  const l = recordRecent(emptyLedger(), [track(1, 'A', '甲', NOW - (WINDOW_DAYS + 1) * DAY)], NOW - 200 * DAY)
  assert.equal(songHeat(l, [], NOW).has(1), false)
})

test('ledgerTracks: songs only the ledger knows become candidates', () => {
  const l = recordMonth(emptyLedger(), parseMonthReport(REPORT))
  const tracks = ledgerTracks(l, songHeat(l, [], NOW))
  assert.equal(tracks.length, 5)
  assert.equal(tracks.find((t) => t.id === 3).artist, '银河快递')
})

// ------------------------------------------------------------
// Artist heat
// ------------------------------------------------------------

test('artistHeat: many songs heard once beat one song on repeat', () => {
  const band = Array.from({ length: 8 }, (_, i) => ({ title: `b${i}`, artist: '银河快递', heat: 0.4 }))
  const h = artistHeat([...band, { title: 'x', artist: '单曲循环', heat: 30 }])
  assert.ok(h.get(artistKey('银河快递')) > h.get(artistKey('单曲循环')))
  assert.ok(h.get(artistKey('银河快递')) <= 1)
})

test('artistHeat: credits every artist on a duet', () => {
  const h = artistHeat([{ title: 'd', artist: '门尼/银河快递', heat: 1 }])
  assert.ok(h.get(artistKey('门尼')) > 0)
  assert.ok(h.get(artistKey('银河快递')) > 0)
})
