import {
  AGENT_CATALOG,
  isPipelineMessage,
  type AgentId,
  type CostProfile,
  type FileRef,
  type PipelineRun,
  type Room,
  type RoomMessage,
  type WorkspaceAccessMode,
} from '@aioagent/shared';
import type { ReasoningEffort } from '../types.js';

/**
 * Character budgets (CJK ≈ 1 token/char, so these are roughly token caps too).
 * ponytail: char-based, swap for a real tokenizer only if budgets prove too coarse.
 */
export const BUDGET = {
  historyMessages: 6,
  historyPerMessage: 1200,
  historyTotal: 6000,
  /** Same clip in critique AND synthesis so both prompts share a byte-identical prefix (prefix cache). */
  peerPerAgent: 2500,
  critiqueInSynthesis: 1200,
  goal: 4000,
  upstreamPrev: 6000,
  upstreamOlder: 800,
} as const;

/** Keep head + tail so conclusions at the end of a long answer survive. */
export function clip(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${t.slice(0, head)}\n…（中间省略 ${t.length - max} 字）…\n${t.slice(-tail)}`;
}

export type RunPhase = 'direct' | 'position' | 'critique' | 'synthesis' | 'pipeline' | 'planner';

export interface RunProfile {
  reasoningEffort?: ReasoningEffort;
  /** No tools at all: every input is already in the prompt */
  textOnly: boolean;
  /** Only read/search tools (Claude: Read,Grep,Glob) */
  readOnlyTools: boolean;
  /** Skip the user's MCP servers and plugins (their hooks/skills add ~8–20k tokens per call) */
  lean: boolean;
}

/**
 * Per-phase CLI cost tier.
 * - critique / synthesis / planner only read text we already pass in → no tools, lean, in every profile.
 * - eco: lower reasoning effort (except workspace-write), read-only toolset for read-only phases, lean env.
 * - deep: each CLI's own defaults and full user environment.
 */
export function resolveRunProfile(
  phase: RunPhase,
  accessMode: WorkspaceAccessMode,
  costProfile: CostProfile = 'eco'
): RunProfile {
  const textOnly = phase === 'critique' || phase === 'synthesis' || phase === 'planner';
  const eco = costProfile === 'eco';
  const lean = textOnly || eco;
  const readOnlyTools = !textOnly && eco && accessMode === 'read-only';
  if (phase === 'planner') return { reasoningEffort: 'low', textOnly, readOnlyTools, lean };
  if (!eco || accessMode === 'workspace-write') return { textOnly, readOnlyTools, lean };
  return { reasoningEffort: phase === 'critique' ? 'low' : 'medium', textOnly, readOnlyTools, lean };
}

/**
 * The ONLY system prompt sent to any CLI. It never varies by room, agent or phase, so each CLI's
 * system-prompt cache stays warm across every call. Per-call identity/task goes at the END of the
 * user prompt (see `buildRoleCard`), after the shared material, so prefixes stay identical too.
 */
export const STABLE_SYSTEM_PROMPT =
  '你在 AIOAgent 多模型协作工作台中发言。中文回复（代码与术语保留英文），直接、高信息密度，不客套、不复述题目。' +
  '用户消息末尾的【你的身份与任务】是本次调用的角色与要求，以它为准。';

export function withRoleCard(prompt: string, roleCard: string): string {
  return `${prompt}\n\n【你的身份与任务】\n${roleCard}`;
}

const MENTION_REGEX = /@(claude|codex|gemini|agy|all)\b/gi;

export function hasAllMention(input: string): boolean {
  return /@all\b/i.test(input);
}

export function parseMentions(input: string, enabledParticipants: AgentId[]): AgentId[] {
  const matches = input.matchAll(MENTION_REGEX);
  const found: AgentId[] = [];
  for (const m of matches) {
    const token = m[1].toLowerCase();
    if (token === 'all') {
      for (const p of enabledParticipants) {
        if (!found.includes(p)) found.push(p);
      }
    } else if (token === 'agy') {
      if (!found.includes('gemini')) found.push('gemini');
    } else if (token === 'claude' || token === 'codex' || token === 'gemini') {
      if (!found.includes(token)) found.push(token);
    }
  }
  return found;
}

/**
 * Recent history for a new turn. Only user prompts and "conclusion" messages (synthesis / direct)
 * are kept — round-1 positions and critiques are already folded into the synthesis.
 */
export function formatRecentHistory(messages: RoomMessage[], limit: number = BUDGET.historyMessages): string {
  const relevant = messages
    .filter(
      (m) =>
        !isPipelineMessage(m) &&
        m.sender !== 'system' &&
        m.status === 'done' &&
        m.content.trim().length > 0 &&
        m.roundPhase !== 'position' &&
        m.roundPhase !== 'critique'
    )
    .slice(-limit);

  if (relevant.length === 0) return '（无）';

  const blocks: string[] = [];
  let total = 0;
  // Walk newest → oldest so the total budget drops the oldest messages first
  for (let i = relevant.length - 1; i >= 0; i--) {
    const m = relevant[i];
    const who = m.sender === 'user' ? '用户' : AGENT_CATALOG[m.sender as AgentId].name;
    const block = `### ${who}\n${clip(m.content, BUDGET.historyPerMessage)}`;
    if (total + block.length > BUDGET.historyTotal && blocks.length > 0) break;
    blocks.unshift(block);
    total += block.length;
  }
  return blocks.join('\n\n');
}

