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

export interface MessageUsage {
  inputTokens?: number;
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

export interface CliSettings {
  customPaths: Partial<Record<AgentId, string>>;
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
