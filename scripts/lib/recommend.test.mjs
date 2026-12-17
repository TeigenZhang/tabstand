import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LATER_COOLDOWN_MS,
  MIN_LANG_SAMPLE,
  buildFeedbackIndex,
  buildLibraryIndex,
  candidateKey,
  capPerArtist,
  categoryMix,
  countLibraryLanguages,
  inLibrary,
  inferSingableLanguages,
  mergeCharts,
  mergeExtraTracks,
  rankCandidates,
  trackKey,
} from './recommend.mjs'
// Tests needing non-default options (requireKind, maxPerArtist) call
// rankCandidates directly rather than via the rank() helper.

const NOW = 1_700_000_000_000

// A small library: 3 songs by 宋冬野 (saturated), 1 by 赵雷
const LIBRARY = [
  { title: '安河桥', artist: '宋冬野' },
  { title: '董小姐', artist: '宋冬野' },
  { title: '莉莉安', artist: '宋冬野' },
  { title: '成都', artist: '赵雷' },
]

const emptyFeedback = () => buildFeedbackIndex({ entries: {} }, NOW)

const rank = (candidates, opts = {}) =>
  rankCandidates({
    candidates,
    libraryIndex: buildLibraryIndex(opts.library ?? LIBRARY),
    feedbackIndex: opts.feedbackIndex ?? emptyFeedback(),
    simiArtists: opts.simiArtists ?? new Set(),
    meta: opts.meta ?? {},
    intentKeys: opts.intentKeys ?? new Set(),
    singableLanguages: opts.singableLanguages ?? null,
    mix: opts.mix ?? { sing: 0.5, inst: 0.5 },
    // Most tests are about scoring, not the diversity cap
    maxPerArtist: opts.maxPerArtist ?? Infinity,
  })

const titles = (rows) => rows.map((r) => r.title)

// ------------------------------------------------------------
// 去重：库里有的不再推荐
// ------------------------------------------------------------

test('已在库的歌被剔除', () => {
  const out = rank([
    { id: 1, title: '安河桥', artist: '宋冬野', allPlays: 100 },
    { id: 2, title: '斑马，斑马', artist: '宋冬野', allPlays: 50 },
  ])
  assert.deepEqual(titles(out), ['斑马，斑马'])
})

test('版本后缀不影响去重：《安河桥 (Live)》也算已在库', () => {
  const out = rank([{ id: 1, title: '安河桥 (Live)', artist: '宋冬野', allPlays: 100 }])
  assert.equal(out.length, 0)
})

test('同名不同歌手不算已在库', () => {
  const out = rank([{ id: 1, title: '成都', artist: '郭顶', allPlays: 10 }])
  assert.deepEqual(titles(out), ['成都'])
})

test('库里歌手为空时，同名歌仍按已在库处理', () => {
  const out = rank([{ id: 1, title: '无名曲', artist: '某某', allPlays: 10 }], {
    library: [{ title: '无名曲', artist: '' }],
  })
  assert.equal(out.length, 0)
})

// ------------------------------------------------------------
// 反馈闭环
// ------------------------------------------------------------

test('「唱不上去」永久剔除该歌', () => {
  const key = candidateKey('斑马，斑马', '宋冬野')
  const feedbackIndex = buildFeedbackIndex(
    { entries: { [key]: { verdict: 'cantSing', at: NOW, artist: '宋冬野' } } },
    NOW
  )
  const out = rank([{ id: 2, title: '斑马，斑马', artist: '宋冬野', allPlays: 50 }], {
    feedbackIndex,
  })
  assert.equal(out.length, 0)
})

// Codex review 抓到的：点「扒谱入库」只是打开导入面板，用户可能中途
// 放弃。当场记 imported 会把一首从未落库的歌永久埋掉——落没落库由
// 全库去重从磁盘上判断，反馈里不该有这个动词。
test('未知 verdict（含已废弃的 imported）不产生任何屏蔽', () => {
  const key = candidateKey('斑马，斑马', '宋冬野')
  const feedbackIndex = buildFeedbackIndex(
    { entries: { [key]: { verdict: 'imported', at: NOW, artist: '宋冬野' } } },
    NOW
  )
  assert.equal(feedbackIndex.blocked.size, 0)
  const out = rank([{ id: 2, title: '斑马，斑马', artist: '宋冬野', allPlays: 50 }], {
    feedbackIndex,
  })
  assert.equal(out.length, 1, '导入未完成的歌应当还能被推荐到')
})

// Codex review 抓到的：归一化一改，磁盘上旧的反馈 key 就对不上了，
// 被否掉的歌会复活、歌手降权也失效。条目里存了 title/artist，读取时
// 重算即可自愈，无需迁移脚本。
test('旧 key 格式的反馈仍然生效（按 title/artist 重算）', () => {
  const feedbackIndex = buildFeedbackIndex(
    {
      entries: {
        // 旧方案把假名吞掉后的样子
        'yawei|yawei': { verdict: 'cantSing', at: NOW, title: '黄昏', artist: '押尾コータロー' },
      },
    },
    NOW
  )
  const out = rank([{ id: 1, title: '黄昏', artist: '押尾コータロー', allPlays: 50 }], {
    feedbackIndex,
  })
  assert.equal(out.length, 0, '换了 key 方案后仍应保持被否决')
})

