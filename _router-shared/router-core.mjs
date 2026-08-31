/**
 * router-core: model-agnostic tier classification for the ensemble preset.
 * Zero external imports (bare specifiers resolve from the user home, where
 * framework packages are not installed).
 *
 * TIERS (the v1 replacement for the numeric react↔spec continuum):
 *   direct       — short, non-engineering Q&A. No tool surface surgery.
 *   single       — ordinary build/fix work; band-classified persona. The
 *                  archival spec/react band axis survives only as a persona
 *                  hint inside this tier.
 *   orchestrate  — complex/ambiguous tasks; the ensemble pipeline.
 *
 * Classification follows the upstream measurement culture: the first REAL
 * user message decides the tier (path commitment), ambiguous or unmatched
 * short text is `single`, anything complex is `orchestrate` ("when in
 * doubt, run the pipeline" — the SIMPLE whitelist of the old ultra tier is
 * gone; one host-side classifier, no model-side tier authority).
 *
 * v3.0.0: the archival `weak` band is gone. It was a model-specific
 * optimum (per-model heads, an RL-shaped tool surface) and is replaced by
 * the universal `transition` set that serves every model and API.
 */

export const ROUTER_VERSION = 'router-v3.0.0'

export const TIER_DIRECT = 'direct'
export const TIER_SINGLE = 'single'
export const TIER_ORCHESTRATE = 'orchestrate'

/** Preset modes: one shared engine, three mounted personalities. */
export const MODE_STANDARD = 'standard'
export const MODE_SPEC = 'spec'
export const MODE_ULTRA = 'ultra'

/**
 * Mode collapse: how a preset mode maps the raw classification onto the
 * tiers its engine actually drives.
 *
 *   standard  daily driver: raw tiers pass through (single:react /
 *             single:spec), and a complex task keeps its marker —
 *             the engine gives it the brilliant-generalist head and full
 *             first-turn tools. The pipeline never runs here.
 *   spec      single-agent maximum (experiments): every non-direct task
 *             gets the generalist head + fix doctrine + FULL catalog, one
 *             focused agent, deep-think guide. Never fans out.
 *   ultra     token-unlimited self-evolving analysis: everything
 *             non-trivial runs the orchestrate research ensemble.
 */
export function effectiveTierForMode(mode, rawTier) {
  if (mode === MODE_ULTRA) return rawTier === TIER_DIRECT ? TIER_DIRECT : TIER_ORCHESTRATE
  if (mode === MODE_SPEC) {
    if (rawTier === TIER_DIRECT) return TIER_DIRECT
    return TIER_ORCHESTRATE
  }
  return rawTier
}

/** First-turn core tools for a band (shell is added by the plugin). The
 *  archival weak band is gone: unknown and plain-single tiers get the
 *  transition union — read-first enough to inspect, write-capable enough
 *  to act, on every model. */
export function coreFor(band) {
  switch (band) {
    case 'spec': return ['read', 'edit', 'glob', 'grep'] // read-first
    case 'react': return ['read', 'write', 'edit'] // write-first
    case 'transition': return ['read', 'write', 'edit', 'glob', 'grep'] // union
    default: return ['read', 'write', 'edit', 'glob', 'grep'] // universal fallback = transition
  }
}

/** Worker return envelope — convention shared by role cards and the status
 *  tool. Not machine-enforced (the orchestrator parses it); the ledger and
 *  dev_router_status render it. */
export const WORKER_ENVELOPE = {
  role: 'librarian|researcher|monitor|evaluator|advocate|deviladv|judge|verifier|integrator',
  objective: '',
  stance: '',
  key_claims: [{ claim: '', evidence: '', confidence: 0, check: '' }],
  open_questions: [],
  word_budget_reached: false,
}

const REACT_RE = /(开发|创建|写一个|生成|从零|做一个|游戏|网页|网站|构建|新项目|搭建|实现|做出|上线|落地|脚本|工具|应用|build|create|develop|generate|implement|new project)/gi
const SPEC_RE = /(修复|修一下|调试|重构|维护|排查|报错|出错|崩溃|优化|审查|review|fix|debug|refactor|maintain|repair|broken|error|为什么|异常|故障|迁移|升级|兼容)/gi

/** Complexity heuristic: long or architecturally-worded tasks are COMPLEX
 *  and the explicit orchestration signals route them into the pipeline. */