/** Per-call identity + task; appended at the tail of the user prompt via `withRoleCard`. */
export function buildRoleCard(
  agentId: AgentId,
  room: Room,
  phase: 'direct' | 'position' | 'critique' | 'synthesis'
): string {
  const self = AGENT_CATALOG[agentId];
  const peerNames = room.roundtable.participants
    .filter((id) => id !== agentId)
    .map((id) => AGENT_CATALOG[id].name)
    .join('、');
  const who = `你是 ${self.name}（${self.defaultRole}），圆桌「${room.title}」${peerNames ? `，同场：${peerNames}` : ''}。`;
  const workspace = `工作区：${room.workspace.directory}（${room.workspace.accessMode === 'read-only' ? '只读，勿改文件' : '可读写'}）。`;
  const textOnly = '所需材料已全部在上方，直接基于文本作答，不要读取或检索工作区文件。';
  // Output tokens dominate per-call cost once input is cached; eco asks for a tight answer.
  const brevity =
    (room.roundtable.costProfile ?? 'eco') === 'eco'
      ? `\n省流模式：只写关键结论与理由，正文控制在 ${phase === 'synthesis' ? 1000 : 600} 字以内。`
      : '';

  if (phase === 'position') {
    return `${who}${workspace}\n第 1 轮 · 独立立场：独立给出核心判断、关键论据、风险与建议。${brevity}`;
  }
  if (phase === 'critique') {
    return `${who}${textOnly}\n第 2 轮 · 交叉互评（上方「${self.name}」的观点是你自己的）：1. 赞同的亮点；2. 盲区、错误假设或更优替代；3. 更新后的立场。只写增量，不复述原文。${brevity}`;
  }
  if (phase === 'synthesis') {
    return `${who}${textOnly}\n作为主持人融合全部发言模型的方案，输出唯一、可直接落地的最终方案，结构：\n1. **各家亮点吸收**（采纳了谁的哪些建议）\n2. **最终统一方案**（完整设计与关键规范）\n3. **关键分歧与取舍理由**\n4. **可执行分工与落地步骤**（谁做什么，便于转入分工流水线）${brevity}`;
  }
  return `${who}${workspace}\n直接回答当前议题。${brevity}`;
}

export function buildDirectOrPositionPrompt(userPrompt: string, historyMessages: RoomMessage[]): string {
  const historyText = formatRecentHistory(historyMessages);
  if (historyText === '（无）') return userPrompt;
  return `【近期上下文】\n${historyText}\n\n【当前议题】\n${userPrompt}`;
}

export function buildCritiquePrompt(
  userPrompt: string,
  selfAgent: AgentId,
  round1Responses: Array<{ agentId: AgentId; content: string }>
): string {
  void selfAgent; // identity lives in the role card so this prompt is identical for every agent
  return round1Block(userPrompt, round1Responses);
}

/** Shared prefix of critique and synthesis prompts — must stay byte-identical between the two. */
function round1Block(userPrompt: string, round1Responses: Array<{ agentId: AgentId; content: string }>): string {
  const peerBlocks = round1Responses
    .map((r) => `### ${AGENT_CATALOG[r.agentId].name}\n${clip(r.content, BUDGET.peerPerAgent)}`)
    .join('\n\n');
  return `【议题】\n${clip(userPrompt, BUDGET.goal)}\n\n【第 1 轮观点】\n${peerBlocks}`;
}

export function buildSynthesisPrompt(
  userPrompt: string,
  round1Responses: Array<{ agentId: AgentId; content: string }>,
  round2Responses: Array<{ agentId: AgentId; content: string }> = []
): string {
  const sections = [round1Block(userPrompt, round1Responses)];
  if (round2Responses.length > 0) {
    const r2 = round2Responses
      .map((r) => `### ${AGENT_CATALOG[r.agentId].name}\n${clip(r.content, BUDGET.critiqueInSynthesis)}`)
      .join('\n\n');
    sections.push(`【第 2 轮交叉互评】\n${r2}`);
  }
  return sections.join('\n\n');
}

