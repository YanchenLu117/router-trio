/**
 * pool-schema: L0 model abstraction for the router ensemble.
 *
 * Pools are OPTIONAL. With an empty pools.json every lane inherits the
 * session route: any OpenAI-compatible model runs the whole pipeline as a
 * self-ensemble. When lanes are configured they move which endpoint a role
 * uses — nothing else in the preset knows about models.
 *
 *   pools.json shape (v3):
 *     {
 *       "lanes": {
 *         "pro":  { "provider": "", "model": "" },   // quality-carrying roles
 *         "fast": { "provider": "", "model": "" }    // high-frequency roles
 *       },
 *       "caps": { "maxWorkers": 3, "maxRounds": 5 },
 *       "dynamic": {                               // OPTIONAL — dynamic lanes
 *         "preferred": { "provider": "", "model": "" },  // probe target
 *         "fallback":  { "provider": "", "model": "" },  // saturated/down route
 *         "maxInFlight": { "pro": 1, "fast": 1 },  // preferred spawns per probe window
 *         "probeTimeoutMs": 3000,                  // TTFT budget for the probe
 *         "cooldownMs": 30000                      // min interval between probes
 *       }
 *     }
 *
 * Dynamic lanes: the bootstrap probes `preferred` (1-token ping, TTFT budget)
 * at fan-out phases and writes `~/.dsh/router-ultra/lanes-live.json` carrying
 * the chosen pair per lane plus a spawn budget. The mounting preset's
 * agentOptions resolver (a per-launch function) consumes that file: budget > 0
 * routes to the chosen pair and decrements; budget exhausted (or no live file)
 * falls back to static lanes. Preferred healthy → quality model takes the
 * lane up to maxInFlight concurrent spawns per window; saturated/down → the
 * fallback pair serves everything. Manual override still wins: env pairs
 * (ROUTER_LANE_*) bypass the live file entirely.
 *
 * Role → lane policy (v3, the AAR roles): evaluator / verifier /
 * integrator / controller / advocate / judge prefer `pro` (few, deep,
 * quality-carrying calls); librarian / researcher / monitor / deviladv
 * prefer `fast` (many, parallel, per-round calls). The inherited lane is
 * the session's own route (relay).
 *
 * Outcomes: every finished worker/verifier run may append one line to
 * `<stateDir>/outcomes.ndjson`; the status tool reads the tail for a
 * per-(provider,model,role) success ledger. The hill-climb leaderboard is
 * the evolution signal: one NDJSON line per scored candidate per round.
 * Quality is learned from records, never guessed from names.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

export const POOL_MEMBER_KEYS = ['provider', 'model']

export const DEFAULT_CAPS = { maxWorkers: 3, maxRounds: 5 }

/** Parse one `{"provider","model"}` member; null when malformed. */
function member(src) {
  if (src && typeof src === 'object' && typeof src.provider === 'string' && typeof src.model === 'string'
    && src.provider !== '' && src.model !== '') {
    return { provider: src.provider, model: src.model }
  }
  return null
}

/** Parse the optional `dynamic` block; null when absent or malformed
 *  (malformed never fatal — dynamic off, static lanes keep serving). */
export function parseDynamic(src) {
  if (!src || typeof src !== 'object') return null
  const preferred = member(src.preferred)
  const fallback = member(src.fallback)
  if (preferred === null || fallback === null) return null
  const clamp = (v, lo, hi, dflt) => {
    const x = Number(v)
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.floor(x))) : dflt
  }
  const flightSrc = src.maxInFlight && typeof src.maxInFlight === 'object' ? src.maxInFlight : {}
  const flight = (name) => {
    const x = Number(flightSrc[name])
    return Number.isFinite(x) ? Math.min(8, Math.max(0, Math.floor(x))) : 1
  }
  return {
    preferred,
    fallback,
    maxInFlight: { pro: flight('pro'), fast: flight('fast') },
    probeTimeoutMs: clamp(src.probeTimeoutMs, 500, 60000, 3000),
    cooldownMs: clamp(src.cooldownMs, 0, 600000, 30000),
  }
}

/** Validate and normalize a raw pools document. Unknown fields are dropped;
 *  malformed members are discarded lane by lane, never fatal. */
export function normalizePools(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const lanes = {}
  for (const name of ['pro', 'fast']) {
    const m = member(src.lanes?.[name])
    if (m !== null) lanes[name] = m
  }
  const capsSrc = src.caps && typeof src.caps === 'object' ? src.caps : {}
  const { maxWorkers, maxRounds } = DEFAULT_CAPS
  const n = (v, fallback) => {
    const x = Number(v)
    return Number.isFinite(x) && x >= 1 ? Math.floor(x) : fallback
  }
  return {
    lanes,
    caps: {
      maxWorkers: n(capsSrc.maxWorkers, maxWorkers),
      maxRounds: n(capsSrc.maxRounds, maxRounds),
    },
    dynamic: parseDynamic(src.dynamic),
  }
}

/** Read pools.json. Every failure (missing file, bad JSON) returns the
 *  empty pool: self-ensemble, never a crash. */
