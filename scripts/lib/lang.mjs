// ============================================================
// lang.mjs — the language vocabulary, shared by the classifier
// (song-meta.mjs), the ranker (recommend.mjs) and the web UI.
//
// WHY LANGUAGE IS A DIMENSION AT ALL
//
// 找新歌 already asks "is this guitar music" and "is this 弹唱 or
// 指弹". It never asked the question that decides whether you can
// actually perform the song: WHAT LANGUAGE ARE YOU SINGING IN. A
// Japanese hit ranked third on a library whose 弹唱 half is 89 songs
// with not one word of Japanese in it.
//
// Two rules that fall out of that library, and that this module
// encodes:
//
//   · 粤语 is NOT 国语. Singing Mandarin says nothing about whether
//     you can carry a Cantonese line. They are separate entries on
//     purpose — collapsing them would smuggle 陈奕迅's Cantonese
//     catalogue in under a Mandarin verdict.
//   · Instrumental music has no language barrier. 'none' exists so a
//     指弹 arrangement of a Japanese song stays eligible — which is
//     exactly what the library says: every non-Chinese title in it is
//     either fingerstyle or English.
// ============================================================

// Every value the classifier may return for a song's sung language.
export const LANGS = ['zh', 'yue', 'en', 'ja', 'ko', 'other', 'none']

// The ones a person can choose to sing in. 'none' is a property of the
// recording, not a choice, so it is never a togglable preference and
// never gated.
export const SINGABLE_LANGS = ['zh', 'yue', 'en', 'ja', 'ko', 'other']

// UI copy. Kept next to the vocabulary so a new language can't be
// added without someone deciding what to call it in the panel.
export const LANG_LABELS = {
  zh: '国语',
  yue: '粤语',
  en: '英文',
  ja: '日语',
  ko: '韩语',
  other: '其他语言',
  none: '纯器乐',
}

export const isLang = (value) => LANGS.includes(value)

export const isSingableLang = (value) => SINGABLE_LANGS.includes(value)

// Normalize a user-supplied list into a stable, deduped, valid set.
// Order follows SINGABLE_LANGS so the panel renders the same row every
// time regardless of click order.
export const normalizeLanguages = (list) => {
  if (!Array.isArray(list)) return null
  const wanted = new Set(list.map((l) => String(l ?? '').trim()))
  return SINGABLE_LANGS.filter((l) => wanted.has(l))
}