test('没存 title 的老条目仍按原 key 生效', () => {
  const key = candidateKey('斑马，斑马', '宋冬野')
  const feedbackIndex = buildFeedbackIndex(
    { entries: { [key]: { verdict: 'cantSing', at: NOW } } },
    NOW
  )
  assert.equal(feedbackIndex.blocked.has(key), true)
})

test('「以后再说」冷却期内剔除，过期后回归', () => {
  const key = candidateKey('斑马，斑马', '宋冬野')
  const entries = { [key]: { verdict: 'later', at: NOW, artist: '宋冬野' } }
  const song = [{ id: 2, title: '斑马，斑马', artist: '宋冬野', allPlays: 50 }]

  const cold = rank(song, { feedbackIndex: buildFeedbackIndex({ entries }, NOW + 1000) })
  assert.equal(cold.length, 0, '冷却期内应剔除')

  const warm = rank(song, {
    feedbackIndex: buildFeedbackIndex({ entries }, NOW + LATER_COOLDOWN_MS + 1),
  })
  assert.equal(warm.length, 1, '冷却期过后应回归')
})

test('同一歌手被否 2 次，该歌手整体降权', () => {
  const feedbackIndex = buildFeedbackIndex(
    {
      entries: {
        a: { verdict: 'cantSing', at: NOW, artist: '华晨宇' },
        b: { verdict: 'cantSing', at: NOW, artist: '华晨宇' },
      },
    },
    NOW
  )
  const candidates = [
    { id: 1, title: '烟火里的尘埃', artist: '华晨宇', allPlays: 300 },
    { id: 2, title: '八十年代的歌', artist: '陈鸿宇', allPlays: 20 },
  ]
  const withVeto = rank(candidates, { feedbackIndex })
  const without = rank(candidates)
  assert.equal(without[0].title, '烟火里的尘埃', '无否决时听得多的排前面')
  assert.equal(withVeto[0].title, '八十年代的歌', '两次否决后该歌手应被压到后面')
})

// ------------------------------------------------------------
// 歌手亲和 —— "适合我唱" 的核心代理信号
// ------------------------------------------------------------

// Codex 之外自查发现的：库里有 1 首和有 5 首曾经同为满分 1.0，
// 于是一首指弹带出某位指弹家的整个作品集，把弹唱全压下去。
test('歌手亲和按拥有数量分级：2 首 > 1 首 > 相似 > 陌生', () => {
  // 停在饱和线（3 首）以下——再往上 saturation 会反向压制，那是另一条
  // 刻意的规则：不想让「找新歌」变成同一个歌手的作品集。
  const library = [
    { title: 'a', artist: '多产歌手' },
    { title: 'b', artist: '多产歌手' },
    { title: 'e', artist: '一首歌手' },
  ]
  const out = rank(
    [
      { id: 1, title: '陌生的', artist: '谁啊', allPlays: 10 },
      { id: 2, title: '相似的', artist: '邻居', allPlays: 10 },
      { id: 3, title: '一首的', artist: '一首歌手', allPlays: 10 },
      { id: 4, title: '多产的', artist: '多产歌手', allPlays: 10 },
    ],
    { library, simiArtists: new Set(['linju']) }
  )
  assert.deepEqual(titles(out), ['多产的', '一首的', '相似的', '陌生的'])
})

test('歌手亲和：库内歌手 > 相似歌手 > 陌生歌手', () => {
  const out = rank(
    [
      { id: 1, title: '陌生的歌', artist: '某陌生歌手', allPlays: 100 },
      { id: 2, title: '相似的歌', artist: '陈鸿宇', allPlays: 100 },
      { id: 3, title: '本家的歌', artist: '赵雷', allPlays: 100 },
    ],
    { simiArtists: new Set(['chenhongyu']) }
  )
  assert.deepEqual(titles(out), ['本家的歌', '相似的歌', '陌生的歌'])
})

test('库内同歌手已有 3 首触发饱和降权', () => {
  // 宋冬野 3 首（饱和），赵雷 1 首（不饱和），其余条件相同
  const out = rank([
    { id: 1, title: '斑马，斑马', artist: '宋冬野', allPlays: 100 },
    { id: 2, title: '画', artist: '赵雷', allPlays: 100 },
  ])
  assert.equal(out[0].title, '画', '饱和歌手应让位')
  assert.equal(out[1].why.damped, true)
})

// ------------------------------------------------------------
// 曲风准入 —— 播放次数分不出「写代码背景音」和「想唱的歌」，曲风可以
// ------------------------------------------------------------

// Classification is keyed on the RECORDING (trackKey), so these fixtures
// are keyed by the candidate's id — same lookup the ranker performs.
const meta = (pairs) => Object.fromEntries(pairs.map(([id, k]) => [`id:${id}`, { kind: k }]))