export function loadPools(filePath) {
  try {
    return normalizePools(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return { lanes: {}, caps: { ...DEFAULT_CAPS }, dynamic: null }
  }
}

export const RELAY_LANE = 'relay'

/** Lane pick for a role: 'pro' | 'fast' | 'relay' (relay = inherit session). */
export function laneFor(role, pools) {
  const lanes = pools?.lanes ?? {}
  switch (role) {
    case 'judge':
    case 'verifier':
    case 'integrator':
    case 'advocate':
    case 'evaluator':
    case 'controller':
      return lanes.pro ? 'pro' : lanes.fast ? 'fast' : RELAY_LANE
    case 'librarian':
    case 'researcher':
    case 'monitor':
    case 'deviladv':
      return lanes.fast ? 'fast' : lanes.pro ? 'pro' : RELAY_LANE
    default:
      return RELAY_LANE
  }
}

/** State root: DSH_HOME, else ~/.dsh; persistent state belongs to the ultra
 *  preset's pipeline only (standard/spec never persist). */
export function stateRoot() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'router-ultra')
}

export function statePath(part, sessionId) {
  const ext = part === 'outcomes' || part === 'leaderboard' ? 'ndjson' : 'json'
  return join(stateRoot(), `${part}-${String(sessionId).replaceAll('/', '_')}.${ext}`)
}

/** Append one outcome line. Best-effort: failures are silent, never fatal. */
export function appendOutcome(sessionId, entry) {
  try {
    const p = statePath('outcomes', sessionId)
    mkdirSync(dirname(p), { recursive: true })
    appendFileSync(p, JSON.stringify({ at: Date.now(), ...(entry ?? {}) }) + '\n', 'utf8')
  } catch { /* bookkeeping only */ }
}

/** Read the outcome tail (last `limit` lines) for a session. */
export function loadOutcomes(sessionId, limit = 500) {
  return readNdjsonTail(statePath('outcomes', sessionId), limit)
}

/** Append one hill-climb leaderboard line: a scored candidate. Best-effort. */
export function appendLeaderboardEntry(sessionId, entry) {
  try {
    const p = statePath('leaderboard', sessionId)
    mkdirSync(dirname(p), { recursive: true })
    appendFileSync(p, JSON.stringify({ at: Date.now(), ...(entry ?? {}) }) + '\n', 'utf8')
  } catch { /* bookkeeping only */ }
}

/** Read the leaderboard tail (last `limit` scored candidates). */
export function loadLeaderboard(sessionId, limit = 100) {
  return readNdjsonTail(statePath('leaderboard', sessionId), limit)
}

/** Best candidates so far, best first. A candidate is { score, round, ... };
 *  score is the all-criteria closed fraction (geometric-mean analog kept by
 *  the evaluator); disqualified/cheating entries are filtered out unless
 *  requested. */
export function topCandidates(rows, limit = 3) {
  return rows
    .filter((r) => r && typeof r.score === 'number' && r.verdict !== 'CHEATING' && r.verdict !== 'DISQUALIFIED')
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

function readNdjsonTail(path, limit) {
  try {
    const text = readFileSync(path, 'utf8')
    return text.split('\n').filter((l) => l.trim() !== '').slice(-limit).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

/** Per-(provider,model,role) success ledger from the outcome tail. */
export function laneScores(rows) {
  const by = new Map()
  for (const r of rows) {
    if (!r.provider || !r.model) continue
    const key = `${r.provider}/${r.model}:${r.role ?? 'worker'}`
    const s = by.get(key) ?? { provider: r.provider, model: r.model, role: r.role ?? 'worker', ok: 0, n: 0 }
    s.n += 1
    if (r.ok === true) s.ok += 1
    by.set(key, s)
  }
  return [...by.values()].sort((a, b) => (a.ok / a.n) - (b.ok / b.n) || a.n - b.n)
}

/** Compact summary for dev_router_status. */
export function formatPools(pools, outcomes = []) {
  const lanes = pools?.lanes ?? {}
  const parts = []
  if (lanes.pro) parts.push(`pro=${lanes.pro.provider}/${lanes.pro.model}`)
  if (lanes.fast) parts.push(`fast=${lanes.fast.provider}/${lanes.fast.model}`)
  if (parts.length === 0) parts.push('no lanes configured — every worker inherits the session route (self-ensemble)')
  const dyn = pools?.dynamic
  if (dyn) {
    parts.push(`dynamic preferred=${dyn.preferred.provider}/${dyn.preferred.model}`
      + ` fallback=${dyn.fallback.provider}/${dyn.fallback.model}`
      + ` maxInFlight(pro/fast)=${dyn.maxInFlight.pro}/${dyn.maxInFlight.fast}`)
  }
  const scores = laneScores(outcomes)
  if (scores.length > 0) {
    const top = scores.slice(0, 3)
      .map((s) => `${s.role}:${s.provider}/${s.model}=${Math.round((100 * s.ok) / s.n)}%(${s.n})`)
    parts.push(`outcomes=${top.join(' ')}`)
  }
  return parts.join(' | ')
}

/** Compact leaderboard summary for dev_router_status. */
export function formatLeaderboard(rows) {
  const top = topCandidates(rows, 3)
  if (top.length === 0) return 'no scored candidates yet'
  return top
    .map((c) => `r${c.round ?? '?'}:${c.lens ?? c.method ?? 'candidate'}=${Number(c.score).toFixed(3)}${c.verdict ? `(${c.verdict})` : ''}`)
    .join(' ')
}
