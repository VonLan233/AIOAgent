export type AgentId = 'claude' | 'codex' | 'gemini';

export type WorkspaceAccessMode = 'read-only' | 'workspace-write';

export type OrchestrationMode = 'roundtable' | 'pipeline';

/** eco = 省流高效（默认，压低推理档位与上下文）；deep = 深度（沿用各 CLI 全局默认推理档位） */
export type CostProfile = 'eco' | 'deep';

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  vendor: string;
  tagline: string;
  defaultRole: string;
  accentColor: string;
  cliCommand: string;
  installHint: string;
  loginHint: string;
}

export interface AgentHealth {
  id: AgentId;
  name: string;
  vendor: string;
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  status: 'ready' | 'missing' | 'error';
  message: string;
  installHint: string;
  loginHint: string;
  checkedAt: string;
}

export interface ToolActivity {
  id: string;
  name: string;
  input?: string;
  output?: string;
  status: 'running' | 'done' | 'error';
}

export type FileKind = 'image' | 'video' | 'audio' | 'model' | 'other';

/** A file attached by the user or produced by an agent; served at `url`. */
export interface FileRef {
  name: string;
  /** Absolute path on this machine (what the CLIs read) */
  path: string;
  url: string;
  size: number;
  kind: FileKind;
}

const FILE_KIND_BY_EXT: Record<string, FileKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', ogg: 'audio',
  glb: 'model', gltf: 'model', obj: 'model', stl: 'model', fbx: 'model', blend: 'model', usdz: 'model',
};

export function fileKindOf(name: string): FileKind {
  return FILE_KIND_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'other';
}

/**
 * Does this request ask the agent to PRODUCE files (image / video / 3D / audio …)?
 * ponytail: keyword heuristic; a false positive only grants a scratch output dir, a miss means text-only.
 */
export function wantsFileOutput(text: string, attachments: FileRef[] = []): boolean {
  // Uploading a video / audio / 3D file is itself a strong signal that something should be produced from it
  if (attachments.some((a) => a.kind === 'video' || a.kind === 'audio' || a.kind === 'model')) return true;
  return (
    /(生成|画|绘制|做|制作|渲染|导出|剪辑|剪|裁剪|拼接|合成|转码|压缩|配乐|加字幕|建模|设计)[^。？?\n]{0,12}(图|插画|海报|logo|图标|头像|壁纸|视频|动画|gif|音频|音乐|配音|模型|场景|3D|三维)/i.test(text) ||
    /\.(mp4|mov|webm|gif|png|jpe?g|webp|glb|gltf|stl|obj|wav|mp3)\b|ffmpeg|blender/i.test(text)
  );
}

export interface MessageUsage {
  /** Total prompt tokens, cached ones included */
  inputTokens?: number;
  /** Prompt tokens served from the provider's prompt cache */
  cachedInputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  durationMs?: number;
}

export interface RoomMessage {
  id: string;
  roomId: string;
  sender: 'user' | 'system' | AgentId;
  senderLabel: string;
  roleTag?: string;
  roundNumber?: number;
  roundPhase?: 'position' | 'critique' | 'synthesis' | 'direct' | 'pipeline';
  topicId?: string;
  pipelineStepId?: string;
  accessMode?: WorkspaceAccessMode;
  content: string;
  reasoning?: string;
  tools: ToolActivity[];
  status: 'streaming' | 'done' | 'error' | 'aborted';
  errorMessage?: string;
  model?: string;
  cliSessionId?: string;
  usage?: MessageUsage;
  /** User uploads (on user messages) or files the agent produced (on agent messages) */
  attachments?: FileRef[];
  createdAt: string;
  updatedAt: string;
}

export function isPipelineMessage(message: RoomMessage): boolean {
  return message.roundPhase === 'pipeline' || Boolean(message.pipelineStepId);
}

export function isRoundtableReply(message: RoomMessage): boolean {
  return (
    !isPipelineMessage(message) &&
    message.sender !== 'user' &&
    message.sender !== 'system' &&
    message.roundPhase !== 'synthesis' &&
    message.status === 'done' &&
    Boolean(message.content.trim())
  );
}

export interface WorkspaceConfig {
  directory: string;
  accessMode: WorkspaceAccessMode;
  /** Extension point for future Git Worktree isolation */
  worktreeEnabled?: boolean;
}

export interface RoundtableSettings {
  participants: AgentId[];
  mode: 'parallel' | 'debate';
  rounds: number; // 1 = direct, 2 = position + critique, 3 = position + critique + synthesis
  moderator: AgentId;
  modelOverrides: Partial<Record<AgentId, string>>;
  /** Defaults to 'eco' when absent */
  costProfile?: CostProfile;
}

export interface PipelineStepConfig {
  id: string;
  title: string;
  agentId: AgentId;
  rolePrompt: string;
  accessMode: WorkspaceAccessMode;
  requireApproval: boolean;
  model?: string;
}

