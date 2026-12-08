import { AGENT_CATALOG, type AgentId, type PipelineRun, type Room, type RoomMessage } from '@aioagent/shared';

const MENTION_REGEX = /@(claude|codex|gemini|agy|all)\b/gi;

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

export function formatRecentHistory(messages: RoomMessage[], limit = 12): string {
  const relevant = messages
    .filter((m) => m.sender !== 'system' && m.status === 'done' && m.content.trim().length > 0)
    .slice(-limit);

  if (relevant.length === 0) return '（暂无历史对话）';

  return relevant
    .map((m) => {
      const who =
        m.sender === 'user'
          ? '用户'
          : m.sender === 'system'
            ? '系统'
            : `${AGENT_CATALOG[m.sender].name}${m.roleTag ? ` [${m.roleTag}]` : ''}`;
      const snippet = m.content.length > 2200 ? `${m.content.slice(0, 2200)}\n...(已截断)` : m.content;
      return `### ${who}\n${snippet}`;
    })
    .join('\n\n');
}

export function buildRoundtableSystemPrompt(agentId: AgentId, room: Room, phase: 'direct' | 'position' | 'critique' | 'synthesis'): string {
  const self = AGENT_CATALOG[agentId];
  const peerNames = room.roundtable.participants
    .filter((id) => id !== agentId)
    .map((id) => AGENT_CATALOG[id].name)
    .join('、');

  const base = [
    `你正在参与 AIOAgent 多模型圆桌协作室「${room.title}」。`,
    `你的身份是 ${self.name}（${self.vendor}，默认专长：${self.defaultRole}）。`,
    peerNames ? `同场参与讨论的其他模型：${peerNames}。` : '',
    `当前工作区目录：${room.workspace.directory}（权限模式：${room.workspace.accessMode === 'read-only' ? '只读讨论，请勿修改文件' : '允许在工作区读写代码'}）。`,
    '请使用中文回复（代码与专有名词保留英文），观点直接、高信息密度，避免客套废话。',
  ]
    .filter(Boolean)
    .join('\n');

  if (phase === 'position') {
    return `${base}\n\n【本轮阶段：第 1 轮 · 独立立场】\n请独立给出你的核心判断、关键论据、潜在风险和可行建议，不要盲从或迎合。`;
  }
  if (phase === 'critique') {
    return `${base}\n\n【本轮阶段：第 2 轮 · 交叉互评】\n请认真阅读其他模型在第 1 轮的观点：\n1. 明确指出你赞同的亮点；\n2. 尖锐指出你发现的盲区、错误假设或更好的替代方案；\n3. 更新或坚持你的最终立场。`;
  }
  if (phase === 'synthesis') {
    return `${base}\n\n【本轮阶段：第 3 轮 · 主持人共识汇总】\n你作为本轮圆桌主持人，请客观综合所有模型（包括你自己）的讨论，按以下结构输出最终决策简报：\n1. **核心共识**（大家一致认可的结论）\n2. **关键分歧与权衡**（尚未完全统一的点及取舍建议）\n3. **推荐执行方案与分工建议**（可直接转入分工流水线执行的步骤）`;
  }
  return base;
}

export function buildDirectOrPositionPrompt(userPrompt: string, historyMessages: RoomMessage[]): string {
  const historyText = formatRecentHistory(historyMessages, 10);
  return `【最近协作室上下文】\n${historyText}\n\n【当前用户议题】\n${userPrompt}`;
}

export function buildCritiquePrompt(
  userPrompt: string,
  selfAgent: AgentId,
  round1Responses: Array<{ agentId: AgentId; content: string }>
): string {
  const peerBlocks = round1Responses
    .map((r) => {
      const label = r.agentId === selfAgent ? `${AGENT_CATALOG[r.agentId].name}（你自己在第 1 轮的观点）` : AGENT_CATALOG[r.agentId].name;
      return `### ${label}\n${r.content}`;
    })
    .join('\n\n---\n\n');

  return `【原始讨论议题】\n${userPrompt}\n\n【第 1 轮各模型独立观点】\n${peerBlocks}\n\n请开始第 2 轮交叉互评与补充。`;
}

export function buildSynthesisPrompt(
  userPrompt: string,
  round1Responses: Array<{ agentId: AgentId; content: string }>,
  round2Responses: Array<{ agentId: AgentId; content: string }>
): string {
  const r1 = round1Responses
    .map((r) => `### ${AGENT_CATALOG[r.agentId].name}（第 1 轮）\n${r.content}`)
    .join('\n\n');
  const r2 = round2Responses
    .map((r) => `### ${AGENT_CATALOG[r.agentId].name}（第 2 轮互评）\n${r.content}`)
    .join('\n\n');

  return `【原始讨论议题】\n${userPrompt}\n\n【第 1 轮各模型独立观点】\n${r1}\n\n【第 2 轮交叉互评】\n${r2}\n\n请作为主持人输出最终圆桌共识汇总与可执行分工方案。`;
}

export function buildPipelineStepPrompt(
  pipeline: PipelineRun,
  stepIndex: number,
  extraFeedback?: string
): { systemPrompt: string; userPrompt: string } {
  const step = pipeline.steps[stepIndex];
  const agent = AGENT_CATALOG[step.agentId];
  const systemPrompt = [
    `你是 AIOAgent 分工流水线「${pipeline.title}」第 ${stepIndex + 1}/${pipeline.steps.length} 步的执行者：${agent.name}。`,
    `当前步骤名称：${step.title}`,
    `权限模式：${step.accessMode === 'workspace-write' ? '允许在指定工作区修改代码与运行命令' : '只读分析模式，请勿直接改动工作区文件'}。`,
    `角色指令：${step.rolePrompt}`,
    '请直接输出清晰、结构化的交付产物，便于下一步 Agent 或人类审阅交接。',
  ].join('\n');

  const priorOutputs = pipeline.steps
    .slice(0, stepIndex)
    .filter((s) => s.status !== 'skipped')
    .map((s, idx) => {
      const deliverable = (s.editedOutput ?? s.output).trim();
      return `### 步骤 ${idx + 1}：${s.title}（${AGENT_CATALOG[s.agentId].name}）\n${deliverable || '（无输出）'}`;
    })
    .join('\n\n---\n\n');

  const parts: string[] = [
    `【流水线总体目标】\n${pipeline.goal}`,
    priorOutputs ? `【上游步骤已确认的交付产物】\n${priorOutputs}` : '【上游交付】\n这是第一步，请直接基于总体目标开展工作。',
  ];

  if (extraFeedback?.trim()) {
    parts.push(`【人类审阅补充要求 / 返工意见】\n${extraFeedback.trim()}`);
  }

  parts.push(`【请执行当前步骤：${step.title}】`);

  return {
    systemPrompt,
    userPrompt: parts.join('\n\n'),
  };
}
