import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CliAdapter, CliRunOptions, CliStreamEvent, ParserState } from '../types.js';
import { runJsonlCliAdapter, safeJsonStringify, validMcpServers } from './base.js';

/**
 * Plan mode is only a write guard for the full toolset. With no tools (text-only) or Read/Grep/Glob only,
 * it does harm: its prompt tells the model to write a plan file, so with tools disabled it prints a fake
 * `<invoke name="Write">` block into the answer instead.
 */
export function claudePermissionMode(opts: Pick<CliRunOptions, 'accessMode' | 'textOnly' | 'readOnlyTools'>): string {
  if (opts.accessMode === 'workspace-write') return 'acceptEdits';
  return opts.textOnly || opts.readOnlyTools ? 'default' : 'plan';
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

export function parseClaudeLine(line: string, state: ParserState): CliStreamEvent[] {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: CliStreamEvent[] = [];
  const type = obj.type;

  if (type === 'system' && obj.subtype === 'init') {
    events.push({
      type: 'init',
      sessionId: typeof obj.session_id === 'string' ? obj.session_id : undefined,
      model: typeof obj.model === 'string' ? obj.model : undefined,
    });
    return events;
  }

  // Real-time partial token chunks (--include-partial-messages)
  if (type === 'stream_event') {
    const inner = obj.event as Record<string, unknown> | undefined;
    if (inner?.type === 'content_block_delta') {
      const delta = inner.delta as Record<string, unknown> | undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        state.hasStreamedText = true;
        state.hasEmittedAnyText = true;
        events.push({ type: 'text_delta', text: delta.text });
      } else if (
        delta?.type === 'thinking_delta' &&
        typeof delta.thinking === 'string' &&
        delta.thinking.length > 0
      ) {
        events.push({ type: 'reasoning_delta', text: delta.thinking });
      }
    }
    return events;
  }

  if (type === 'assistant') {
    const message = obj.message as Record<string, unknown> | undefined;
    const blocks = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : [];
    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        if (!state.hasStreamedText) {
          state.hasEmittedAnyText = true;
          events.push({ type: 'text_delta', text: block.text });
        }
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
        if (!state.hasStreamedText) {
          events.push({ type: 'reasoning_delta', text: block.thinking });
        }
      } else if (block.type === 'tool_use') {
        events.push({
          type: 'tool_start',
          id: typeof block.id === 'string' ? block.id : `tool-${Date.now()}`,
          name: typeof block.name === 'string' ? block.name : 'tool',
          input: block.input !== undefined ? safeJsonStringify(block.input) : undefined,
        });
      }
    }
    return events;
  }

  if (type === 'user') {
    const message = obj.message as Record<string, unknown> | undefined;
    const blocks = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : [];
    for (const block of blocks) {
      if (block.type === 'tool_result') {
        events.push({
          type: 'tool_end',
          id: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
          output: block.content !== undefined ? safeJsonStringify(block.content, 600) : undefined,
          isError: Boolean(block.is_error),
        });
      }
    }
    return events;
  }

  if (type === 'result') {
    if (typeof obj.session_id === 'string') {
      events.push({ type: 'init', sessionId: obj.session_id });
    }
    const usageObj = obj.usage as Record<string, unknown> | undefined;
    events.push({
      type: 'usage',
      usage: {
        // Anthropic reports uncached / cache-write / cache-read separately; normalize to total + cached
        inputTokens:
          typeof usageObj?.input_tokens === 'number'
            ? usageObj.input_tokens + num(usageObj.cache_creation_input_tokens) + num(usageObj.cache_read_input_tokens)
            : undefined,
        cachedInputTokens:
          typeof usageObj?.cache_read_input_tokens === 'number' ? usageObj.cache_read_input_tokens : undefined,
        outputTokens: typeof usageObj?.output_tokens === 'number' ? usageObj.output_tokens : undefined,
        costUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined,
        durationMs: typeof obj.duration_ms === 'number' ? obj.duration_ms : undefined,
      },
    });
    if (obj.is_error && typeof obj.result === 'string') {
      events.push({ type: 'error', message: obj.result });
    } else if (!state.hasEmittedAnyText && typeof obj.result === 'string' && obj.result.length > 0) {
      state.hasEmittedAnyText = true;
      events.push({ type: 'text_delta', text: obj.result });
    }
    return events;
  }

  return events;
}

/**
 * `--settings` JSON that turns off every plugin enabled in ~/.claude/settings.json for this call only.
 * Returns undefined when nothing is enabled or the file is unreadable.
 */
export function disabledPluginsSettings(settingsPath = join(homedir(), '.claude', 'settings.json')): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as { enabledPlugins?: Record<string, unknown> };
    const names = Object.keys(parsed.enabledPlugins ?? {});
    if (names.length === 0) return undefined;
    return JSON.stringify({ enabledPlugins: Object.fromEntries(names.map((n) => [n, false])) });
  } catch {
    return undefined;
  }
}

export const claudeAdapter: CliAdapter = {
  id: 'claude',
  buildInvocation(opts: CliRunOptions) {
    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompts',
      'none',
      '--permission-mode',
      claudePermissionMode(opts),
    ];

    // NOTE: never pass `--bare` — it ignores OAuth/keychain and would break the claude.ai login.
    if (opts.textOnly) {
      args.push('--tools', '', '--disable-slash-commands');
    } else if (opts.readOnlyTools) {
      args.push('--tools', 'Read,Grep,Glob', '--disable-slash-commands');
    }
    if (opts.lean) {
      // Measured: user MCP servers + plugins (SessionStart hooks, skills) add ~8–20k uncached tokens per call
      args.push('--strict-mcp-config');
      const pluginsOff = disabledPluginsSettings();
      if (pluginsOff) args.push('--settings', pluginsOff);
    }
    for (const dir of opts.extraDirs ?? []) args.push('--add-dir', dir);

    const mcp = validMcpServers(opts.extensions);
    if (mcp.length > 0) {
      const servers = Object.fromEntries(
        mcp.map(([name, s]) => [name, s.url ? { type: 'http', url: s.url } : { command: s.command, args: s.args ?? [], env: s.env ?? {} }])
      );
      args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
    }
    for (const dir of opts.extensions?.claudePluginDirs ?? []) args.push('--plugin-dir', dir);

    // Headless runs can't answer permission prompts: pre-approve only the media tools + workbench MCP servers
    const allowed = [...(opts.allowCommands ?? []).map((cmd) => `Bash(${cmd}:*)`), ...mcp.map(([name]) => `mcp__${name}`)];
    if (allowed.length > 0) args.push('--allowedTools', ...allowed);
    if (!opts.resumeSessionId) {
      // Every workbench call is one-shot; don't litter ~/.claude/projects with throwaway sessions
      args.push('--no-session-persistence');
    }
    if (opts.reasoningEffort) {
      args.push('--effort', opts.reasoningEffort);
    }
    if (opts.model?.trim()) {
      args.push('--model', opts.model.trim());
    }
    if (opts.systemPrompt?.trim()) {
      args.push('--append-system-prompt', opts.systemPrompt.trim());
    }
    if (opts.resumeSessionId?.trim()) {
      args.push('--resume', opts.resumeSessionId.trim());
    }

    return {
      args,
      stdin: opts.prompt,
    };
  },
  parseLine: parseClaudeLine,
  run(opts: CliRunOptions) {
    return runJsonlCliAdapter(this, opts);
  },
};