test('skip 类（纯音乐/古典/DJ）直接剔除，播放再高也没用', () => {
  const out = rank(
    [
      { id: 1, title: '写代码背景音', artist: '某人', allPlays: 999 },
      { id: 2, title: '正常的歌', artist: '某人', allPlays: 10 },
    ],
    { meta: meta([[1, 'skip'], [2, 'sing']]) }
  )
  assert.deepEqual(titles(out), ['正常的歌'])
})

test('库以弹唱为主时，弹唱排在指弹前面', () => {
  const out = rank(
    [
      { id: 1, title: '一首指弹', artist: '某人', allPlays: 100 },
      { id: 2, title: '一首弹唱', artist: '某人', allPlays: 100 },
    ],
    {
      mix: { sing: 0.88, inst: 0.12 },
      meta: meta([[1, 'inst'], [2, 'sing']]),
    }
  )
  assert.deepEqual(titles(out), ['一首弹唱', '一首指弹'])
})

test('库以指弹为主时自动反过来', () => {
  const out = rank(
    [
      { id: 1, title: '一首指弹', artist: '某人', allPlays: 100 },
      { id: 2, title: '一首弹唱', artist: '某人', allPlays: 100 },
    ],
    {
      mix: { sing: 0.12, inst: 0.88 },
      meta: meta([[1, 'inst'], [2, 'sing']]),
    }
  )
  assert.deepEqual(titles(out), ['一首指弹', '一首弹唱'])
})

test('categoryMix 从 manifest 算出弹唱/指弹占比', () => {
  const mix = categoryMix([
    { category: 'strumming' },
    { category: 'strumming' },
    { category: 'strumming' },
    { category: 'fingerstyle' },
  ])
  assert.equal(mix.sing, 0.75)
  assert.equal(mix.inst, 0.25)
  assert.deepEqual(categoryMix([]), { sing: 0.5, inst: 0.5 })
})

test('requireKind 只放行分过类的候选', () => {
  const candidates = [
    { id: 1, title: '分过类', artist: '某人', allPlays: 100 },
    { id: 2, title: '没分过', artist: '某人', allPlays: 100 },
  ]
  const opts = {
    libraryIndex: buildLibraryIndex(LIBRARY),
    feedbackIndex: emptyFeedback(),
    simiArtists: new Set(),
    intentKeys: new Set(),
    mix: { sing: 0.9, inst: 0.1 },
    meta: meta([[1, 'sing']]),
    maxPerArtist: Infinity,
  }
  assert.deepEqual(titles(rankCandidates({ candidates, ...opts })), ['分过类', '没分过'])
  assert.deepEqual(
    titles(rankCandidates({ candidates, ...opts, requireKind: true })),
    ['分过类']
  )
})

// ------------------------------------------------------------
// 同歌手上限 —— 排序好 ≠ 菜单好
// ------------------------------------------------------------

test('同一歌手最多占两个位置，让位给下一个不同歌手', () => {
  const candidates = [
    { id: 1, title: 'A1', artist: '甲', allPlays: 100 },
    { id: 2, title: 'A2', artist: '甲', allPlays: 99 },
    { id: 3, title: 'A3', artist: '甲', allPlays: 98 },
    { id: 4, title: 'B1', artist: '乙', allPlays: 10 },
  ]
  const out = rankCandidates({
    candidates,
    libraryIndex: buildLibraryIndex(LIBRARY),
    feedbackIndex: emptyFeedback(),
    simiArtists: new Set(),
    intentKeys: new Set(),
    mix: { sing: 0.5, inst: 0.5 },
    meta: {},
    maxPerArtist: 2,
  })
  assert.deepEqual(titles(out), ['A1', 'A2', 'B1'], '第三首甲应被挤掉')
})

test('capPerArtist 不误伤没有歌手名的条目', () => {
  const rows = [
    { title: 'x', artist: '' },
    { title: 'y', artist: '' },
    { title: 'z', artist: '' },
  ]
  assert.equal(capPerArtist(rows, 1).length, 3)
})

test('maxPerArtist 为 Infinity 时不裁剪', () => {
  const rows = [
    { title: 'a', artist: '甲' },
    { title: 'b', artist: '甲' },
  ]
  assert.equal(capPerArtist(rows, Infinity).length, 2)
})

// ------------------------------------------------------------
// 想弹的歌单 —— 唯一的「明示意图」信号
// ------------------------------------------------------------

// Codex review 抓到的：想弹的歌单只标了 key，曲目本身没进候选池，
// 于是一首没听过的歌永远不会出现——这个功能等于完全不工作。
test('mergeExtraTracks 把歌单里没听过的歌加进候选池', () => {
  const heard = [{ id: 1, title: '听过的', artist: '甲', weekPlays: 3, allPlays: 50, liked: true }]
  const tracks = [
    { id: 1, title: '听过的', artist: '甲' },
    { id: 2, title: '没听过的', artist: '乙' },
  ]
  const out = mergeExtraTracks(heard, tracks, new Set([2]))
  assert.equal(out.length, 2)
  // 已有的不能被歌单条目清零播放次数
  assert.equal(out[0].weekPlays, 3)
  assert.equal(out[0].allPlays, 50)
  const fresh = out.find((c) => c.title === '没听过的')
  assert.equal(fresh.weekPlays, 0)
  assert.equal(fresh.liked, true, '红心状态照常带上')
})

