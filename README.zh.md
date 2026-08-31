# Router Trio

**DeepSeek Harness（DSH）的三套任务路由 preset —— 一个共享引擎、三种挂载人格、模型无关。**

每条任务在第一条真实用户消息上完成一次分类并路由到匹配的工作方式：零开销直答、专注单智能体、或一个自进化的多智能体研究集成（对可运行验收标准做 hill-climb，直至平台期）。三套 preset 只在「如何把分类坍缩到引擎实际驱动的 tier」上不同，其余全部逻辑（分类、人格、工具面手术、集成状态机、lane 解析）都在同一个共享引擎里。

## 三套 preset

| Preset | 定位 | 行为 |
|---|---|---|
| `router-standard` | 日常 | tier 直通：`direct`（短问答，不动工具面）/ `single:react`（动手做者，写优先工具）/ `single:spec`（检修者，读优先工具）；首次工具调用后恢复完整目录；复杂任务给 generalist 人格 + 深想引导。从不 fan-out。 |
| `router-spec` | 单智能体满血 | 所有非平凡任务拿到 generalist 头 + fix doctrine + 首轮即完整工具目录。一个专注 agent，从不 fan-out。 |
| `router-ultra` | 自进化研究集成 | 所有非平凡任务跑 AAR 式协议：librarian 调研 → 每轮并行 researcher + integrity monitor → 以持久化 leaderboard 做执行落地评分 → held-out 对抗验证 → 整合。轮次直至平台期或 `caps.maxRounds`——token 不是约束。 |

在 `~/.dsh/settings.yaml` 里切换：

```yaml
agent-presets:
  default: router-standard   # 或 router-spec / router-ultra
```

## Ultra 协议（AAR 衍生）

改编自 Anthropic 的 Automated Alignment Researcher harness。连续性放在 objective 工作区文件（`BRIEF.md`、`SURVEY.md`、`LEADERBOARD.ndjson`、`FORUM.md`），从不在不断增长的上文窗口里。

- **PHASE 0 · Survey** — 2–3 个 librarian 一条消息发出：ground-truth 侦察（验收标准变成可运行检查 + 当前基线）· 先验工作 · 分解 + 风险图。
- **PHASE 1 · Hill-climb** — 每轮恰好一次 fan-out：k 个全新会话 researcher + 1 个 integrity monitor；researcher 写方法小论文、**执行**方法、返回 claim sheet；monitor 在执行前审计三种作弊模式。
- **PHASE 2 · Evaluate** — 执行落地：逐条跑检查验证 claim；全准则门（任一准则回退即出局）；追加 leaderboard；平台期或到轮次上限 → 验证。
- **PHASE 3 · Verify** — pro lane 上单个 verifier：换位攻击、结构性找茬、复算所有承重数字。
- **PHASE 4 · Integrate** — 合并共识、按推理裁决、每个不可解 P0 一次定向复查、附审计注记。

## 模型无关的 lane

`router-ultra/pools.json` 决定哪个端点服务哪个角色。lane 为空时所有 worker 继承会话路由——任意 OpenAI 兼容模型以**自集成**方式跑完整流水线。可选 `dynamic` 块在 fan-out 阶段用 1-token ping（TTFT 预算）探测首选端点，饱和/宕机自动回退静态 lane；env 变量对（`ROUTER_LANE_PRO` 等）优先于一切。见 `router-ultra/pools.example.json`。

## Persona 层

路由决定任务**怎么做**，persona 层决定干活时智能体**怎么表现**。三件套，一个纪律：

1. **引擎内 persona**（`_router-shared/prompts.mjs`）——按 tier 组装的头部（动手做者 / 检修者 / 通才）+ engagement 套件（思维方式、硬性输出规则、回答质量、constitution 路由、输出纪律），ultra 再叠加完整研究协议。
2. **行为宪法**（`persona/constitution.md`）——从 Anthropic 公开的 Claude 宪法（CC0）**逐字引用**、按性能增益原则精选的条款集，带 `[LABEL: …]` 索引；精选原则、LABEL 路由方案与领域映射为原创。引擎的 `CONSTITUTION_ROUTE` 按需 grep：复杂/专业问题只读对应章节，常识性任务从不打开。与 persona 冲突时以本文件为准（final constitutional authority）。
3. **用户级纪律**（`persona/AGENTS.md`）——与 preset 无关、注入每个会话的输出规范：推理收在 reasoning 通道、正文只放结论与结果、工具调用只走 tool_calls 机制、禁止轮询空转。

## 设计原则

1. **一个引擎，三种人格**——preset 是挂载点不是 fork，修复一处全局生效。
2. **构造上模型无关**——无硬编码模型；空池默认自集成。
3. **零框架导入**——只用 Node 内建，preset 从用户主目录解析。
4. **建议而非强制**——状态机只保证结构不变量（每轮一次 fan-out），研究阶段由模型驱动；插件观察、从不轮询。
5. **诚实署名**——组合行沿用 DeepSeek Harness Standard preset（MIT）；路由设计衍生自 `yjh051108/dsh-router-standard`（MIT）；ultra 协议改编自 Anthropic 的 Automated Alignment Researcher harness（2026）。

## 安装与测试

```bash
git clone https://github.com/YanchenLu117/router-trio.git
cp -R router-trio/router-standard router-trio/router-spec router-trio/router-ultra \
      router-trio/_router-shared ~/.dsh/.agent-presets/
cp router-trio/persona/constitution.md router-trio/persona/AGENTS.md ~/.dsh/
npm test    # node --test _router-shared/router.test.mjs（46 项单测）
```

## 许可

[MIT](LICENSE) © Yanchen Lu
