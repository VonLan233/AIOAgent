import type { AgentId, ExtensionsConfig, MessageUsage, WorkspaceAccessMode } from '@aioagent/shared';

export type CliStreamEvent =
  | { type: 'init'; sessionId?: string; model?: string }
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_start'; id: string; name: string; input?: string }
  | { type: 'tool_end'; id: string; name?: string; output?: string; isError?: boolean }
  | { type: 'usage'; usage: MessageUsage }
  | { type: 'error'; message: string };

export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface CliRunOptions {
  prompt: string;
  systemPrompt?: string;
  cwd: string;
  accessMode: WorkspaceAccessMode;
  model?: string;
  resumeSessionId?: string;
  /** Override the CLI's global reasoning effort; undefined keeps the user's own CLI default */
  reasoningEffort?: ReasoningEffort;
  /** Pure-text phase (critique / synthesis / planner): disable tools & slash commands, don't re-scan the repo */
  textOnly?: boolean;
  /** Restrict to read/search tools (read-only discussion phases) */
  readOnlyTools?: boolean;
  /** Skip the user's MCP servers and plugins for this call */
  lean?: boolean;
  /** Extra directories the CLI may access (uploads, output dir) */
  extraDirs?: string[];
  /** Image files to attach as vision input where the CLI supports it (Codex `-i`) */
  images?: string[];
  /** Workbench-level MCP servers / plugins (skills are injected via the prompt instead) */
  extensions?: ExtensionsConfig;
  /** Executables pre-approved for shell use in headless mode (Claude `--allowedTools Bash(x:*)`) */
  allowCommands?: string[];
  binaryPath: string;
  signal?: AbortSignal;
  onEvent: (event: CliStreamEvent) => void;
}

export interface CliRunResult {
  content: string;
  reasoning: string;
  sessionId?: string;
  model?: string;
  usage?: MessageUsage;
  aborted: boolean;
  exitCode: number | null;
  stderr: string;
}

export interface ParserState {
  hasStreamedText: boolean;
  hasEmittedAnyText: boolean;
  itemTextLengths: Map<string, number>;
  itemReasoningLengths: Map<string, number>;
  lastCumulativeText: string;
}

export interface CliAdapter {
  id: AgentId;
  buildInvocation(opts: CliRunOptions): { args: string[]; stdin: string };
  parseLine(line: string, state: ParserState): CliStreamEvent[];
  run(opts: CliRunOptions): Promise<CliRunResult>;
}