// Codex review 抓到的：candidateKey 会折叠「- 伴奏」「(Live)」等后缀，
// 那对反馈和去重是对的，对"这一版录音"就错了。
test('trackKey 区分同一首歌的不同录音，candidateKey 仍然合并', () => {
  const orig = { id: 1, title: '晴天', artist: '周杰伦' }
  const inst = { id: 2, title: '晴天 - 伴奏', artist: '周杰伦' }
  assert.notEqual(trackKey(orig), trackKey(inst), '不同录音应有不同身份')
  assert.equal(
    candidateKey(orig.title, orig.artist),
    candidateKey(inst.title, inst.artist),
    '同一首歌，反馈与去重仍应视为一体'
  )
})

test('trackKey 在没有 id 时回退到歌曲身份', () => {
  assert.equal(trackKey({ title: '晴天', artist: '周杰伦' }), 'k:qingtian|zhoujielun')
})

test('歌单里的原唱不会因为记录里有伴奏版而被吞掉', () => {
  const heard = [{ id: 2, title: '晴天 - 伴奏', artist: '周杰伦', allPlays: 5 }]
  const out = mergeExtraTracks(heard, [{ id: 1, title: '晴天', artist: '周杰伦' }])
  assert.equal(out.length, 2, '原唱应作为独立候选加入')
})

// Codex review 抓到的：先按歌手截断、再按歌曲去重，两版同一首歌会
// 先吃掉该歌手的两个名额，去重又删掉其中一张——该歌手另一首真正
// 不同的歌被白白挤没，列表还少一条。
test('同歌多录音不占用歌手名额（去重必须在截断之前）', () => {
  const candidates = [
    { id: 1, title: '离人', artist: '林志炫', allPlays: 100 },
    { id: 2, title: '离人(Live)', artist: '林志炫', allPlays: 99 },
    { id: 3, title: '蒙娜丽莎的眼泪', artist: '林志炫', allPlays: 98 },
    { id: 4, title: '单身情歌', artist: '林志炫', allPlays: 97 },
  ]
  const out = rankCandidates({
    candidates,
    libraryIndex: buildLibraryIndex(LIBRARY),
    feedbackIndex: emptyFeedback(),
    simiArtists: new Set(),
    intentKeys: new Set(),
    mix: { sing: 0.5, inst: 0.5 },
    meta: {},
    maxPerArtist: 2,
  })
  assert.deepEqual(
    titles(out),
    ['离人', '蒙娜丽莎的眼泪'],
    'Live 版不该顶掉一首真正不同的歌'
  )
})

test('同一首歌的多个录音只展示一张卡，保留排名最高的', () => {
  const candidates = [
    { id: 1, title: '离人', artist: '林志炫', allPlays: 100 },
    { id: 2, title: '离人(Live)', artist: '林志炫', allPlays: 90 },
    { id: 3, title: '别的歌', artist: '别人', allPlays: 50 },
  ]
  const out = rank(candidates)
  assert.deepEqual(titles(out), ['离人', '别的歌'])
})

test('意图置顶只认被加进歌单的那一版录音', () => {
  const candidates = [
    { id: 1, title: '晴天', artist: '周杰伦', allPlays: 0 },
    { id: 2, title: '晴天 - 伴奏', artist: '周杰伦', allPlays: 500 },
  ]
  const out = rank(candidates, { intentKeys: new Set([trackKey(candidates[0])]) })
  assert.equal(out[0].title, '晴天')
  assert.equal(out[0].why.intent, true)
})

test('mergeExtraTracks 幂等：重复合并不产生副本', () => {
  const tracks = [{ id: 2, title: '没听过的', artist: '乙' }]
  const once = mergeExtraTracks([], tracks)
  assert.equal(mergeExtraTracks(once, tracks).length, 1)
})

// Codex review 抓到的：文档写「压过其他一切」，但 0.5 的加分压不过
// 满配的非意图歌（约 0.84）。承诺和实现对不上，改成硬分层。
test('想弹的歌单是硬分层：分数再低也排在所有非意图曲目之前', () => {
  const out = rank(
    [
      { id: 1, title: '样样拉满的', artist: '赵雷', weekPlays: 99, allPlays: 999, liked: true },
      { id: 2, title: '冷门但想弹', artist: '陌生歌手', allPlays: 0 },
    ],
    {
      intentKeys: new Set(['id:2']),
      mix: { sing: 1, inst: 0 },
      meta: meta([[1, 'sing']]),
    }
  )
  assert.equal(out[0].title, '冷门但想弹')
  assert.ok(out[0].score < out[1].score, '就算分数更低，也照样排前面')
  assert.equal(out[0].why.intent, true)
})

