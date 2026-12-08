# AIOAgent · Codex · Claude · Gemini 协同工作台

本地开源多 Agent 协同工作台，直接调用本机官方 CLI（`claude`、`codex`、`gemini`），**不使用额外 OAuth 或 API Key 中转**，复用你已有的官方 CLI 登录态，在一个本地网页里实现多模型圆桌讨论与角色分工流水线。

## 核心特性

1. **零额外 OAuth，原生官方 CLI 驱动**
   - **Claude Code**：`claude -p --output-format stream-json --verbose --include-partial-messages --permission-prompts none`
   - **Codex CLI**：`codex exec --json --skip-git-repo-check -C <dir> -s read-only|workspace-write -`
   - **Gemini (AGY)**：优先调用官方 Antigravity CLI（`agy --output-format stream-json --disable-slash-commands --mode plan|accept-edits -p`），同时兼容回退到 `@google/gemini-cli`（`gemini`），支持 `@gemini` 和 `@agy` 点名
2. **圆桌讨论模式（Roundtable）**
   - 支持 `@claude` / `@codex` / `@gemini` / `@all` 快捷定向呼叫
   - 支持 **多轮深度圆桌**（第 1 轮独立表态 → 第 2 轮交叉互评挑刺 → 第 3 轮主持人共识汇总）与 **并行直答**
   - 实时流式输出正文、可折叠思考过程、CLI 工具调用记录，随时一键中止
   - 任意圆桌结论可 **一键转入分工流水线**
3. **分工流水线模式（Pipeline）**
   - 内置「三巨头完整研发流」「Claude + Codex 双核交付流」「三视角深度评审与审计」模板
   - 支持自由增删/排序步骤、指定负责模型、角色 Prompt、单步只读/可写权限
   - 支持 **人工审批闸门（Human-in-the-loop）**：暂停查看/编辑交接产物、填写意见重跑本步、跳过或确认移交下一步
4. **工作区与扩展预留**
   - 每个协作室可绑定本地项目目录，并切换「只读安全」与「允许写入」
   - 协议与界面已预留 **三栏并行对比（Compare）** 与 **Git Worktree 隔离** 扩展点

## 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 开发模式同时启动服务端 (3847) 与前端 (5173)
npm run dev

# 或构建生产包后单进程启动（访问 http://127.0.0.1:3847）
npm run build
npm start
```

## 接入 Gemini CLI（可选）

如果本机尚未安装官方 Gemini CLI，可随时在终端安装并登录：

```bash
npm install -g @google/gemini-cli
gemini
```

安装完成后，在工作台左下角「本地官方 CLI 状态」中点击 **重新检测本机 CLI** 即可自动启用。
