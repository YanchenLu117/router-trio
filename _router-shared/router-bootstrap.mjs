/**
 * router-bootstrap: the ONE shared engine behind the three router presets.
 *
 *   router-standard  daily driver — direct / single:react / single:spec
 *                    tiers; band-first tool surface, full catalog after the
 *                    first durable tool call; complex tasks get the spec
 *                    persona + a deep-think near-field guide. No pipeline.
 *   router-spec      engineering/implementation preset — every non-trivial
 *                    task becomes the react doer with the produce-verify-fix
 *                    loop (testiness suppressed). No pipeline.
 *   router-ultra     token-unlimited self-evolving preset — non-trivial
 *                    tasks run the AAR-style research ensemble (survey →
 *                    per-round researcher fan-out + integrity monitor →
 *                    execution-grounded scoring on a persisted leaderboard →
 *                    held-out adversarial verify → integrate), rounds until
 *                    plateau or caps.maxRounds, one fan-out per round.
 *                    Lanes come from pools.json (self-ensemble when
 *                    empty; any OpenAI-compatible model, zero hardcoding).
 *
 * Mechanics shared by all three (upstream fixes folded in):
 *   inbox/claimed   first REAL user message capture on the correct event;
 *                   transcript fallback for resumed sessions (non-user
 *                   sources filtered).
 *   agent/pre-step  near-field guidance injected INTO THE SAME REQUEST —
 *                   no second API call per message.
 *   parentSession   subagent sessions skip routing entirely: workers keep
 *                   the full composition.
 *   promotion       past the first tool/call the full catalog and every
 *                   prompt section return; identity never flips.
 *   plan mode       while the plan section is active, tool filtering is
 *                   suspended (read tools + exit_plan_mode stay reachable).
 *   session/disposed  per-session maps and pipeline records released.
 *
 * Zero framework imports on purpose; bare specifiers resolve from the user
 * home where `@deepseek-ai/*` is not installed. Node builtins only.
 */

import { writeFileSync } from 'node:fs'

import {
  TIER_DIRECT, TIER_ORCHESTRATE, MODE_SPEC, MODE_ULTRA, ROUTER_VERSION,
  applyPersona, bandFor, classifyTier, coreFor, effectiveTierForMode,
  extractText, parseMode, sessionTier, taskEcho, testinessFor,
} from './router-core.mjs'
import { BRILLIANT_GENERALIST, SUITE, userPersona } from './prompts.mjs'
import { formatPools, formatLeaderboard, laneFor, loadPools, loadLeaderboard, statePath } from './pool-schema.mjs'
import { readLiveLanes, refreshLanes } from './lane-router.mjs'
import { advance, createPipeline, guideFor, singleGuide } from './ensemble-protocol.mjs'

export const name = 'router-bootstrap'
export const inject = ['systemPrompt', 'tools', 'llm']

/** Minimal spec → JSON Schema compiler (same subset as defineTool's work). */
function toJsonSchema(spec) {
  const properties = {}
  const required = []
  for (const [key, meta] of Object.entries(spec || {})) {
    const prop = { type: meta.type }
    if (Array.isArray(meta.enum)) prop.enum = meta.enum
    if (meta.description) prop.description = meta.description
    properties[key] = prop
    if (meta.required) required.push(key)
  }
  return { type: 'object', properties, required, additionalProperties: false }
}

function textOfMessage(message) {
  return extractText({ content: message?.content })
}