test('想弹的歌单曲目不受曲风闸和 requireKind 限制', () => {
  const out = rankCandidates({
    candidates: [{ id: 1, title: '我就想弹这首', artist: '某人', allPlays: 0 }],
    libraryIndex: buildLibraryIndex(LIBRARY),
    feedbackIndex: emptyFeedback(),
    simiArtists: new Set(),
    intentKeys: new Set(['id:1']),
    mix: { sing: 0.9, inst: 0.1 },
    // 分类器判它「不适合吉他」，但用户明说要弹——以用户为准
    meta: meta([[1, 'skip']]),
    requireKind: true,
  })
  assert.deepEqual(titles(out), ['我就想弹这首'])
})

test('想弹的歌单曲目不受同歌手上限限制', () => {
  const candidates = [
    { id: 1, title: 'W1', artist: '甲' },
    { id: 2, title: 'W2', artist: '甲' },
    { id: 3, title: 'W3', artist: '甲' },
  ]
  const out = rankCandidates({
    candidates,
    libraryIndex: buildLibraryIndex(LIBRARY),
    feedbackIndex: emptyFeedback(),
    simiArtists: new Set(),
    intentKeys: new Set(candidates.map((c) => trackKey(c))),
    mix: { sing: 0.5, inst: 0.5 },
    meta: {},
    maxPerArtist: 2,
  })
  assert.equal(out.length, 3, '主动加进歌单的三首同歌手曲目应全部保留')
})

// ------------------------------------------------------------
// 听歌热度
// ------------------------------------------------------------

test('两榜各自归一：榜首待遇相当，周榜不会被总榜的量级淹掉', () => {
  // 真实量级：周榜个位数、总榜三位数。若直接相加，周榜冠军会被
  // 总榜中游碾过——这条锁住归一化，别退回去。
  const out = rank([
    { id: 1, title: '本周冠军', artist: '某人', weekPlays: 7, allPlays: 0 },
    { id: 2, title: '总榜中游', artist: '某人', weekPlays: 0, allPlays: 60 },
    { id: 3, title: '总榜冠军', artist: '某人', weekPlays: 0, allPlays: 200 },
  ])
  const byTitle = Object.fromEntries(out.map((r) => [r.title, r.score]))
  assert.ok(
    byTitle['本周冠军'] > byTitle['总榜中游'],
    '周榜冠军应压过总榜中游（旧的相加模型做不到）'
  )
  assert.ok(
    byTitle['本周冠军'] > byTitle['总榜冠军'],
    '周榜权重高于总榜——「现在想弹什么」比「曾经听过多少」更相关'
  )
})

test('周榜播放权重高于总榜', () => {
  const out = rank([
    { id: 1, title: '最近在听', artist: '某人', weekPlays: 20, allPlays: 20 },
    { id: 2, title: '很久以前', artist: '某人', weekPlays: 0, allPlays: 40 },
  ])
  assert.deepEqual(titles(out), ['最近在听', '很久以前'])
})

test('相同输入重跑结果完全一致', () => {
  const candidates = [
    { id: 1, title: 'A', artist: '某人', allPlays: 10 },
    { id: 2, title: 'B', artist: '某人', allPlays: 10 },
    { id: 3, title: 'C', artist: '某人', allPlays: 10 },
  ]
  assert.deepEqual(titles(rank(candidates)), titles(rank(candidates)))
})

// ------------------------------------------------------------
// 周榜 / 总榜 / 红心 合并
// ------------------------------------------------------------

test('mergeCharts 合并两张榜并标记红心', () => {
  const week = [{ id: 1, title: 'A', artist: '某人', picUrl: 'p', playCount: 5 }]
  const all = [
    { id: 1, title: 'A', artist: '某人', picUrl: null, playCount: 80 },
    { id: 2, title: 'B', artist: '某人', picUrl: null, playCount: 30 },
  ]
  const merged = mergeCharts(week, all, new Set([2]))
  assert.equal(merged.length, 2)
  const a = merged.find((m) => m.id === 1)
  assert.equal(a.weekPlays, 5)
  assert.equal(a.allPlays, 80)
  assert.equal(a.picUrl, 'p', '封面从有的那张榜带过来')
  assert.equal(a.liked, false)
  assert.equal(merged.find((m) => m.id === 2).liked, true)
})

// ------------------------------------------------------------
// 索引本身
// ------------------------------------------------------------

test('inLibrary 对歌手前缀写法宽容（MLTR 场景）', () => {
  const index = buildLibraryIndex([
    { title: 'take me to your heart', artist: 'Michael Learns to Rock' },
  ])
  assert.equal(inLibrary(index, 'Take Me To Your Heart', 'Michael Learns To Rock'), true)
  assert.equal(inLibrary(index, 'Take Me To Your Heart', ''), true)
})

test('网易云多歌手串按第一位（主唱）作为身份', () => {
  assert.equal(candidateKey('某歌', '赵雷/郭德纲'), candidateKey('某歌', '赵雷'))
})

// Codex review 抓到的：pinyin-pro 不转写假名，normalize 又把非 a-z0-9
// 全删掉，于是整首片假名歌名归一成空串——ヒッチコック 和 ブルーバード
// 共用同一个 key，一条 skip 分类会连坐另一首。
test('假名歌名不再互相碰撞', () => {
  const a = candidateKey('ヒッチコック', 'ヨルシカ')
  const b = candidateKey('ブルーバード', 'いきものがかり')
  assert.notEqual(a, b)
  assert.notEqual(a, '|')
})