export function buildPipelineStepPrompt(
  pipeline: PipelineRun,
  stepIndex: number,
  extraFeedback?: string
): { roleCard: string; userPrompt: string } {
  const step = pipeline.steps[stepIndex];
  const agent = AGENT_CATALOG[step.agentId];
  const roleCard = [
    `你是流水线「${pipeline.title}」第 ${stepIndex + 1}/${pipeline.steps.length} 步「${step.title}」的执行者 ${agent.name}。`,
    `权限：${step.accessMode === 'workspace-write' ? '可修改工作区代码并运行命令' : '只读分析，勿改文件'}。`,
    `角色指令：${step.rolePrompt}`,
    '输出清晰、结构化的交付产物，便于下一步交接。',
  ].join('\n');

  // Handoff: the immediately preceding step in full-ish, older steps as short digests.
  const upstream = pipeline.steps
    .map((s, idx) => ({ s, idx }))
    .slice(0, stepIndex)
    .filter(({ s }) => s.status !== 'skipped');
  const priorOutputs = upstream
    .map(({ s, idx }, i) => {
      const isPrev = i === upstream.length - 1;
      const deliverable = clip(s.editedOutput ?? s.output, isPrev ? BUDGET.upstreamPrev : BUDGET.upstreamOlder);
      return `### 步骤 ${idx + 1}：${s.title}（${AGENT_CATALOG[s.agentId].name}${isPrev ? '' : '，摘要'}）\n${deliverable || '（无输出）'}`;
    })
    .join('\n\n');

  const parts: string[] = [
    `【总体目标】\n${clip(pipeline.goal, BUDGET.goal)}`,
    priorOutputs ? `【上游交付】\n${priorOutputs}` : '【上游交付】\n（第一步，直接基于目标开展）',
  ];

  if (extraFeedback?.trim()) {
    parts.push(`【审阅返工意见】\n${extraFeedback.trim()}`);
  }

  return {
    roleCard,
    userPrompt: parts.join('\n\n'),
  };
}

/** Topic text the models see: the user's words plus absolute paths of any attachments. */
export function withAttachments(text: string, attachments: FileRef[] = []): string {
  if (attachments.length === 0) return text;
  const list = attachments.map((a) => `- ${a.name}（${a.kind}）：${a.path}`).join('\n');
  return `${text}\n\n【附件】（可直接读取以下路径）\n${list}`;
}

/**
 * Extra role-card section for turns that must PRODUCE files: where to save them and which local tools
 * exist. Only detected tools are listed, so the model never tries a missing binary.
 */
export function buildCreativeCard(
  agentId: AgentId,
  outDir: string,
  projectDir: string,
  projectWritable: boolean,
  tools: { ffmpeg?: string; ffprobe?: string; blender?: string; python3?: string }
): string {
  const lines = [
    `【产出文件】把本次生成的所有文件保存到目录：${outDir}`,
    '保存后会自动展示给用户，不要只给文字描述；文件名用简短英文。回复里简要说明产出了什么。',
  ];
  const kit: string[] = [];
  if (tools.ffmpeg) kit.push(`ffmpeg${tools.ffprobe ? ' / ffprobe' : ''}：视频与音频的剪辑、转码、拼接、加字幕，产出 mp4`);
  if (tools.blender) {
    kit.push(
      `Blender 无头模式：\`"${tools.blender}" -b --python 脚本.py\`。建模后导出 .glb，并用 Blender 再渲染一张 preview.png 预览图`
    );
  }
  if (tools.python3) kit.push('python3（含 PIL）：图片处理与程序化绘图');
  if (kit.length > 0) lines.push(`本机可用工具：\n${kit.map((k) => `- ${k}`).join('\n')}`);
  lines.push(
    agentId === 'claude'
      ? '你没有原生生图能力：图片请用 SVG 或 PIL 程序化绘制。'
      : '需要生成图片时，优先使用你自带的图片生成能力，并把结果复制到上述目录。'
  );
  lines.push(
    projectWritable
      ? `项目目录 ${projectDir} 可按需求修改；若用户要求把文件放进项目，同时在上述目录保留一份副本以便预览。`
      : `项目目录 ${projectDir} 只作参考，不要修改。`
  );
  return lines.join('\n');
}

/** Skill index for the role card: names + one-line descriptions only; the model reads SKILL.md on demand. */
export function buildSkillsCard(skills: { name: string; description: string; path: string }[]): string {
  if (skills.length === 0) return '';
  const list = skills.map((s) => `- ${s.name}：${s.description || '（无描述）'}（${s.path}）`).join('\n');
  return `【可用技能】任务与某个技能相关时，先读取它的 SKILL.md 并按其中步骤执行；无关则忽略。\n${list}`;
}