export interface PipelineStepRun {
  stepId: string;
  title: string;
  agentId: AgentId;
  rolePrompt: string;
  accessMode: WorkspaceAccessMode;
  requireApproval: boolean;
  model?: string;
  status: 'pending' | 'running' | 'waiting_approval' | 'approved' | 'error' | 'skipped';
  messageId?: string;
  output: string;
  editedOutput?: string;
  errorMessage?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface PipelineRun {
  id: string;
  roomId: string;
  templateId?: string;
  title: string;
  goal: string;
  status: 'idle' | 'running' | 'waiting_approval' | 'completed' | 'error' | 'aborted';
  currentStepIndex: number;
  steps: PipelineStepRun[];
  createdAt: string;
  updatedAt: string;
}

export interface PipelineApproval {
  pipelineId: string;
  stepId: string;
  messageId: string;
  editedOutput?: string;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  description: string;
  steps: Omit<PipelineStepConfig, 'id'>[];
}

export interface Room {
  id: string;
  title: string;
  activeMode: OrchestrationMode;
  workspace: WorkspaceConfig;
  roundtable: RoundtableSettings;
  /** Lightweight list/WS payloads send `messages: []` plus this count; fetch GET /api/rooms/:id for history */
  messages: RoomMessage[];
  messageCount?: number;
  activePipeline?: PipelineRun;
  createdAt: string;
  updatedAt: string;
}

/** One MCP server, declared once and translated to each CLI's own config format. */
export interface McpServerSpec {
  /** stdio server: executable + args */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** http server */
  url?: string;
}

/**
 * Standard extension config shared by all CLIs.
 *   mcpServers        → Claude `--mcp-config`, Codex `-c mcp_servers.*` (agy: configure via `agy mcp add`)
 *   skillDirs         → folders with SKILL.md (or folders of them); listed in the role card for all CLIs
 *   claudePluginDirs  → Claude `--plugin-dir`
 *   keepUserExtensions → don't strip the user's own installed MCP servers / plugins in eco mode
 */
export interface ExtensionsConfig {
  mcpServers?: Record<string, McpServerSpec>;
  skillDirs?: string[];
  claudePluginDirs?: string[];
  keepUserExtensions?: boolean;
}

export const MCP_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface CliSettings {
  customPaths: Partial<Record<AgentId, string>>;
  extensions?: ExtensionsConfig;
}

export function toRoomSummary(room: Room): Room {
  return { ...room, messages: [], messageCount: room.messages.length };
}

// WebSocket event union (Server -> Client)
export type ServerWsEvent =
  | { type: 'health:updated'; agents: AgentHealth[] }
  | { type: 'room:updated'; room: Room }
  | { type: 'message:created'; roomId: string; message: RoomMessage }
  | {
      type: 'message:delta';
      roomId: string;
      messageId: string;
      deltaText?: string;
      deltaReasoning?: string;
      model?: string;
    }
  | {
      type: 'message:tool';
      roomId: string;
      messageId: string;
      tool: ToolActivity;
    }
  | {
      type: 'message:completed';
      roomId: string;
      message: RoomMessage;
    }
  | {
      type: 'run:status';
      roomId: string;
      running: boolean;
      phaseLabel?: string;
    }
  | {
      type: 'pipeline:updated';
      roomId: string;
      pipeline: PipelineRun;
    }
  | {
      type: 'error';
      roomId?: string;
      message: string;
    };

export const AGENT_CATALOG: Record<AgentId, AgentDescriptor> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    vendor: 'Anthropic',
    tagline: '架构推演、代码审查与复杂推理',
    defaultRole: '首席架构师 / 审查者',
    accentColor: '#d97757',
    cliCommand: 'claude',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    loginHint: '在终端执行 claude 完成官方登录',
  },
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    vendor: 'OpenAI',
    tagline: '工程落地、重构实现与自动化测试',
    defaultRole: '资深工程师 / 实现者',
    accentColor: '#10a37f',
    cliCommand: 'codex',
    installHint: 'npm install -g @openai/codex 或 brew install --cask codex',
    loginHint: '在终端执行 codex 完成官方登录',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini (AGY)',
    vendor: 'Google Antigravity',
    tagline: '大上下文调研、发散构思与全局分析（通过 agy CLI 驱动）',
    defaultRole: '研究专家 / 创意构思',
    accentColor: '#4285f4',
    cliCommand: 'agy',
    installHint: '安装官方 Antigravity CLI（agy）并确保 ~/.local/bin 在 PATH 中',
    loginHint: '在终端执行 agy 完成 Google Antigravity 官方登录',
  },
};

/**
 * Grey "next step" hint shown in the empty composer; Tab accepts it.
 * Pure function of room state — zero model calls, zero tokens.
 */
export type NextStepSuggestion =
  | { kind: 'text'; hint: string; text: string }
  | { kind: 'synthesize'; hint: string }
  | { kind: 'promote'; hint: string; text: string };

export function suggestNextStep(messages: RoomMessage[], running: boolean): NextStepSuggestion | null {
  if (running) return null;
  let topicIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].sender === 'user' && !isPipelineMessage(messages[i])) {
      topicIdx = i;
      break;
    }
  }
  if (topicIdx === -1) {
    const text = '审查当前工作区，找出最值得优先做的 3 项改进';
    return { kind: 'text', hint: text, text };
  }

  const topic = messages[topicIdx];
  const replies = messages
    .slice(topicIdx + 1)
    .filter((m) => m.sender !== 'user' && m.sender !== 'system' && !isPipelineMessage(m));
  if (replies.some((m) => m.status === 'streaming')) return null;

  const synthesis = [...replies].reverse().find((m) => m.roundPhase === 'synthesis' && m.status === 'done' && m.content.trim());
  if (synthesis) {
    return { kind: 'promote', hint: '转入分工流水线，按主持人方案落地执行', text: synthesis.content };
  }

  const done = replies.filter((m) => m.status === 'done' && m.content.trim());
  if (done.length >= 2) return { kind: 'synthesize', hint: '让主持人综合各方观点，输出统一方案' };
  if (done.length === 1) {
    const name = AGENT_CATALOG[done[0].sender as AgentId].name;
    return { kind: 'text', hint: `@all 请大家评估 ${name} 的方案`, text: `@all 请大家评估上面 ${name} 的方案，补充风险与改进` };
  }
  if (replies.length > 0) {
    const preview = topic.content.length > 24 ? `${topic.content.slice(0, 24)}…` : topic.content;
    return { kind: 'text', hint: `重新发送：${preview}`, text: topic.content };
  }
  return null;
}