// Codex review 抓到的：混合标题里拼音部分非空，就不会触发回退，
// 西里尔/谚文照样被抹掉——Hello Привет 和 Hello Пока 都成了 hello。
test('混合脚本标题不碰撞', () => {
  assert.notEqual(candidateKey('Hello Привет', 'X'), candidateKey('Hello Пока', 'X'))
  assert.notEqual(candidateKey('봄날 Spring Day', 'BTS'), candidateKey('불타오르네 Spring Day', 'BTS'))
})

test('ASCII 拼音之外的字符不再被吞掉', () => {
  // 旅行团乐队 的 ü 曾被 normalize 删掉，押尾コータロー 的假名也是
  assert.match(candidateKey('永远都会在', '旅行团乐队'), /lü/)
  assert.match(candidateKey('黄昏', '押尾コータロー'), /コータロー/)
})

test('同一歌手的两首假名歌也各自独立', () => {
  assert.notEqual(
    candidateKey('なんでもないや (movie ver.)', 'RADWIMPS'),
    candidateKey('デート', 'RADWIMPS')
  )
})

test('回退不影响原有的中英文 key', () => {
  assert.equal(candidateKey('晴天', '周杰伦'), 'qingtian|zhoujielun')
  assert.equal(candidateKey('Viva La Vida', 'Coldplay'), 'vivalavida|coldplay')
})

test('假名歌名的版本后缀照样归一到同一首', () => {
  assert.equal(
    candidateKey('ブルーバード (Live)', 'いきものがかり'),
    candidateKey('ブルーバード', 'いきものがかり')
  )
})

// 实测踩到的坑：候选「白羊 - 徐秉龙/沈以诚」曾排到第 2，
// 而《白羊 - 沈以诚》就在库里——只比对第一位歌手就会漏。
test('合唱曲目：库里记的是第二位歌手也算已在库', () => {
  const index = buildLibraryIndex([{ title: '白羊', artist: '沈以诚' }])
  assert.equal(inLibrary(index, '白羊', '徐秉龙/沈以诚'), true)
})

test('合唱曲目：任一位歌手在库里都算歌手亲和', () => {
  const out = rank(
    [
      { id: 1, title: '合唱新歌', artist: '某陌生人/赵雷', allPlays: 10 },
      { id: 2, title: '独唱新歌', artist: '某陌生人', allPlays: 10 },
    ],
    { library: [{ title: '成都', artist: '赵雷' }] }
  )
  assert.equal(out[0].title, '合唱新歌')
  assert.equal(out[0].why.artistHit, 'library')
  assert.equal(out[1].why.artistHit, 'none')
})

// Codex review 抓到的：共享谱库里，别人的歌手不该算成我的口味。
// 但去重要看整个磁盘——谱子已经在库里了，再扒一份只会多出个重复目录。
test('affinityOwner：去重看全库，亲和度只看当前角色', () => {
  const songs = [
    { title: '成都', artist: '赵雷', owner: '小红' },
    { title: '晴天', artist: '周杰伦', owner: '小明' },
    { title: '告白气球', artist: '周杰伦', owner: '小明' },
  ]
  const index = buildLibraryIndex(songs, { affinityOwner: '小红' })

  // 去重：小明 的歌也算已在库，别人扒过的谱不必再扒一遍
  assert.equal(inLibrary(index, '晴天', '周杰伦'), true, '别人的歌也算已在库')
  // 亲和度：小明 的周杰伦不给小红加分
  assert.equal(index.artistCounts.get('zhoujielun') ?? 0, 0, '别人的歌手不算我的口味')
  assert.equal(index.artistCounts.get('zhaolei'), 1, '自己的歌手照常计数')
})

test('affinityOwner 为 null 时全库都算亲和度（单角色库）', () => {
  const songs = [
    { title: '成都', artist: '赵雷', owner: '小红' },
    { title: '晴天', artist: '周杰伦', owner: '小明' },
  ]
  const index = buildLibraryIndex(songs)
  assert.equal(index.artistCounts.get('zhoujielun'), 1)
  assert.equal(index.artistCounts.get('zhaolei'), 1)
})

test('客串不计入饱和：主唱才算你「拥有」这位歌手', () => {
  // 库里 3 首都只是客串 赵雷，主唱各不相同 → 不该触发饱和降权
  const index = buildLibraryIndex([
    { title: 'A', artist: '甲/赵雷' },
    { title: 'B', artist: '乙/赵雷' },
    { title: 'C', artist: '丙/赵雷' },
  ])
  assert.equal(index.artistCounts.get('zhaolei') ?? 0, 0)
})

// ------------------------------------------------------------
// 语言闸 —— 「这首是日语，唱不了」
// ------------------------------------------------------------

const CN = new Set(['zh', 'en'])