export function apply(ctx, config) {
  const mode = config.routerMode === MODE_SPEC || config.routerMode === MODE_ULTRA
    ? config.routerMode
    : 'standard'

  // Lanes exist for ultra only; the pools file path resolves against the
  // mounting preset directory (the yml passes an absolute path).
  const pools = mode === MODE_ULTRA
    ? loadPools(typeof config.poolsFile === 'string' ? config.poolsFile : null)
    : { lanes: {}, caps: { maxWorkers: 3, maxLayers: 2, maxDebateRounds: 2 }, dynamic: null }

  /** Last dynamic-lane probe outcome, for dev_router_status display. */
  let lastLaneDoc = mode === MODE_ULTRA ? readLiveLanes() : null

  /** Per-session live state. All released on session/disposed. */
  const overrides = new Map() // session id -> tier token
  const agents = new Map() // session id -> Agent (live handle, in-process)
  const firstUserText = new Map() // session id -> first REAL user message
  const pipelines = new Map() // session id -> pipeline machine (ultra only)

  const savePipeline = (sid) => {
    if (mode !== MODE_ULTRA) return
    try { writeFileSync(statePath('pipeline', sid), JSON.stringify(pipelines.get(sid) ?? createPipeline())) } catch { /* best-effort */ }
  }

  function pipelineOf(session) {
    let p = pipelines.get(session.id)
    if (p === undefined) {
      p = createPipeline()
      pipelines.set(session.id, p)
    }
    return p
  }

  function tierOf(session, text) {
    const ov = overrides.get(session.id)
    if (ov !== undefined && ov !== 'auto') return effectiveTierForMode(mode, ov)
    const raw = classifyTier(text !== undefined && text !== '' ? text : firstUserText.get(session.id) ?? sessionTier(session))
    return effectiveTierForMode(mode, raw)
  }

    function accountForLane(role) {
    const lane = laneFor(role, pools)
    if (lane === 'pro') return pools.lanes.pro
    if (lane === 'fast') return pools.lanes.fast
    return null
  }

  function devLaneDisplay(agent) {
    const lane = accountForLane('controller')
    const primary = lane ?? { provider: agent.options?.provider, model: agent.options?.model }
    const parts = [`primary=${[primary.provider, primary.model].filter(Boolean).join('/') || 'inherited-session-route'}`]
    for (const [name, m] of Object.entries(pools.lanes)) {
      if (m) parts.push(`${name}=${m.provider}/${m.model}`)
    }
    return parts.join(' ')
  }

  // ── first REAL user message capture (correct event) ─────────────────────
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (agent?.session === undefined) return
    const sid = agent.session.id
    if (message?.source?.kind === 'user' && !firstUserText.has(sid)) {
      const text = textOfMessage(message).trim()
      if (text !== '') firstUserText.set(sid, text)
    }
  })

  // ── fallback capture + pipeline folding (session/event may not fire
  //    inside entry-local realms; it is OPTIONAL belt, not the suspenders) ─
  ctx.on('session/event', (session, event) => {
    if (session?.id === undefined) return
    if (event?.type === 'tool/call') {
      if (mode !== MODE_ULTRA) return
      const tool = event.data?.tool?.name
      const pipeline = pipelines.get(session.id)
      const hasSession = agents.has(session.id)
      if (tool !== undefined && pipeline !== undefined && hasSession) {
        const nextPipe = advance(pipeline, { type: 'tool/call', tool })
        Object.assign(pipeline, nextPipe)
        savePipeline(session.id)
      }
      return
    }
    if (event?.type !== 'user/message') return
    const data = event.data ?? {}
    if (data.source?.kind !== 'user') return
    if (firstUserText.has(session.id)) return
    const text = extractText(data).trim()
    if (text !== '') firstUserText.set(session.id, text)
  })

  // ── prompt assembly: role card + tier/plan tool surface ─────────────────
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    const agent = context?.agent
    if (agent === undefined) return assembled
    const session = agent.session
    agents.set(session.id, agent)
    // Subagent sessions skip routing entirely (workers stay whole).
    if (session.header?.parentSession !== undefined && session.header?.parentSession !== null) {
      return assembled
    }

    const sid = session.id
    const first = firstUserText.get(sid) ?? sessionTier(session)
    const tier = tierOf(session, first)
    const planActive = (assembled.sections ?? []).some((s) => /plan/i.test(s.name))
    const hasShell = (assembled.tools ?? []).some((t) => t.name === 'bash' || t.name === 'pwsh')
    const hasPromoted = Array.isArray(session.events) && session.events.some((e) => e.type === 'tool/call')

    // The user's persona layer, verbatim (see prompts.mjs).
    const sections = applyPersona(assembled.sections, userPersona(mode, tier))

    // Promoted: full catalog, full sections, contexts untouched.
    if (hasPromoted) return { ...assembled, sections }

    // Plan mode: plan rules bind harder than the router — no tool filtering.
    if (planActive) return { ...assembled, sections }

    // Direct (trivia) and standard-complex (generalist deep work) get the
    // full first-turn catalog.
    if (tier === TIER_DIRECT) return { ...assembled, sections }
    if (tier === 'orchestrate' && mode !== MODE_ULTRA) return { ...assembled, sections }

    let core
    if (tier === TIER_ORCHESTRATE) {
      core = ['subagent', 'subagent_pro', 'subagent_fast', 'read', 'write', 'glob', 'grep', 'str_replace_editor']
    } else {
      core = coreFor(bandFor(tier))
    }
    if (hasShell) core = [...core, 'bash', 'pwsh']
    const keep = new Set(core)
    const tools = (assembled.tools ?? []).filter((t) => keep.has(t.name))
    return { ...assembled, sections, tools }
  })

  // ── near-field guidance in the SAME request (no second API call) ────────
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next()
    if (agent?.session === undefined || decision.kind !== 'enter') return decision
    const session = agent.session
    if (session.header?.parentSession !== undefined && session.header?.parentSession !== null) {
      return decision
    }
    const sid = session.id

    if (mode === MODE_ULTRA) {
      const pipeline = pipelineOf(session)
      const doAdvance = (ev) => {
        const nextPipe = advance(pipeline, ev)
        Object.assign(pipeline, nextPipe)
        savePipeline(sid)
        return pipeline
      }
      for (const m of messages ?? []) {
        if (m?.source?.kind !== undefined && m.source.kind !== 'user'
          && m.source?.plugin !== 'router-bootstrap' && pipeline.phase === 'waiting') {
          // The router's own injected guide must NOT fold as a worker notice
          // (v3 fix: it used to eat one pending credit and flip the phase
          // before the workers were back).
          doAdvance({ type: 'plugin' })
        }
      }
      const userMsg = (messages ?? []).find((m) => m?.source?.kind === 'user')
      if (userMsg === undefined) return decision
      const msgText = textOfMessage(userMsg).trim()
      if (msgText === '') return decision
      if (!firstUserText.has(sid)) firstUserText.set(sid, msgText)
      const tier = tierOf(session, msgText)
      doAdvance({ type: 'user', tier, text: msgText })
      // Dynamic lanes: a fan-out is imminent in these phases — refresh the
      // probe (cooldown-gated inside refreshLanes) before workers spawn.
      if (['survey', 'fanout', 'score'].includes(pipeline.phase) && ctx.llm !== undefined) {
        try {
          const doc = await refreshLanes(ctx.llm, pools)
          if (doc !== null) lastLaneDoc = doc
        } catch { /* lanes keep their last state */ }
      }
      const guide = guideFor(pipeline, tier, msgText)
      if (guide === null || guide === undefined) return decision
      return {
        ...decision,
        messages: [
          ...decision.messages,
          {
            id: `router-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            role: 'user',
            source: { kind: 'plugin', plugin: 'router-bootstrap', form: 'notice', summary: guide },
            content: [{ type: 'text', text: guide }],
          },
        ],
      }
    } 

    const userMsg = (messages ?? []).find((m) => m?.source?.kind === 'user')
    if (userMsg === undefined) return decision
    const msgText = textOfMessage(userMsg).trim()
    if (msgText === '') return decision
    if (!firstUserText.has(sid)) firstUserText.set(sid, msgText)
    const tier = tierOf(session, msgText)
    const guide = singleGuide(tier, msgText)
    if (guide === null || guide === undefined) return decision
    return {
      ...decision,
      messages: [
        ...decision.messages,
        {
          id: `router-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          role: 'user',
          source: { kind: 'plugin', plugin: 'router-bootstrap', form: 'notice', summary: guide },
          content: [{ type: 'text', text: guide }],
        },
      ],
    }
  })

  // ── lifecycle: release per-session state ────────────────────────────────
  ctx.on('session/disposed', (session) => {
    if (session?.id === undefined) return
    savePipeline(session.id)
    pipelines.delete(session.id)
    firstUserText.delete(session.id)
    overrides.delete(session.id)
    agents.delete(session.id)
  })

  // ── router visibility & tuning (agent self-optimization) ────────────────
  const registerTool = (tool) => {
    ctx.effect(() => ctx.tools.register({
      ...tool,
      parameters: toJsonSchema(tool.parameters),
    }))
  }

  function currentSession() {
    const agent = ctx.get('agent')
    if (agent !== undefined && agent.session !== undefined) return agent.session
    const last = [...agents.values()].at(-1)
    return last?.session
  }

  function currentAgent() {
    const session = currentSession()
    return session === undefined ? undefined : [...agents.values()].find((a) => a.session === session)
  }

  registerTool({
    name: 'dev_router_status',
    description: 'Show this session\'s routing: task tier, lane model config (ultra), pipeline phase/run (ultra), task echo, override state, and engine version.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    execute() {
      const session = currentSession()
      if (session === undefined) return 'no agent session'
      const agent = currentAgent()
      const sid = session.id
      const first = firstUserText.get(sid) ?? sessionTier(session)
      const tier = tierOf(session, first)
      const lines = [
        `router=${ROUTER_VERSION} mode=${mode}`,
        `tier=${tier} (band=${bandFor(tier)}, testiness=${testinessFor(tier)})`,
        `override=${overrides.has(sid) ? overrides.get(sid) : 'no'}`,
      ]
      if (mode === MODE_ULTRA) {
        const pipeline = pipelineOf(session)
        lines.push(`lanes=${devLaneDisplay(agent)}`)
        lines.push(`pools=${formatPools(pools)}`)
        if (lastLaneDoc !== null) {
          const d = lastLaneDoc
          const age = Math.round((Date.now() - d.ts) / 1000)
          lines.push(`dynamic-lanes: healthy=${d.healthy} probe=${d.probeMs}ms (age ${age}s)`
            + ` pro=${d.pro.provider}/${d.pro.model} budget=${d.pro.budget}`
            + ` fast=${d.fast.provider}/${d.fast.model} budget=${d.fast.budget}`)
        }
        lines.push(`pipeline: phase=${pipeline.phase} stage=${pipeline.stage} run=${pipeline.run} round=${pipeline.round}/${pools.caps.maxRounds} pending=${pipeline.pending} interrupts=${pipeline.interrupts}`)
        lines.push(`leaderboard: ${formatLeaderboard(loadLeaderboard(sid))}`)
      }
      lines.push(`task=${taskEcho(first)}`)
      lines.push(`sessionModel=${[agent?.options?.provider, agent?.options?.model].filter(Boolean).join('/') || 'unknown'}`)
      return lines.join('\n')
    },
  })

  registerTool({
    name: 'dev_router_mode',
    description: 'Set this session\'s tier: direct / single / orchestrate / auto (or legacy band names and numbers). Applies from the next request.',
    parameters: {
      mode: { type: 'string', required: true, description: 'direct / single / orchestrate / auto (or legacy spec|weak|mixed|react, 0-100, 0.0-1.0)' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    execute(args) {
      const parsed = parseMode(args.mode)
      if (parsed === null) return `invalid mode "${args.mode}": use direct/single/orchestrate/auto (or legacy band names)`
      const session = currentSession()
      if (session === undefined) return 'no agent session'
      if (parsed === 'auto') overrides.delete(session.id)
      else overrides.set(session.id, parsed)
      const first = firstUserText.get(session.id) ?? sessionTier(session)
      return `tier=${tierOf(session, first)} (override=${overrides.has(session.id) ? 'yes' : 'no'}) — next request applies`
    },
  })

  registerTool({
    name: 'dev_mode_subagent',
    description: 'Run one task in a DIFFERENT tier than this session, in a fresh isolated context (own system prompt, no tools). Returns the answer text only; reasoning length is reported. Tiers: direct / single:react / single:spec / orchestrate / advocate / deviladv / judge / verifier / integrator.',
    parameters: {
      mode: { type: 'string', required: true, description: 'direct / single:react / single:spec / orchestrate / advocate / deviladv / judge / verifier / integrator' },
      task: { type: 'string', required: true, description: 'the task to hand to the isolated subagent' },
      maxTokens: { type: 'number', description: 'output cap (default 2048)' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) {
      const session = currentSession()
      const agent = session === undefined ? undefined : [...agents.values()].find((a) => a.session === session)
      if (agent === undefined || agent.options === undefined) return 'no agent route available'
      const { provider, model } = agent.options
      if (!provider || !model) return 'agent route missing provider/model'

      const argMode = String(args.mode ?? '').trim()
      let card
      if (argMode === 'generalist') {
        card = [BRILLIANT_GENERALIST, ...SUITE].join('\n')
      } else if (argMode === 'ultra' || argMode === 'orchestrate') {
        card = userPersona('ultra', 'orchestrate')
      } else {
        const tier = parseMode(argMode)
        if (tier === null) return `invalid mode "${args.mode}": use direct/single:react/single:spec/generalist/orchestrate`
        card = userPersona('standard', tier === 'auto' ? 'direct' : tier)
      }
      const maxTokens = Number(args.maxTokens || 2048)
      let text = ''
      let reasoningChars = 0
      try {
        const stream = ctx.llm.stream({
          provider,
          model,
          system: card,
          messages: [{ role: 'user', content: [{ type: 'text', text: String(args.task) }] }],
          maxTokens,
        })
        for await (const chunk of stream) {
          if (chunk.type === 'text-delta') text += chunk.text
          else if (chunk.type === 'reasoning-delta') reasoningChars += chunk.text.length
        }
      } catch (error) {
        return `subagent error: ${error && error.message ? error.message : String(error)}`
      }
      const head = text.slice(0, 3000)
      return `[mode-subagent ${argMode} | reasoning ${reasoningChars} chars]\n${head}${text.length > 3000 ? '\n…(truncated)' : ''}`
    },
  })
}
