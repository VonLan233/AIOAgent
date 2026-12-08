# AIOAgent

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc-sa/4.0/)

**本地多 Agent 协同工作台**：在一个网页里调度本机已登录的官方 CLI，包括 [Claude Code](https://docs.anthropic.com/en/docs/claude-code)（`claude`）、[Codex CLI](https://github.com/openai/codex)（`codex`）和 Google Antigravity CLI（`agy`），实现多模型「圆桌讨论」与「分工流水线」。

- **零额外 OAuth / API Key**：直接复用各 CLI 自己的官方登录态，不做任何凭据中转。
- **纯本地**：服务只监听 `127.0.0.1`，数据存放在项目目录下的 `.aioagent/data.json`。
- **省额度**：按阶段自动分级推理强度、关闭不必要的工具调用，并对上下文做预算截断（详见下文[省流 / 深度档位](#省流--深度档位)）。

---

## 功能

### 圆桌讨论（Roundtable）

- `@claude` / `@codex` / `@gemini`（或 `@agy`）可以定向点名，`@all` 召集全员。
- **多轮圆桌**：第 1 轮各自独立表态，第 2 轮交叉互评，第 3 轮由主持人综合成唯一可落地方案；轮次和主持人都可以配置。
- **并行直答**：各模型同时独立回答，不再互评。
- 正文、思考过程、CLI 工具调用都实时流式展示，可随时中止。
- 主持人给出的综合方案可以 **一键转入分工流水线**。

### 分工流水线（Pipeline）

- **AI 自动拆解**：输入目标后，由可用 CLI 自动规划 2–4 个步骤并分配模型；规划失败时回退到内置模板。
- 内置场景模板：开发新功能、改版 UI、排查 Bug、纯方案评审。
- 可以单独指定每一步的模型、角色指令、只读/可写权限，以及是否需要人工审批。
- **人工审批闸门**：可在暂停时编辑交接稿、带意见重做本步或跳过；审批使用乐观锁校验，过期的审批请求会被拒绝。
- 流水线完成后，可以基于最终审查结论 **发起新圆桌** 或 **新流水线**，继续迭代。

### 工作区

- 每个协作室绑定一个本地项目目录，并可在「只读」与「允许写入」之间切换。

---

## 环境要求

| 依赖 | 说明 |
|---|---|
| Node.js ≥ 20 | 运行服务端与构建前端 |
| `claude` | `npm install -g @anthropic-ai/claude-code`，然后执行 `claude` 完成登录 |
| `codex` | `npm install -g @openai/codex` 或 `brew install --cask codex`，然后执行 `codex` 完成登录 |
| `agy` | 安装官方 Antigravity CLI，确保 `~/.local/bin` 在 `PATH` 中，然后执行 `agy` 完成登录 |

三个 CLI 不必全部安装，工作台会自动检测并跳过缺失的 CLI。如果 CLI 不在 `PATH` 里，可以在左下角「本地官方 CLI 状态」中手动指定可执行文件路径。如果你使用的是旧版 `@google/gemini-cli`（`gemini`），也可以在这里把路径指向它，工作台会自动切换到兼容参数。

## 快速开始

```bash
npm install

# 开发模式：服务端 http://127.0.0.1:3847 + 前端 http://localhost:5173（已代理 /api 与 /ws）
npm run dev

# 生产模式：构建后单进程启动，访问 http://127.0.0.1:3847
npm run build
npm start
```

可用环境变量：`PORT`（默认 `3847`）、`HOST`（默认 `127.0.0.1`）。

> ⚠️ 服务没有鉴权，而且「允许写入」模式下 CLI 可以修改文件、执行命令，**请不要把 `HOST` 暴露到公网或局域网**。

---

## 省流 / 深度档位

圆桌工具栏中的「省流高效 / 深度推理」开关默认是 **省流**。各阶段传给 CLI 的参数如下：

| 阶段 | 推理强度（省流） | 推理强度（深度） | 工具 |
|---|---|---|---|
| 流水线 AI 自动拆解 | low | low | 关闭 |
| 第 2 轮交叉互评 | low | CLI 默认 | 关闭 |
| 主持人综合 | medium | CLI 默认 | 关闭 |
| 第 1 轮 / 定向回应 / 只读流水线步骤 | medium | CLI 默认 | 开启 |
| 可写流水线步骤（写代码） | CLI 默认 | CLI 默认 | 开启 |

每个 CLI 对应的参数：

- **Claude**：使用 `--effort <level>`；纯文本阶段追加 `--tools "" --disable-slash-commands`。不使用 `--bare`，因为它会跳过 OAuth/钥匙串，导致 claude.ai 登录态失效。
- **Codex**：用 `-c model_reasoning_effort="<level>"` 覆盖 `~/.codex/config.toml` 里的全局设置（例如 `xhigh`）。
- **AGY**：始终带 `--sandbox`，可写模式额外加 `--dangerously-skip-permissions`；推理强度用 `--effort` 控制；纯文本阶段追加 `--disable-slash-commands`，并在提示中要求它直接基于已提供的文本作答。

上下文预算（定义在 `server/src/orchestrator/context.ts` 的 `BUDGET`）：

- 历史消息只保留最近 6 条用户提问和结论类消息，单条最多 1200 字，合计最多 6000 字。
- 互评阶段，每个模型的输入最多 3500 字；综合阶段，每个模型最多 3000 字。
- 流水线交接时，紧邻的上一步最多传 6000 字，更早的步骤各压缩到 800 字摘要。
- 超长文本采用「保留开头 + 保留结尾」的方式截断，保证结论部分不丢。

---

## 项目结构

```
AIOAgent/
├── packages/shared/          # 前后端共享类型、WS 事件协议、Agent 目录
│   └── src/index.ts
├── server/                   # Fastify + WebSocket 服务端
│   └── src/
│       ├── index.ts          # HTTP 路由与 WS 广播入口
│       ├── types.ts          # CLI 适配器接口
│       ├── adapters/         # 各 CLI 的启动参数与 JSONL 流解析
│       │   ├── base.ts       #   进程管理、中止、环境变量清理
│       │   ├── claude.ts
│       │   ├── codex.ts      #   含模型不可用时的自动回退
│       │   ├── gemini.ts     #   agy（兼容 gemini-cli）
│       │   └── registry.ts   #   本机 CLI 检测与版本探测
│       ├── orchestrator/
│       │   ├── roundtable.ts #   圆桌调度、token 增量合批、工具日志上限
│       │   ├── pipeline.ts   #   流水线执行与审批
│       │   ├── planner.ts    #   AI 自动拆解与启发式回退
│       │   ├── context.ts    #   提示词构建、上下文预算、档位策略
│       │   └── templates.ts  #   内置流水线模板
│       ├── store/db.ts       # 本地 JSON 持久化（.aioagent/data.json）
│       └── __tests__/        # Vitest 单元测试
└── web/                      # React 19 + Vite + Tailwind CSS v4 前端
    └── src/
        ├── App.tsx           # 全局状态与 WS 事件归并（rAF 合批）
        ├── api.ts            # REST 客户端与自动重连 WS
        └── components/       # 圆桌、流水线、消息卡片、侧栏、CLI 状态面板
```

### 数据流

```
浏览器 ──REST──▶ Fastify ──spawn──▶ claude / codex / agy（stdout JSONL）
   ▲                                   │
   └──── WebSocket（增量 80ms 合批）◀── 适配器解析为统一事件
```

- `GET /api/rooms` 只返回房间摘要（`messages: []` 和 `messageCount`），完整历史要通过 `GET /api/rooms/:id` 按需获取。
- 服务端的 `message:delta` 按消息每 80ms 合并成一帧发送；前端再按 `requestAnimationFrame` 批量写入 React 状态。

---

## 开发

```bash
npm test          # 服务端单元测试（解析器、提示词预算、增量合批、CLI 参数）
npm run typecheck # 三个 workspace 全量类型检查
npm run build     # shared → server → web
```

`dev`、`test`、`typecheck` 会先自动构建 `packages/shared`。

## 常见问题

**`node: either --use-openssl-ca or --use-system-ca can be used, not both`**
这是 shell 里的 `NODE_OPTIONS` 冲突导致的。清空它之后再运行即可：`NODE_OPTIONS= npm start`。

**Codex 报 `model ... is not supported when using Codex with a ChatGPT account`**
说明 `~/.codex/config.toml` 中的 `model` 对当前账号不可用。适配器会自动回退到可用模型，但每次调用都会多一次失败请求，建议直接把 `model` 改成账号可用的模型。

**CLI 显示「未安装」**
先在终端里确认 `which claude codex agy` 能找到对应命令；找不到的话，在「本地官方 CLI 状态」面板中填写可执行文件的绝对路径。

## 许可协议

本项目采用 [知识共享 署名-非商业性使用-相同方式共享 4.0 国际许可协议（CC BY-NC-SA 4.0）](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) 授权，完整条款见 [LICENSE](LICENSE)。

- **署名**：使用或转载时须注明原作者 VonLan233 和本仓库链接。
- **非商业性使用**：不得用于商业目的。
- **相同方式共享**：基于本项目修改或二次创作的作品，须以相同协议发布。

如需商业授权，请通过 GitHub 联系作者。