test('唱不了的语言直接剔除，播放量再高也没用', () => {
  const out = rank(
    [
      { id: 1, title: '打上花火', artist: 'DAOKO', allPlays: 999 },
      { id: 2, title: '鼓楼', artist: '赵雷', allPlays: 1 },
    ],
    {
      meta: { 'id:1': { kind: 'sing', lang: 'ja' }, 'id:2': { kind: 'sing', lang: 'zh' } },
      singableLanguages: CN,
    }
  )
  assert.deepEqual(titles(out), ['鼓楼'])
})

// 指弹不用张嘴。日语歌的指弹改编，语言在这里根本不是门槛。
test('指弹不受语言限制：日语曲的指弹版照常推荐', () => {
  const out = rank([{ id: 1, title: 'LEMON', artist: '米津玄師' }], {
    meta: { 'id:1': { kind: 'inst', lang: 'ja' } },
    singableLanguages: CN,
    mix: { sing: 0.1, inst: 0.9 },
  })
  assert.deepEqual(titles(out), ['LEMON'])
})

// 只砍「已知唱不了」的，不砍「没查过」的：分类是尽力而为，
// 一次分类失败不该顺手把一批好歌一起埋了。
test('语言未知的候选不被闸掉', () => {
  const out = rank([{ id: 1, title: '未知语言', artist: '某人' }], {
    meta: { 'id:1': { kind: 'sing' } },
    singableLanguages: CN,
  })
  assert.deepEqual(titles(out), ['未知语言'])
})

test('纯器乐（lang=none）不被闸掉', () => {
  const out = rank([{ id: 1, title: '纯器乐', artist: '某人' }], {
    meta: { 'id:1': { kind: 'sing', lang: 'none' } },
    singableLanguages: CN,
  })
  assert.deepEqual(titles(out), ['纯器乐'])
})

// 自己加进「想弹的歌单」= 已经回答过这个问题了。
test('想弹的歌单里的日语歌不受语言闸限制', () => {
  const out = rank([{ id: 1, title: '打上花火', artist: 'DAOKO' }], {
    meta: { 'id:1': { kind: 'sing', lang: 'ja' } },
    intentKeys: new Set(['id:1']),
    singableLanguages: CN,
  })
  assert.deepEqual(titles(out), ['打上花火'])
})

test('没有语言设置时（null）什么都不过滤', () => {
  const out = rank([{ id: 1, title: '打上花火', artist: 'DAOKO' }], {
    meta: { 'id:1': { kind: 'sing', lang: 'ja' } },
  })
  assert.deepEqual(titles(out), ['打上花火'])
})

test('why.lang 把语言带给卡片', () => {
  const out = rank([{ id: 1, title: '海阔天空', artist: 'Beyond' }], {
    meta: { 'id:1': { kind: 'sing', lang: 'yue' } },
  })
  assert.equal(out[0].why.lang, 'yue')
})

// ------------------------------------------------------------
// 从谱库推断能唱的语言
// ------------------------------------------------------------

const langOf = (map) => (song) => map[song.title] ?? null

test('countLibraryLanguages 只数弹唱，指弹不计入', () => {
  const songs = [
    { title: 'a', category: 'strumming' },
    { title: 'b', category: 'strumming' },
    { title: 'c', category: 'fingerstyle' }, // 日语指弹：不算「会唱日语」
  ]
  const counts = countLibraryLanguages(songs, langOf({ a: 'zh', b: 'zh', c: 'ja' }))
  assert.deepEqual(counts, { zh: 2 })
})

test('countLibraryLanguages 忽略未标注和纯器乐', () => {
  const songs = [
    { title: 'a', category: 'strumming' },
    { title: 'b', category: 'strumming' },
    { title: 'c', category: 'strumming' },
  ]
  const counts = countLibraryLanguages(songs, langOf({ a: 'zh', b: 'none' }))
  assert.deepEqual(counts, { zh: 1 })
})

// 证据不足时宁可不说话：新装的谱库前四首碰巧都是国语，
// 不构成「他不会唱英文」——那样只会开局就是一个空面板。
test('样本不足时不做推断（返回 null，即不设闸）', () => {
  assert.equal(inferSingableLanguages({ zh: MIN_LANG_SAMPLE - 1 }), null)
  assert.equal(inferSingableLanguages({}), null)
})

test('够样本时按语言分别判断，只出现一首的不算数', () => {
  // 一首可能是误标或一次性尝试，两首才是习惯
  assert.deepEqual(inferSingableLanguages({ zh: 60, en: 3, yue: 2, ja: 1 }), ['zh', 'yue', 'en'])
})

test('推断结果顺序稳定，与计数多少无关', () => {
  assert.deepEqual(inferSingableLanguages({ en: 40, zh: 5, ko: 9 }), ['zh', 'en', 'ko'])
})

// 空闸（一种语言都不许唱）会把所有人声歌一起干掉，是比「不设闸」
// 更糟的结果。以现在的常数走不到这一步（六种语言各一首也才 6 < 8 首），
// 但这条保底就是为了将来有人调常数时不会掉进去。
test('推断不出任何语言时返回 null，而不是空闸', () => {
  assert.equal(inferSingableLanguages({}), null)
  assert.notEqual(inferSingableLanguages({ zh: 60, en: 3 })?.length, 0)
})

