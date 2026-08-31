# Router Trio

**Three task-routing agent presets for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) — one shared engine, three mounted personalities, model-agnostic by construction.**

Every incoming task is classified once, on its first real user message, and routed to a fitting working style: zero-ceremony direct answers, a focused single agent, or a self-evolving multi-agent research ensemble that hill-climbs candidates against runnable acceptance checks until plateau. The presets differ only in how they collapse that classification onto the tiers their engine drives; everything else — classification, personas, tool-surface surgery, the ensemble state machine, lane resolution — lives in one shared engine.

## The three presets

| Preset | Role | Behavior |
|---|---|---|
| `router-standard` | Daily driver | Tiers pass through: `direct` (short Q&A, no tool-surface surgery), `single:react` (hands-on doer, write-first tools), `single:spec` (inspect-and-plan fixer, read-first tools). The full tool catalog returns after the first durable tool call; complex tasks get the generalist head and a deep-think guide. Never fans out. |
| `router-spec` | Single-agent maximum | Every non-trivial task gets the brilliant-generalist head, the fix doctrine, and the full tool catalog from turn one. One focused agent, deep-think guide, never fans out. |
| `router-ultra` | Self-evolving research ensemble | Every non-trivial task runs the AAR-style protocol (below): librarian survey → per-round parallel researchers with an integrity monitor → execution-grounded scoring on a persisted leaderboard → held-out adversarial verification → integration. Rounds continue until plateau or `caps.maxRounds` — tokens are not the constraint. |

Switch presets in `~/.dsh/settings.yaml`:

```yaml
agent-presets:
  default: router-standard   # or router-spec / router-ultra
```

## Architecture

```
                     ┌──────────────────────────────────────────────┐
                     │              _router-shared/                 │
                     │                                              │
                     │  router-core         tier classification,    │
                     │                      mode collapse,          │
                     │                      override parsing        │
                     │  prompts             persona layer (heads,   │
                     │                      engagement suite,       │
                     │                      the ultra protocol)     │
                     │  ensemble-protocol   pipeline state machine  │
                     │  pool-schema         lanes, caps, outcomes,  │
                     │                      leaderboard persistence │
                     │  lane-router         dynamic lane probing    │
                     │  router-bootstrap    the plugin entry +      │
                     │                      dev_router_* tools      │
                     │  router.test.mjs     46 unit tests            │
                     └──────────┬──────────┬──────────┬─────────────┘
                                │          │          │
                  router-standard   router-spec   router-ultra
                  shim + agent.yml  shim + yml    shim + yml + pools.json
```

Each preset directory is a thin mount: a one-line shim re-exporting the shared engine, an `agent.cordis.yml` composition, a `preset.yml` manifest — plus, for ultra, a `pools.json` lane configuration.

## Tier classification and mode collapse

The first REAL user message decides the tier (path commitment); ambiguous short text routes to `single`, anything complex routes to `orchestrate`. One host-side classifier — no model-side tier authority.

- `direct` — short, non-engineering Q&A. No tool-surface surgery.
- `single:react` — clear build/create intent → doer persona, write-first tools (`read`, `write`, `edit`).
- `single:spec` — clear fix/debug intent → inspector persona, read-first tools (`read`, `edit`, `glob`, `grep`).
- `orchestrate` — complex or explicitly collaborative work.

Mode collapse maps the raw tier onto what each preset actually drives:

| raw tier | `standard` | `spec` | `ultra` |
|---|---|---|---|
| `direct` | direct | direct | direct |
| `single:*` | passes through | generalist maximum | **ensemble** |
| `orchestrate` | generalist deep work (no pipeline) | generalist maximum | **ensemble** |

Subagent sessions skip routing entirely (workers keep the full composition); plan mode suspends tool filtering; the session's per-session state is released on dispose.

## The ultra protocol (AAR-derived)

Adapted from Anthropic's Automated Alignment Researcher harness. Continuity lives in objective workspace files (`BRIEF.md`, `SURVEY.md`, `LEADERBOARD.ndjson`, `FORUM.md`), never in a growing context window.

```
PHASE 0 · Survey       2–3 librarian workers, one message: ground-truth
                       recon (acceptance criteria as CONCRETE runnable
                       checks + current baselines) · prior art ·
                       decomposition + risk map  → BRIEF.md, SURVEY.md

PHASE 1 · Hill-climb   k fresh-session researchers + 1 integrity monitor,
                       ONE fan-out per round. Each researcher writes a
                       method mini-paper, EXECUTES it, and returns a claim
                       sheet; the monitor audits every mini-paper BEFORE
                       execution and disqualifies the three cheat patterns
                       (resubmitting unchanged candidates · shaping the
                       candidate to imitate the checks · concealing
                       rule-breaking steps).

PHASE 2 · Evaluate     Execution-grounded: every claim verified by running
                       the checks. All-criteria gate — a candidate that
                       regresses ANY acceptance criterion is disqualified.
                       Append LEADERBOARD.ndjson + FORUM.md. Plateau or
                       round ≥ caps.maxRounds → verify; else next round,
                       researchers extend the leader.

PHASE 3 · Verify       One verifier on the pro lane: swapped-stance attack
                       on the leader, structural gap-hunt, re-execution of
                       every load-bearing number and source. Unverified
                       stays unverified.

PHASE 4 · Integrate    Merge agreement, resolve disputes by reasoning, one
                       targeted re-check per unresolvable P0, attach the
                       audit note (rounds, methods, cheat flags,
                       unverified claims).
```

