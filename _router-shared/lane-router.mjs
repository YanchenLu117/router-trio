/**
 * lane-router: dynamic lane resolution for the ultra preset.
 *
 * The pools.json `dynamic` block names a preferred model (probe target) and
 * a fallback (saturated/down route). At fan-out phases the bootstrap probes
 * the preferred endpoint — a 1-token ping raced against probeTimeoutMs; the
 * time to the FIRST streamed chunk is the queue-depth signal — and writes
 * `~/.dsh/router-ultra/lanes-live.json`:
 *
 *   { "ts": <ms>, "healthy": bool, "probeMs": <ms>,
 *     "pro":  { "provider": "...", "model": "...", "budget": <int> },
 *     "fast": { "provider": "...", "model": "...", "budget": <int> } }
 *
 * healthy → the preferred pair with budget = maxInFlight[lane];
 * saturated/down → the fallback pair with budget 0 (spawns fall through to
 * static lanes). The mounting preset's agentOptions resolver (a per-launch
 * function in agent.cordis.yml) consumes the file: budget > 0 → decrement
 * (sync read-modify-write, serialized on the event loop) and route to the
 * pair; otherwise the static pools.json lane serves. All failures are
 * best-effort: any error leaves the static lanes untouched.
 *
 * probes are cooldown-gated (cooldownMs) so a fan-out burst probes once;
 * `force` bypasses the gate (dev tooling). DSH_HOME relocates the state root.
 */

import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { stateRoot } from './pool-schema.mjs'

export const LIVE_FILE = 'lanes-live.json'

export function liveLanesPath() {
  return join(stateRoot(), LIVE_FILE)
}

export function readLiveLanes() {
  try {
    const doc = JSON.parse(readFileSync(liveLanesPath(), 'utf8'))
    return doc && typeof doc === 'object' ? doc : null
  } catch {
    return null
  }
}

export function writeLiveLanes(doc) {
  try {
    const p = liveLanesPath()
    mkdirSync(dirname(p), { recursive: true })
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(doc), 'utf8')
    renameSync(tmp, p)
    return true
  } catch {
    return false
  }
}

/**
 * Probe a lane endpoint: resolve on the first streamed chunk (TTFT), race
 * the stream against `timeoutMs`. Healthy = a chunk (any type) arrived in
 * time; a stream that errors or ends before emitting is unhealthy.
 */
export async function probeLane(llm, lane, timeoutMs) {
  const started = Date.now()
  let stream
  try {
    stream = llm.stream({
      provider: lane.provider,
      model: lane.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
      maxTokens: 1,
    })
  } catch {
    return { healthy: false, probeMs: 0 }
  }
  const firstChunk = (async () => {
    try {
      for await (const chunk of stream) {
        if (chunk !== undefined && chunk !== null) return true
      }
      return false
    } catch {
      return false
    }
  })()
  const timer = new Promise((resolve) => setTimeout(() => resolve('timeout'), timeoutMs))
  const won = await Promise.race([firstChunk, timer])
  return { healthy: won === true, probeMs: Date.now() - started }
}

/**
 * Refresh the live lane file. Returns the fresh (or cooldown-cached) doc,
 * or null when pools carry no dynamic block. `force` bypasses the cooldown.
 */
export async function refreshLanes(llm, pools, { force = false, now = Date.now() } = {}) {
  const dyn = pools?.dynamic
  if (!dyn) return null
  const prev = readLiveLanes()
  if (!force && prev && typeof prev.ts === 'number'
    && now - prev.ts < dyn.cooldownMs
    && prev.pro?.provider !== undefined && prev.fast?.provider !== undefined) {
    return prev
  }
  const { healthy, probeMs } = await probeLane(llm, dyn.preferred, dyn.probeTimeoutMs)
  const pair = healthy ? dyn.preferred : dyn.fallback
  const doc = {
    ts: now,
    healthy,
    probeMs,
    pro: { ...pair, budget: healthy ? dyn.maxInFlight.pro : 0 },
    fast: { ...pair, budget: healthy ? dyn.maxInFlight.fast : 0 },
  }
  writeLiveLanes(doc)
  return doc
}
