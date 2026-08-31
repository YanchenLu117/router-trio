/**
 * ensemble-protocol: the pipeline state machine behind the orchestrate
 * tier. Pure transition logic here (unit-testable); persistence helpers
 * delegate to pool-schema paths.
 *
 * The machine's contract is ADVISORY, not coercive:
 *   - it guarantees a fan-out is issued exactly once per ROUND (v3: the
 *     self-evolving loop re-fans-out per round, never mid-round — the fix
 *     for the old "GUIDE_ULTRA re-fires every message" bug survives);
 *   - it supplies the phase-appropriate near-field guide at agent/pre-step;
 *   - it degrades the run after repeated interrupts instead of hanging.
 * The model still drives the research phases; the plugin observes, never
 * polls.
 *
 * Event inputs (pre-step, inbox/claimed, tool/call folding):
 *   { type:'user', tier, text }    real user message
 *   { type:'plugin' }              a non-user message in the step (a likely
 *                                  worker continuation notice)
 *   { type:'tool/call', tool }     a durable tool call by this session
 */

export const PHASES = ['idle', 'survey', 'fanout', 'waiting', 'score', 'verify', 'arbitrate', 'integrate']

export function createPipeline() {
  return {
    phase: 'idle',
    stage: 'idle', // what the current run is doing: survey | research | recheck | idle
    run: 0,
    round: 0,
    pending: 0,
    interrupts: 0,
    firstTask: '',
    startedAt: 0,
  }
}

export function isFanoutTool(tool) {
  return tool === 'subagent' || tool === 'subagent_pro' || tool === 'subagent_fast' || tool === 'subagent_fork'
}

/**
 * Advance the machine on one observable event.
 */
export function advance(state, ev) {
  const s = { ...state }
  switch (ev.type) {
    case 'user': {
      if (ev.tier === 'orchestrate') {
        if (s.phase === 'idle' || s.phase === 'integrate') {
          // The ONLY path that opens a new run: fresh session or a closed
          // run. A new orchestrate task re-enters at the survey phase.
          s.phase = 'survey'
          s.stage = 'survey'
          s.run += 1
          s.round = 0
          s.pending = 0
          s.interrupts = 0
          s.firstTask = ev.text ?? s.firstTask
          s.startedAt = Date.now()
        } else {
          // Mid-flight interrupt: hold, never re-fan-out.
          s.interrupts += 1
        }
      } else if (s.phase !== 'idle' && s.phase !== 'integrate') {
        // A direct/single question while the pipeline is mid-flight does NOT
        // abort it; the guide tells the model to hold it.
        s.interrupts += 1
      } else {
        s.phase = 'idle' // non-orchestrate task between runs clears the lens
      }
      return s
    }
    case 'plugin': {
      // A non-user step message while waiting (or while the verify re-check
      // is out) is a likely worker notice.
      const draining = s.phase === 'waiting' || s.phase === 'arbitrate'
      if (draining && s.pending > 0) s.pending -= 1
      if (draining && s.pending <= 0) {
        s.phase = s.stage === 'survey' ? 'fanout' : s.stage === 'recheck' ? 'integrate' : 'score'
      }
      return s
    }
    case 'tool/call': {
      // Count every fan-out call of the OPEN batch. A fan-out while the
      // batch is open lands in `waiting`; a NEW batch opens from `fanout`
      // (survey done → research round r+1), from `score` (the next
      // hill-climb round), or from `verify` (the ONE targeted re-check).
      if (!isFanoutTool(ev.tool)) return s
      switch (s.phase) {
        case 'survey':
          s.phase = 'waiting'
          s.pending += 1
          break
        case 'fanout':
          s.phase = 'waiting'
          s.stage = 'research'
          s.round += 1
          s.pending += 1
          break
        case 'waiting':
          s.pending += 1
          break
        case 'score':
          s.phase = 'waiting'
          s.stage = 'research'
          s.round += 1
          s.pending += 1
          break
        case 'verify':
          s.phase = 'arbitrate'
          s.stage = 'recheck'
          s.pending += 1
          break
        default:
          break
      }
      return s
    }
    default:
      return s
  }
}