// ------------------------------------------------------------
// 四种「不要」—— 每一种该学到的东西都不一样
// ------------------------------------------------------------

const verdictOn = (verdict, artist = '米津玄師') =>
  buildFeedbackIndex({ entries: { x: { verdict, at: NOW, title: '打上花火', artist } } }, NOW)

// 打分口径：同一位歌手的另一首歌被压了多少
const artistScoreAfter = (verdict) => {
  const other = [{ id: 9, title: '另一首', artist: '米津玄師', allPlays: 50 }]
  const [row] = rank(other, { feedbackIndex: verdictOn(verdict) })
  return row.score
}

test('四种「不要」都会永久剔除这一首', () => {
  for (const verdict of ['tooHigh', 'wrongLang', 'notMyTaste', 'notGuitar']) {
    const out = rank([{ id: 1, title: '打上花火', artist: '米津玄師' }], {
      feedbackIndex: verdictOn(verdict),
    })
    assert.equal(out.length, 0, `${verdict} 应剔除该曲`)
  }
})

test('「音太高」才算关于歌手音域的证据', () => {
  const clean = rank([{ id: 9, title: '另一首', artist: '米津玄師', allPlays: 50 }])[0].score
  assert.ok(artistScoreAfter('tooHigh') < clean, '音太高应压低同歌手其他曲')
})

// 语言和曲风都在别处泛化了（语言闸 / 分类缓存），
// 再罚歌手一次等于同一件事收两遍钱。
test('「不会这语言」「不适合吉他」不牵连歌手', () => {
  const clean = rank([{ id: 9, title: '另一首', artist: '米津玄師', allPlays: 50 }])[0].score
  assert.equal(artistScoreAfter('wrongLang'), clean)
  assert.equal(artistScoreAfter('notGuitar'), clean)
})

// 口味在同一位歌手的作品之间会变，音域不会——所以罚得轻。
test('「不是我的菜」对歌手的影响明显轻于「音太高」', () => {
  const clean = rank([{ id: 9, title: '另一首', artist: '米津玄師', allPlays: 50 }])[0].score
  const taste = artistScoreAfter('notMyTaste')
  const range = artistScoreAfter('tooHigh')
  assert.ok(taste < clean, '不是我的菜也该有一点降权')
  assert.ok(range < taste, '音太高应该罚得更重')
})

// 存量判断不能因为词表变大就悄悄失效
test('拆分前写下的 cantSing 仍然等同于「音太高」', () => {
  assert.equal(artistScoreAfter('cantSing'), artistScoreAfter('tooHigh'))
})

test('两次「不是我的菜」比一次更重，但仍轻于两次「音太高」', () => {
  const entries = (verdict) => ({
    a: { verdict, at: NOW, title: '甲', artist: '米津玄師' },
    b: { verdict, at: NOW, title: '乙', artist: '米津玄師' },
  })
  const scoreWith = (verdict) =>
    rank([{ id: 9, title: '另一首', artist: '米津玄師', allPlays: 50 }], {
      feedbackIndex: buildFeedbackIndex({ entries: entries(verdict) }, NOW),
    })[0].score
  assert.ok(scoreWith('notMyTaste') < artistScoreAfter('notMyTaste'))
  assert.ok(scoreWith('tooHigh') < scoreWith('notMyTaste'))
})

// ------------------------------------------------------------
// Recent heat — what you've been into lately, not just this week
// ------------------------------------------------------------

test('heat: last month\'s obsession beats a 红心 nobody has played in ages', () => {
  const out = rank([
    { id: 1, title: '南京恋爱通告', artist: '银河快递', heat: 5, recentPlays: 9, liked: true },
    { id: 2, title: '老红心', artist: '某人', heat: 0, liked: true },
  ])
  assert.deepEqual(titles(out), ['南京恋爱通告', '老红心'])
  assert.equal(out[0].recentPlays, 9)
})

test('heat: an artist you\'ve been bingeing lifts their unplayed songs too', () => {
  const band = ['留白', '寄往未来的信', '日月同辉', '飞向你'].map((title, i) => ({
    id: 10 + i,
    title,
    artist: '银河快递',
    heat: 0.5,
  }))
  const out = rank([
    ...band,
    { id: 20, title: '没听过的红心', artist: '银河快递', heat: 0, liked: true },
    { id: 21, title: '别人的红心', artist: '某人', heat: 0, liked: true },
  ])
  const pos = (t) => titles(out).indexOf(t)
  assert.ok(pos('没听过的红心') < pos('别人的红心'))
  assert.ok(out.find((r) => r.title === '没听过的红心').why.recentArtist > 0.6)
})

test('heat: a cache from before heat existed still ranks on week plays', () => {
  const out = rank([
    { id: 1, title: '本周听过', artist: '甲', weekPlays: 3 },
    { id: 2, title: '没听过', artist: '乙', weekPlays: 0 },
  ])
  assert.deepEqual(titles(out), ['本周听过', '没听过'])
})