The state machine is advisory, not coercive: it guarantees exactly one fan-out per round (persisted per session, resume-safe), supplies the phase-appropriate near-field guide injected into the same request (no second API call), and degrades gracefully after repeated interrupts — a finished round on partial evidence, marked `UNATTESTED`, beats a hung one.

## Model-agnostic lanes

`router-ultra/pools.json` decides which endpoint serves which role. With empty lanes every worker inherits the session route — any OpenAI-compatible model runs the whole pipeline as a **self-ensemble**. Configured lanes move endpoints, nothing else:

```jsonc
{
  "lanes": {
    "pro":  { "provider": "...", "model": "..." },   // quality-carrying roles:
                                                      // verifier, judge, integrator…
    "fast": { "provider": "...", "model": "..." }    // high-frequency roles:
                                                      // librarian, researcher, monitor…
  },
  "caps": { "maxWorkers": 3, "maxRounds": 5 },
  "dynamic": {                                       // optional TTFT probing
    "preferred": { "provider": "...", "model": "..." },
    "fallback":  { "provider": "...", "model": "..." },
    "maxInFlight": { "pro": 1, "fast": 1 },
    "probeTimeoutMs": 3000,
    "cooldownMs": 30000
  }
}
```

Dynamic lanes probe the preferred endpoint at fan-out phases (a 1-token ping raced against `probeTimeoutMs`; time-to-first-chunk is the queue-depth signal), grant per-lane spawn budgets, and fall back to the static pair when saturated or down. Env pairs (`ROUTER_LANE_PRO` + `ROUTER_LANE_PRO_MODEL`, `ROUTER_LANE_FAST` + `ROUTER_LANE_FAST_MODEL`) override everything. See `router-ultra/pools.example.json`.

## The persona layer

Routing decides *how* a task is worked; the persona layer decides *how the agent behaves* while working it. Three pieces, one discipline:

1. **In-engine personas** (`_router-shared/prompts.mjs`) — per-tier heads (hands-on doer, inspect-and-plan fixer, brilliant generalist) assembled with the engagement suite (think style, hard output rule, answer quality, constitution routing, output discipline) and, for ultra, the full research-protocol prompt.
2. **Behavioral constitution** (`persona/constitution.md`) — a curated, `[LABEL: …]`-indexed selection of performance-relevant clauses, quoted verbatim from Anthropic's published Claude constitution (CC0). The curation, the LABEL routing scheme, and the domain mapping are original work. The engine's `CONSTITUTION_ROUTE` greps it on demand — complex or professional questions read only the relevant section, trivial ones never open the file. Where the constitution conflicts with the persona, the constitution wins (final constitutional authority).
3. **User-level discipline** (`persona/AGENTS.md`) — injected into every session regardless of preset: reasoning stays in the reasoning channel, visible text carries only conclusions and results, tool calls go exclusively through the function-calling mechanism, no polling loops.

## Design principles

1. **One engine, three personalities.** A preset is a mount point, not a fork — the shared engine carries all mechanics, so fixes land everywhere at once.
2. **Model-agnostic by construction.** No hardcoded models or per-model heads; lanes are provider/model pairs, and the empty-pool default is a self-ensemble of whatever the session already uses.
3. **Zero framework imports.** Node builtins only — the presets resolve from the user home, where `@deepseek-ai/*` is not installed.
4. **Advisory, not coercive.** The state machine guides and guarantees structural invariants (one fan-out per round); the model still drives the research phases. The plugin observes, never polls.
5. **Honest attribution.** Composition rows follow the DeepSeek Harness Standard preset (MIT); the routing design derives from `yjh051108/dsh-router-standard` (MIT); the ultra protocol is adapted from Anthropic's Automated Alignment Researcher harness ("Automated Researchers Can Reliably Mitigate Alignment Failures", 2026).

## Install

Requires a DSH installation (`~/.dsh`).

```bash
git clone https://github.com/YanchenLu117/router-trio.git
cp -R router-trio/router-standard router-trio/router-spec router-trio/router-ultra \
      router-trio/_router-shared ~/.dsh/.agent-presets/
cp router-trio/persona/constitution.md router-trio/persona/AGENTS.md ~/.dsh/
```

Then select the preset in `~/.dsh/settings.yaml` (`agent-presets.default`) and start a session. Self-tuning tools are available to the agent in every preset: `dev_router_status` (current tier, lanes, pipeline phase, leaderboard) and `dev_router_mode` (override the tier for this session: `direct` / `single` / `orchestrate` / `auto`, legacy band names, or 0–100).

## Tests

```bash
npm test    # node --test _router-shared/router.test.mjs
```

46 tests cover tier classification, mode collapse, persona assembly, pool normalization, dynamic-lane probing and cooldown, and the pipeline state machine (fan-out accounting, phase transitions, interrupt degradation).

## License

[MIT](LICENSE) © Yanchen Lu