/**
 * Near-field guide for the single tiers (standard/spec), in the user's own
 * words: the loop sentence from the react head, the deep-first line from
 * the universal head.
 */
export function singleGuide(tier, text) {
  if (tier === 'orchestrate') return 'Think deeply first, then produce.'
  if (typeof tier === 'string' && tier.startsWith('single')) {
    const complex = typeof text === 'string' && text.length > 120
    return complex
      ? 'Think deeply first, then produce.'
      : 'Keep the loop tight — produce, verify, fix.'
  }
  return null
}

/**
 * Near-field guide for the current step, phrased from the user's ULTRA v3
 * protocol. `null` means no injection — zero-cost guidance is a routing
 * decision, not silence.
 */
export function guideFor(state, tier, text) {
  if (tier === 'orchestrate') {
    const midFlight = state.phase !== 'idle' && state.phase !== 'integrate'
    if (midFlight && state.interrupts >= 2) {
      return `Router: second waiting turn is over — cease waiting. Synthesize the missing worker's stance yourself, mark it UNATTESTED, and continue through the protocol (a finished round on partial evidence beats a hung one).`
    }
    switch (state.phase) {
      case 'survey':
        return `Router: PHASE 0 · Survey — fan out 2-3 librarian workers NOW in one message (ground-truth recon with runnable acceptance checks + baselines, prior art, decomposition + risk map); have them write BRIEF.md and SURVEY.md under ~/.dsh/router-ultra/objectives/<task-slug>/ and return digests. Do not answer directly; end the turn after launching.`
      case 'fanout':
        if (state.pending === 0) {
          return `Router: PHASE 1 · Round ${state.round + 1} fan-out — k researchers (fast lane) + 1 monitor (fast lane) in ONE message. Each researcher is a FRESH session: it reads BRIEF/SURVEY/LEADERBOARD/FORUM, writes a method mini-paper, EXECUTES the method, and returns a claim sheet; the monitor audits every mini-paper for the three cheat patterns BEFORE execution. Do not answer directly; end the turn after launching.`
        }
        return null
      case 'waiting':
        return null
      case 'score':
        return `Router: the round's notices are in — PHASE 2 · Evaluate: verify every claim by execution, apply the all-criteria gate (any regressed criterion disqualifies), append LEADERBOARD.ndjson + FORUM.md. Plateau or round ≥ cap → verify the leader (PHASE 3); otherwise fan out the next round.`
      case 'verify':
        return `Router: PHASE 3 · Verify — one verifier on the pro lane: swapped-stance attack on the leader, structural gap-hunt, re-execution of load-bearing numbers and sources; unverified stays unverified.`
      case 'arbitrate':
        return `Router: the re-check is back — resolve every remaining P0 or mark it unresolvable, then integrate (PHASE 4).`
      case 'integrate':
        return `Router: previous run closed. A new task re-enters the protocol at PHASE 0; classify it silently — SIMPLE is answered directly, a fresh ORCHESTRATE starts with the survey.`
      default:
        return null
    }
  }
  if (tier && tier.startsWith('single')) return singleGuide(tier, text)
  return null
}

/** Serialize the machine for the per-session pipeline file. */
export function serialize(state) {
  return JSON.stringify(state ?? createPipeline())
}

/** Restore a machine record; any malformed record returns a fresh one. */
export function deserialize(text) {
  try {
    const raw = JSON.parse(text)
    if (!raw || typeof raw !== 'object') return createPipeline()
    return {
      ...createPipeline(),
      ...raw,
      phase: PHASES.includes(raw.phase) ? raw.phase : 'idle',
    }
  } catch {
    return createPipeline()
  }
}