const COMPLEX_RE = /(重构|架构|全面|详细|设计|系统|优化|分析|survey|overview|architecture|refactor|comprehensive|detailed|design|system|optimize|analyze)/i
const ORCHESTRATE_RE = /(并行|多视角|多角度|多方案|综合分析|权衡|论证|对比分析|各个方面|architecture|trade-off|multiple perspectives|weigh|synthesize|comprehensive analysis|alternatives)/i

export function isComplexTask(text) {
  return typeof text === 'string' && (text.length > 120 || COMPLEX_RE.test(text))
}

function countHits(regex, text) {
  return [...text.matchAll(regex)].length
}

/**
 * Classify a task text into a tier:
 *   - orchestrate: complex OR explicit collaboration signals.
 *   - direct: short text with no engineering/verification/clustering signal.
 *   - single: everything else (build/fix with clear intent).
 */
export function classifyTier(text) {
  const t = typeof text === 'string' ? text.trim() : ''
  if (t === '') return TIER_SINGLE
  if (ORCHESTRATE_RE.test(t) || isComplexTask(t)) return TIER_ORCHESTRATE
  const react = countHits(REACT_RE, t)
  const spec = countHits(SPEC_RE, t)
  if (react === 0 && spec === 0) return TIER_DIRECT
  if (react > spec) return 'single:react'
  return 'single:spec'
}

/** Quantize a `single:*` tier back to the archival band; non-single tiers
 *  answer `transition` (the universal set — the weak band is retired).
 *  Kept for status displays and the mode-subagent tool. */
export function bandFor(tier) {
  if (tier === 'single:react') return 'react'
  if (tier === 'single:spec') return 'spec'
  return 'transition'
}

/** Test-suppression hint for the single tier (informational only). */
export function testinessFor(tier) {
  return bandFor(tier) === 'react' ? 'suppressed' : 'normal'
}

/** Parse an override token: tier names, the archival band names (mapped),
 *  numbers quantized on the old axis, or `auto` to clear. `weak` remains
 *  accepted as a legacy token and resolves to the plain single tier. */
export function parseMode(token) {
  if (token === undefined || token === null) return null
  const t = String(token).trim().toLowerCase()
  if (t === 'auto') return 'auto'
  if (t === 'direct' || t === 'answer') return TIER_DIRECT
  if (t === 'single:react' || t === 'single' || t === 'build' || t === 'react' || t === 'react-lean') return 'single:react'
  if (t === 'single:spec' || t === 'fix' || t === 'spec' || t === 'spec-lean') return 'single:spec'
  if (t === 'weak' || t === 'router' || t === 'balanced' || t === 'mixed') return TIER_SINGLE
  if (t === 'orchestrate' || t === 'ensemble' || t === 'ultra') return TIER_ORCHESTRATE
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  const m = clamp01(t.includes('.') ? n : n / 100)
  if (m < 0.2) return 'single:spec'
  if (m < 0.5) return TIER_SINGLE
  return 'single:react'
}

export function clamp01(v) {
  return Math.min(1, Math.max(0, Number(v) || 0))
}

/** Defensive unwrap of `data.message` nested shapes (plugin/ingest seeds). */
export function extractText(data) {
  if (!data) return ''
  const payload = data && typeof data.message === 'object' && data.message !== null ? data.message : data
  const content = Array.isArray(payload.content) ? payload.content : []
  return content.map((c) => (typeof c === 'string' ? c : (c.text ?? ''))).join(' ')
}

/** Per-session tier derived from durable events (resume-safe). Only
 *  source.kind === 'user' counts — plugin-injected messages never pin a
 *  tier (upstream v0.3.0 fix). */
export function sessionTier(session) {
  const events = session?.events
  const msgs = Array.isArray(events) ? events : []
  const first = msgs.find((e) => e.type === 'user/message' && e.data?.source?.kind === 'user')
  return classifyTier(extractText(first?.data))
}

/** Replace only the persona section of an assembled section list, keeping
 *  everything else — the plan-mode section above all. */
export function applyPersona(sections, personaText) {
  const rest = (sections || []).filter(
    (section) => section.name !== 'persona' && !/persona/i.test(section.name),
  )
  return [...rest, { name: 'router-persona', text: personaText, order: 0 }]
}

/** Slot filler: `{{name}}` groups resolve strictly against `slots`; unknown
 *  slots collapse to '' (never a literal template leak). */
export function fill(template, slots = {}) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (whole, key) => {
    const v = slots[key]
    return v === undefined || v === null ? '' : String(v)
  })
}

/** Task echo, truncated (upstream v1.19.1: every turn names the task). */
export function taskEcho(text, cap = 160) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > cap ? `${t.slice(0, cap)}…` : t
}
