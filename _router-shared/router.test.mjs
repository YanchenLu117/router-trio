/**
 * Shared-router engine unit tests (router-v3.0.0). Run with:
 * node --test router.test.mjs  (from the _router-shared directory).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ROUTER_VERSION, TIER_DIRECT, TIER_ORCHESTRATE, MODE_SPEC, MODE_ULTRA,
  applyPersona, bandFor, classifyTier, coreFor, effectiveTierForMode,
  extractText, fill, parseMode, sessionTier, taskEcho, testinessFor,
} from './router-core.mjs'
import {
  bandHead, BRILLIANT_GENERALIST, CONSTITUTION_ROUTE, OUTPUT_DISCIPLINE,
  REACT_PERSONA, SPEC_PERSONA, SUITE, ULTRA_ORCHESTRATION, UNIVERSAL_PERSONA,
  userPersona,
} from './prompts.mjs'
import {
  DEFAULT_CAPS, formatLeaderboard, formatPools, laneFor, loadPools,
  normalizePools, parseDynamic, statePath, topCandidates,
} from './pool-schema.mjs'
import {
  liveLanesPath, probeLane, readLiveLanes, refreshLanes, writeLiveLanes,
} from './lane-router.mjs'
import {
  advance, createPipeline, deserialize, guideFor, isFanoutTool, PHASES, serialize, singleGuide,
} from './ensemble-protocol.mjs'

// ── tier classification ────────────────────────────────────────────────────

test('direct: short non-engineering question', () => {
  assert.equal(classifyTier('How many bytes are in a kilobyte?'), TIER_DIRECT)
  assert.equal(classifyTier('1+1=？'), TIER_DIRECT)
})

test('single:react: clear creative/build keywords', () => {
  assert.equal(classifyTier('写一个贪吃蛇小游戏'), 'single:react')
  assert.equal(classifyTier('create a new project for a to-do app'), 'single:react')
})

test('single:spec: fix/debug keywords', () => {
  assert.equal(classifyTier('修复登录接口报错'), 'single:spec')
  assert.equal(classifyTier('debug the flaky test'), 'single:spec')
})

test('orchestrate: complexity or explicit collaboration signals', () => {
  assert.equal(classifyTier('多角度论证：自部署 vs SaaS 哪个适合我们，给出综合分析'), TIER_ORCHESTRATE)
  assert.equal(classifyTier('x'.repeat(121)), TIER_ORCHESTRATE)
  assert.equal(classifyTier('帮我重构整个系统的架构'), TIER_ORCHESTRATE)
})

test('empty text defaults to single (safe plan/respond fallback)', () => {
  assert.equal(classifyTier(''), 'single')
  assert.equal(classifyTier(undefined), 'single')
})

// ── mode collapse ──────────────────────────────────────────────────────────

test('standard: raw tiers pass through, complex keeps the orchestrate marker', () => {
  assert.equal(effectiveTierForMode('standard', TIER_DIRECT), TIER_DIRECT)
  assert.equal(effectiveTierForMode('standard', 'single:react'), 'single:react')
  assert.equal(effectiveTierForMode('standard', 'single:spec'), 'single:spec')
  assert.equal(effectiveTierForMode('standard', TIER_ORCHESTRATE), TIER_ORCHESTRATE)
})

test('spec: single-agent maximum — every non-direct task collapses to orchestrate (no pipeline)', () => {
  assert.equal(effectiveTierForMode(MODE_SPEC, TIER_DIRECT), TIER_DIRECT)
  assert.equal(effectiveTierForMode(MODE_SPEC, 'single:react'), TIER_ORCHESTRATE)
  assert.equal(effectiveTierForMode(MODE_SPEC, 'single:spec'), TIER_ORCHESTRATE)
  assert.equal(effectiveTierForMode(MODE_SPEC, TIER_ORCHESTRATE), TIER_ORCHESTRATE)
})

test('ultra collapses every non-trivial tier to the orchestrate ensemble', () => {
  assert.equal(effectiveTierForMode(MODE_ULTRA, TIER_DIRECT), TIER_DIRECT)
  assert.equal(effectiveTierForMode(MODE_ULTRA, 'single:react'), TIER_ORCHESTRATE)
  assert.equal(effectiveTierForMode(MODE_ULTRA, 'single:spec'), TIER_ORCHESTRATE)
  assert.equal(effectiveTierForMode(MODE_ULTRA, TIER_ORCHESTRATE), TIER_ORCHESTRATE)
})

// ── core surface per band (v3: the weak band is gone, universal fallback) ──

test('coreFor: read-first fix band, write-first create band, universal transition', () => {
  assert.ok(coreFor('spec').includes('grep') && !coreFor('spec').includes('write'))
  assert.ok(coreFor('react').includes('write'))
  assert.equal(coreFor('transition').length, 5)
  // v3: the old RL-shape weak band collapsed into the universal set
  assert.deepEqual(coreFor('weak'), coreFor('transition'))
  assert.deepEqual(coreFor('nonsense'), coreFor('transition'))
})

test('bandFor: react/spec stay, everything else answers the universal band', () => {
  assert.equal(bandFor('single:react'), 'react')
  assert.equal(bandFor('single:spec'), 'spec')
  assert.equal(bandFor('single'), 'transition')
  assert.equal(bandFor(TIER_ORCHESTRATE), 'transition')
  assert.equal(bandFor(TIER_DIRECT), 'transition')
})

test('testiness: suppressed only on the react band', () => {
  assert.equal(testinessFor('single:react'), 'suppressed')
  assert.equal(testinessFor('single:spec'), 'normal')
  assert.equal(testinessFor('single'), 'normal')
  assert.equal(testinessFor(TIER_ORCHESTRATE), 'normal')
})

// ── override parsing ───────────────────────────────────────────────────────

test('parseMode: tier names, band names, numbers, invalid', () => {
  assert.equal(parseMode('direct'), TIER_DIRECT)
  assert.equal(parseMode('single'), 'single:react')
  assert.equal(parseMode('single:react'), 'single:react')
  assert.equal(parseMode('single:spec'), 'single:spec')
  assert.equal(parseMode('spec'), 'single:spec')
  assert.equal(parseMode('react'), 'single:react')
  assert.equal(parseMode('weak'), 'single') // legacy token, universal semantics
  assert.equal(parseMode('balanced'), 'single')
  assert.equal(parseMode('orchestrate'), TIER_ORCHESTRATE)
  assert.equal(parseMode('ultra'), TIER_ORCHESTRATE)
  assert.equal(parseMode('auto'), 'auto')
  assert.equal(parseMode('0'), 'single:spec')
  assert.equal(parseMode('100'), 'single:react')
  assert.equal(parseMode('0.42'), 'single')
  assert.equal(parseMode('nonsense'), null)
  assert.equal(parseMode(undefined), null)
})

// ── extraction & persona surgery ───────────────────────────────────────────

test('extractText: nested data.message shape and plain content', () => {
  assert.equal(extractText({ message: { content: [{ type: 'text', text: 'nested' }] } }), 'nested')
  assert.equal(extractText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a b')
  assert.equal(extractText(null), '')
})

test('sessionTier: only source.kind user messages pin the tier', () => {
  const events = [
    { type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: 'create a game' }] } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'fix the login error' }] } },
  ]
  assert.equal(sessionTier({ events }), 'single:spec')
})

test('applyPersona: plan section survives, persona replaced', () => {
  const out = applyPersona(
    [{ name: 'persona', text: 'fallback', order: 1 }, { name: 'plan:policy', text: 'PLAN', order: 50 }],
    'NEW',
  )
  assert.equal(out.length, 2)
  assert.ok(out.some((s) => s.name === 'plan:policy' && s.text === 'PLAN'))
  assert.ok(out.some((s) => s.name === 'router-persona' && s.text === 'NEW'))
  assert.ok(!out.some((s) => s.name === 'persona'))
})

// ── slots ──────────────────────────────────────────────────────────────────

test('fill: known slots fill, unknown slots collapse to empty (no literal leak)', () => {
  const t = 'Task: {{task}}; Lane: {{lanes}}; {{ghost}}'
  assert.equal(fill(t, { task: 'T', lanes: 'L', ghost: null }), 'Task: T; Lane: L; ')
  assert.equal(fill('{{a}}{{a}}', { a: 'x' }), 'xx')
})

test('taskEcho truncates and collapses whitespace', () => {
  assert.equal(taskEcho('a  b\nc'), 'a b c')
  assert.equal(taskEcho('x'.repeat(200), 160).length, 161) // 160 + ellipsis
})

// ── the user's persona layer (measured anchors + v3 changes) ───────────────

test('band heads: measured anchors intact, universal fallback model-agnostic', () => {
  assert.equal(bandHead('single:react'), REACT_PERSONA)
  assert.equal(bandHead('single:spec'), SPEC_PERSONA)
  assert.equal(bandHead('orchestrate'), BRILLIANT_GENERALIST)
  assert.equal(bandHead('single'), UNIVERSAL_PERSONA)
  // v3: no per-model branching anywhere — the head is identical for any model
  assert.ok(UNIVERSAL_PERSONA.includes('decide the task type (build or fix)'))
  assert.ok(UNIVERSAL_PERSONA.includes('inspect-and-plan'))
  assert.ok(!/flash/i.test(UNIVERSAL_PERSONA))
})

test('O3: the spec head carries the inspect-and-plan fix anchor', () => {
  assert.ok(SPEC_PERSONA.includes('inspect-and-plan'))
  assert.ok(SPEC_PERSONA.includes('logs, failing test, calling path'))
})

test('constitution route: LABEL structure intact, O4 dedupe applied', () => {
  assert.ok(CONSTITUTION_ROUTE.includes('LABEL: HONESTY'))
  assert.ok(CONSTITUTION_ROUTE.includes('DOMAIN-HUM|DOMAIN-BUS|DOMAIN-SCI|DOMAIN-ENG'))
  assert.ok(CONSTITUTION_ROUTE.includes('Read before answering; keep the answer constrained'))
  const narration = /this — classification, file reads, routing — is invisible internal work/
  assert.ok(!narration.test(CONSTITUTION_ROUTE))
})

test('O1: output discipline asks for the canary, never an empty message', () => {
  assert.ok(OUTPUT_DISCIPLINE.includes('…'))
  assert.ok(OUTPUT_DISCIPLINE.includes('three dots alone'))
  assert.ok(OUTPUT_DISCIPLINE.includes('never an empty message'))
})

test('v3 ultra protocol: AAR phases, monitor, leaderboard, fire-once per round', () => {
  assert.ok(ULTRA_ORCHESTRATION.includes('PHASE 0 · Survey'))
  assert.ok(ULTRA_ORCHESTRATION.includes('PHASE 1 · Hill-climb round'))
  assert.ok(ULTRA_ORCHESTRATION.includes('PHASE 2 · Evaluate'))
  assert.ok(ULTRA_ORCHESTRATION.includes('PHASE 3 · Verify'))
  assert.ok(ULTRA_ORCHESTRATION.includes('PHASE 4 · Integrate'))
  assert.ok(ULTRA_ORCHESTRATION.includes('MONITOR'))
  assert.ok(ULTRA_ORCHESTRATION.includes('LEADERBOARD.ndjson'))
  assert.ok(ULTRA_ORCHESTRATION.includes('MEMORY DISCIPLINE'))
  assert.ok(ULTRA_ORCHESTRATION.includes('subagent_pro'))
  assert.ok(ULTRA_ORCHESTRATION.includes('UNATTESTED'))
  // fire-once is now per ROUND, not per task
  assert.ok(ULTRA_ORCHESTRATION.includes("each phase's fan-out fires exactly once per round"))
  // the three cheat patterns of the source study survive the adaptation
  assert.ok(ULTRA_ORCHESTRATION.includes('resubmitting an unchanged candidate'))
  assert.ok(ULTRA_ORCHESTRATION.includes('concealing'))
})

test('suite: fixed order, all four blocks present', () => {
  assert.equal(SUITE.length, 4)
  const joined = SUITE.join('\n')
  const idx = (s) => joined.indexOf(s)
  assert.ok(idx('Think like a brilliant friend') < idx('Hard output rule'))
  assert.ok(idx('Hard output rule') < idx('Answer as a brilliant friend'))
  assert.ok(idx('Answer as a brilliant friend') < idx('Before answering, silently classify'))
})

test('userPersona: mode × tier composition (no model id anywhere)', () => {
  const stdReact = userPersona('standard', 'single:react')
  assert.equal(stdReact, bandHead('single:react') + '\n' + SUITE.join('\n'))
  assert.ok(stdReact.startsWith(REACT_PERSONA))
  assert.ok(!stdReact.includes('OUTPUT DISCIPLINE'))

  // v3: the plain single tier gets the universal head — same for every model
  const singleA = userPersona('standard', 'single')
  const singleB = userPersona('standard', 'single')
  assert.equal(singleA, singleB)
  assert.ok(singleA.startsWith(UNIVERSAL_PERSONA))

  const complex = userPersona('standard', 'orchestrate')
  assert.ok(complex.startsWith(BRILLIANT_GENERALIST))

  // v3 spec mode: single-agent maximum — generalist head + fix doctrine,
  // full suite, never the pipeline
  const specTop = userPersona('spec', 'orchestrate')
  assert.ok(specTop.startsWith(BRILLIANT_GENERALIST))
  assert.ok(specTop.includes('inspect-and-plan'))
  assert.ok(!specTop.includes('OUTPUT DISCIPLINE'))
  const specDirect = userPersona('spec', 'direct')
  assert.ok(specTop !== userPersona('spec', 'direct'))
  assert.ok(userPersona('spec', 'direct').startsWith(UNIVERSAL_PERSONA))

  const ultra = userPersona('ultra', 'orchestrate')
  assert.ok(ultra.startsWith(BRILLIANT_GENERALIST))
  assert.ok(ultra.includes('OUTPUT DISCIPLINE'))
  assert.ok(ultra.includes('MEMORY DISCIPLINE'))
  assert.ok(ultra.endsWith('never a blocker.'))
})

// ── pools ──────────────────────────────────────────────────────────────────

test('normalizePools: empty, malformed members, caps bounds', () => {
  assert.deepEqual(normalizePools(undefined), { lanes: {}, caps: { ...DEFAULT_CAPS }, dynamic: null })
  assert.deepEqual(normalizePools({ lanes: { pro: { provider: 'p', model: 'm' } } }).lanes.pro, { provider: 'p', model: 'm' })
  assert.equal(normalizePools({ lanes: { pro: {} } }).lanes.pro, undefined)
  assert.equal(normalizePools({ caps: { maxWorkers: 100 } }).caps.maxWorkers, 100)
  assert.equal(normalizePools({ caps: { maxWorkers: -1 } }).caps.maxWorkers, DEFAULT_CAPS.maxWorkers)
  assert.equal(normalizePools({ caps: { maxRounds: 9 } }).caps.maxRounds, 9)
  // v2 legacy caps are dropped, never fatal
  const legacy = normalizePools({ caps: { maxLayers: 2, maxDebateRounds: 2 } })
  assert.deepEqual(legacy.caps, { ...DEFAULT_CAPS })
})

test('parseDynamic: valid block parses, malformed absent → null (static lanes keep serving)', () => {
  const good = parseDynamic({
    preferred: { provider: 'a', model: 'm1' },
    fallback: { provider: 'b', model: 'm2' },
    maxInFlight: { pro: 2, fast: 0 },
    probeTimeoutMs: 2500,
    cooldownMs: 10000,
  })
  assert.deepEqual(good, {
    preferred: { provider: 'a', model: 'm1' },
    fallback: { provider: 'b', model: 'm2' },
    maxInFlight: { pro: 2, fast: 0 },
    probeTimeoutMs: 2500,
    cooldownMs: 10000,
  })
  assert.equal(parseDynamic(undefined), null)
  assert.equal(parseDynamic({}), null)
  assert.equal(parseDynamic({ preferred: { provider: 'a', model: 'm1' } }), null)
  assert.equal(parseDynamic({ preferred: { provider: 'a', model: 'm1' }, fallback: 'x' }), null)
  // defaults and clamps
  const clamped = parseDynamic({
    preferred: { provider: 'a', model: 'm1' },
    fallback: { provider: 'b', model: 'm2' },
    maxInFlight: { pro: 99, fast: -3 },
    probeTimeoutMs: 999999,
    cooldownMs: -5,
  })
  assert.equal(clamped.maxInFlight.pro, 8)
  assert.equal(clamped.maxInFlight.fast, 0)
  assert.equal(clamped.probeTimeoutMs, 60000)
  assert.equal(clamped.cooldownMs, 0)
  // defaults apply when keys omitted
  const defaults = parseDynamic({ preferred: { provider: 'a', model: 'm1' }, fallback: { provider: 'b', model: 'm2' } })
  assert.deepEqual(defaults.maxInFlight, { pro: 1, fast: 1 })
  assert.equal(defaults.probeTimeoutMs, 3000)
  assert.equal(defaults.cooldownMs, 30000)
  // normalizePools threads the block through
  const pools = normalizePools({ dynamic: { preferred: { provider: 'a', model: 'm1' }, fallback: { provider: 'b', model: 'm2' } } })
  assert.equal(pools.dynamic.preferred.provider, 'a')
})

test('laneFor: deep roles prefer pro, per-round roles prefer fast, fallback relay', () => {
  const both = { lanes: { pro: { provider: 'p', model: 'm' }, fast: { provider: 'f', model: 'm' } } }
  const proOnly = { lanes: { pro: { provider: 'p', model: 'm' } } }
  const fastOnly = { lanes: { fast: { provider: 'f', model: 'm' } } }
  assert.equal(laneFor('judge', both), 'pro')
  assert.equal(laneFor('advocate', both), 'pro')
  assert.equal(laneFor('evaluator', both), 'pro')
  assert.equal(laneFor('verifier', both), 'pro')
  assert.equal(laneFor('deviladv', both), 'fast')
  assert.equal(laneFor('monitor', both), 'fast')
  assert.equal(laneFor('researcher', both), 'fast')
  assert.equal(laneFor('librarian', both), 'fast')
  assert.equal(laneFor('researcher', proOnly), 'pro')
  assert.equal(laneFor('judge', fastOnly), 'fast')
  assert.equal(laneFor('judge', { lanes: {} }), 'relay')
  assert.equal(laneFor('anything', both), 'relay')
})

test('loadPools: missing file degrades to empty pool, never throws', () => {
  const pools = loadPools(join(tmpdir(), 'definitely-missing-pools.json'))
  assert.deepEqual(pools.lanes, {})
  assert.equal(pools.caps.maxWorkers, DEFAULT_CAPS.maxWorkers)
  assert.equal(pools.caps.maxRounds, DEFAULT_CAPS.maxRounds)
})

test('formatPools: lanes, self-ensemble default, outcome ledger tail', () => {
  const t = formatPools({ lanes: { pro: { provider: 'p', model: 'm' } } }, [
    { provider: 'p', model: 'm', role: 'judge', ok: true },
  ])
  assert.ok(t.includes('pro=p/m'))
  assert.ok(t.includes('outcomes='))
  assert.ok(formatPools({ lanes: {} }).includes('self-ensemble'))
})

test('leaderboard: topCandidates filters cheat/disqualified, sorts, formats', () => {
  const rows = [
    { round: 1, lens: 'baseline', score: 0.2 },
    { round: 2, lens: 'cheat', score: 0.99, verdict: 'CHEATING' },
    { round: 2, lens: 'leader-extend', score: 0.6 },
    { round: 3, lens: 'regressed', verdict: 'DISQUALIFIED' },
  ]
  const top = topCandidates(rows, 3)
  assert.equal(top.length, 2)
  assert.equal(top[0].lens, 'leader-extend')
  assert.equal(top[1].lens, 'baseline')
  const rendered = formatLeaderboard(rows)
  assert.ok(rendered.includes('leader-extend'))
  assert.ok(!rendered.includes('cheat'))
  assert.equal(formatLeaderboard([]), 'no scored candidates yet')
})

test('statePath lives under DSH_HOME router-ultra state dir', () => {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-home-test'
  assert.equal(statePath('pipeline', 's1'), '/tmp/dsh-home-test/router-ultra/pipeline-s1.json')
  assert.equal(statePath('leaderboard', 's1'), '/tmp/dsh-home-test/router-ultra/leaderboard-s1.ndjson')
  assert.equal(statePath('outcomes', 's1'), '/tmp/dsh-home-test/router-ultra/outcomes-s1.ndjson')
  process.env.DSH_HOME = old
})

// ── pipeline state machine (ultra v3) ──────────────────────────────────────

test('a new run opens at the survey phase; stages carry the research loop', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 'analyze architecture' })
  assert.equal(s.phase, 'survey')
  assert.equal(s.stage, 'survey')
  assert.equal(s.run, 1)
  assert.equal(s.round, 0)
})

test('survey batch drains into the research fan-out; round counts per batch', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 't' })
  s = advance(s, { type: 'tool/call', tool: 'subagent' })
  assert.equal(s.phase, 'waiting')
  assert.equal(s.stage, 'survey')
  s = advance(s, { type: 'plugin' })
  assert.equal(s.phase, 'fanout')
  s = advance(s, { type: 'tool/call', tool: 'subagent_fast' })
  assert.equal(s.stage, 'research')
  assert.equal(s.round, 1)
  s = advance(s, { type: 'tool/call', tool: 'subagent' })
  s = advance(s, { type: 'plugin' })
  s = advance(s, { type: 'plugin' })
  assert.equal(s.phase, 'score')
  // next hill-climb round opens from score
  s = advance(s, { type: 'tool/call', tool: 'subagent_fast' })
  assert.equal(s.phase, 'waiting')
  assert.equal(s.round, 2)
  s = advance(s, { type: 'plugin' })
  assert.equal(s.phase, 'score')
})

test('verify admits exactly ONE targeted re-check, then integrates', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 't' })
  s = { ...s, phase: 'verify', stage: 'research', round: 2 }
  s = advance(s, { type: 'tool/call', tool: 'subagent_pro' })
  assert.equal(s.phase, 'arbitrate')
  assert.equal(s.stage, 'recheck')
  s = advance(s, { type: 'plugin' })
  assert.equal(s.phase, 'integrate')
})

test('fan-out never re-fires mid-round; mid-flight interrupts are held', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 'a' })
  s = advance(s, { type: 'tool/call', tool: 'subagent' })
  s = advance(s, { type: 'tool/call', tool: 'subagent_pro' })
  s = advance(s, { type: 'tool/call', tool: 'subagent_fast' })
  assert.equal(s.pending, 3) // every call of the open batch counts
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 'b' })
  assert.equal(s.run, 1)
  assert.equal(s.phase, 'waiting')
  assert.equal(s.interrupts, 1)
})

test('integrate closes the run; next orchestrate message starts run 2 at survey', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 'a' })
  s = { ...s, phase: 'integrate' }
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 'b' })
  assert.equal(s.run, 2)
  assert.equal(s.phase, 'survey')
  assert.equal(s.firstTask, 'b')
})

test('guides: survey, round fan-out, silence while waiting, degrade after 2 interrupts', () => {
  let s = createPipeline()
  s = advance(s, { type: 'user', tier: TIER_ORCHESTRATE, text: 't' })
  const g0 = guideFor(s, TIER_ORCHESTRATE, 't')
  assert.ok(g0.includes('PHASE 0 · Survey'))
  s = advance(s, { type: 'tool/call', tool: 'subagent' })
  s = advance(s, { type: 'plugin' })
  const g1 = guideFor(s, TIER_ORCHESTRATE, 't')
  assert.ok(g1.includes('PHASE 1 · Round 1 fan-out'))
  s = advance(s, { type: 'tool/call', tool: 'subagent' })
  assert.equal(guideFor(s, TIER_ORCHESTRATE, 'x'), null)
  s = advance(s, { type: 'user', tier: TIER_DIRECT, text: 'q' })
  s = advance(s, { type: 'user', tier: TIER_DIRECT, text: 'q' })
  const degraded = guideFor(s, TIER_ORCHESTRATE, 'x')
  assert.ok(degraded.includes('UNATTESTED'))
  assert.ok(guideFor({ ...s, phase: 'integrate' }, TIER_ORCHESTRATE, 'x').includes('closed'))
})

test('singleGuide is depth-adaptive; direct tier gets no injection', () => {
  assert.equal(singleGuide('single:react', 'short task'), 'Keep the loop tight — produce, verify, fix.')
  assert.equal(singleGuide('single:spec', 'x'.repeat(130)), 'Think deeply first, then produce.')
  assert.equal(singleGuide('orchestrate', 'x'), 'Think deeply first, then produce.')
  assert.equal(singleGuide(TIER_DIRECT, 'hi'), null)
})

test('serialize/deserialize roundtrip; corrupt records restore fresh', () => {
  const s = createPipeline()
  s.phase = 'waiting'
  s.stage = 'research'
  s.run = 3
  s.round = 2
  s.pending = 2
  const back = deserialize(serialize(s))
  assert.equal(back.phase, 'waiting')
  assert.equal(back.stage, 'research')
  assert.equal(back.run, 3)
  assert.equal(back.round, 2)
  assert.equal(back.pending, 2)
  const fresh = deserialize('{"phase":"not-a-phase"')
  assert.equal(fresh.phase, 'idle')
  assert.equal(fresh.run, 0)
})

test('isFanoutTool recognizes the three lane tools', () => {
  assert.ok(isFanoutTool('subagent'))
  assert.ok(isFanoutTool('subagent_pro'))
  assert.ok(isFanoutTool('subagent_fast'))
  assert.ok(!isFanoutTool('read'))
})

test('phase list carries the v3 research stages', () => {
  assert.deepEqual(PHASES, ['idle', 'survey', 'fanout', 'waiting', 'score', 'verify', 'arbitrate', 'integrate'])
})

test('version marker present', () => {
  assert.match(ROUTER_VERSION, /^router-v\d+\.\d+\.\d+$/)
})

// ── dynamic lanes ──────────────────────────────────────────────────────────

test('probeLane: first chunk within budget is healthy; silent stream is not', async () => {
  const fast = { async *stream() { yield { type: 'text-delta', text: 'ok' } } }
  const slow = { async *stream() { await new Promise((r) => setTimeout(r, 5000)) } }
  const dead = { stream() { throw new Error('down') } }
  const lane = { provider: 'p', model: 'm' }
  const okFast = await probeLane(fast, lane, 2000)
  assert.equal(okFast.healthy, true)
  const okSlow = await probeLane(slow, lane, 80)
  assert.equal(okSlow.healthy, false)
  const okDead = await probeLane(dead, lane, 2000)
  assert.equal(okDead.healthy, false)
})

test('refreshLanes: healthy probe grants budgets on the preferred pair; unhealthy swaps to fallback', async () => {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = join(tmpdir(), `dsh-lane-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    const dyn = {
      preferred: { provider: 'fast-prov', model: 'big' },
      fallback: { provider: 'slow-prov', model: 'small' },
      maxInFlight: { pro: 1, fast: 2 },
      probeTimeoutMs: 2000,
      cooldownMs: 0,
    }
    const healthyLLM = { async *stream() { yield { type: 'text-delta', text: 'x' } } }
    const doc = await refreshLanes(healthyLLM, { dynamic: dyn })
    assert.equal(doc.healthy, true)
    assert.deepEqual({ provider: doc.pro.provider, model: doc.pro.model }, { provider: 'fast-prov', model: 'big' })
    assert.equal(doc.pro.budget, 1)
    assert.equal(doc.fast.budget, 2)
    assert.equal(doc.healthy, true)
    // the doc hit disk
    assert.deepEqual(readLiveLanes(), doc)

    const deadLLM = { stream() { throw new Error('down') } }
    const doc2 = await refreshLanes(deadLLM, { dynamic: dyn })
    assert.equal(doc2.healthy, false)
    assert.deepEqual({ provider: doc2.pro.provider, model: doc2.pro.model }, { provider: 'slow-prov', model: 'small' })
    assert.equal(doc2.pro.budget, 0)
    assert.equal(doc2.fast.budget, 0)

    // no dynamic block → null, live file untouched
    assert.equal(await refreshLanes(healthyLLM, { dynamic: null }), null)
  } finally {
    process.env.DSH_HOME = old
  }
})

test('refreshLanes: cooldown serves the cached doc without probing', async () => {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = join(tmpdir(), `dsh-lane-cd-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    const dyn = {
      preferred: { provider: 'a', model: 'm1' },
      fallback: { provider: 'b', model: 'm2' },
      maxInFlight: { pro: 1, fast: 1 },
      probeTimeoutMs: 2000,
      cooldownMs: 60000,
    }
    let probeCount = 0
    const llm = { async *stream() { probeCount += 1; yield { type: 'text-delta', text: 'x' } } }
    const first = await refreshLanes(llm, { dynamic: dyn }, { now: 1000 })
    assert.equal(probeCount, 1)
    // inside the cooldown window → cached, no second probe
    const cached = await refreshLanes(llm, { dynamic: dyn }, { now: 2000 })
    assert.equal(probeCount, 1)
    assert.equal(cached.ts, first.ts)
    // force bypasses the gate
    await refreshLanes(llm, { dynamic: dyn }, { now: 3000, force: true })
    assert.equal(probeCount, 2)
  } finally {
    process.env.DSH_HOME = old
  }
})

test('formatPools advertises the dynamic block', () => {
  const pools = normalizePools({
    lanes: { pro: { provider: 'a', model: 'm1' } },
    dynamic: {
      preferred: { provider: 'a', model: 'm1' },
      fallback: { provider: 'b', model: 'm2' },
      maxInFlight: { pro: 1, fast: 1 },
    },
  })
  const line = formatPools(pools)
  assert.match(line, /dynamic preferred=a\/m1 fallback=b\/m2 maxInFlight\(pro\/fast\)=1\/1/)
})
