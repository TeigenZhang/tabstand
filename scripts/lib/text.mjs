// ============================================================
// text.mjs — song-name normalization shared by the scanner and
// the recommender.
//
// Two consumers need the exact same notion of "the same string":
// scan.mjs builds the search index, recommend.mjs decides whether a
// 网易云 track is already in the library. If they normalized
// differently, every recommendation run would re-suggest songs you
// already own.
// ============================================================
import { pinyin } from 'pinyin-pro'

// Strip everything that isn't a letter or digit, lowercase the rest.
// CJK survives (it's neither) and is handled by the pinyin helpers.
export const normalize = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

// Full pinyin: 南方姑娘 → nanfangguniang; ASCII passes through
export const toFullPinyin = (name) =>
  normalize(pinyin(String(name ?? ''), { toneType: 'none', type: 'array' }).join(''))

// Initials: 南方姑娘 → nfgn
export const toInitials = (name) =>
  normalize(
    pinyin(String(name ?? ''), { pattern: 'first', toneType: 'none', type: 'array' }).join('')
  )

// Noise that tab sites and streaming metadata bolt onto a title:
// 《晴天》(Live) / 晴天 - 电视剧《…》插曲 / 晴天 [Remastered]
const TITLE_NOISE =
  /[（(\[【][^）)\]】]*[）)\]】]|[-–—]\s*(live|remix|remaster\w*|伴奏|原版|翻唱|demo).*$/gi

// Comparison-key form: Han → pinyin, everything ELSE kept as-is, then
// lowercased with whitespace and punctuation removed.
//
// This is deliberately NOT `normalize` (which the search index uses).
// normalize drops everything outside [a-z0-9] because you type pinyin
// into the search box — but as an identity that erases whole scripts:
// 「ヒッチコック」 and 「ブルーバード」 both become the empty string, and
// 「Hello Привет」 and 「Hello Пока」 both become "hello". Two unrelated
// songs sharing an identity means one's genre class, feedback and
// intent flag silently apply to the other.
//
// Plain Latin and plain Han titles are unchanged. Keys DO change where
// a character has no ASCII pinyin — 旅行团乐队 was "lxingtuanyuedui"
// (the ü silently dropped) and 押尾コータロー collapsed to "yawei" —
// which is the correction, not a regression. Nothing on disk needs
// invalidating: the genre cache and intent set are keyed by 网易云
// track id, and feedback keys re-derive from the same function.
const toKeyForm = (s) =>
  pinyin(String(s ?? ''), { toneType: 'none', type: 'array' })
    .join('')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')

// Comparison key for a song title. Bracketed suffixes and version
// markers are dropped BEFORE conversion so "晴天 (Live)" and "晴天"
// collapse to the same key — otherwise library dedupe leaks duplicates.
export const titleKey = (title) => toKeyForm(String(title ?? '').replace(TITLE_NOISE, ''))

const SPLIT_ARTISTS = /[/、,，&]|feat\.?|ft\.?/i

// Every credited artist, normalized. 网易云 joins collaborators with
// "/" ("白羊 - 徐秉龙/沈以诚"), and the library may well hold the song
// under the SECOND name — comparing only the first silently
// re-recommends what you already own.
export const artistKeys = (artist) =>
  String(artist ?? '')
    .split(SPLIT_ARTISTS)
    .map((a) => toKeyForm(a))
    .filter(Boolean)

// The primary artist — the billing order is meaningful, so this is
// what identifies a candidate when only one name will do.
export const artistKey = (artist) => artistKeys(artist)[0] ?? ''
