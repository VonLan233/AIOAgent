import type { CliAdapter, CliRunOptions, CliStreamEvent, ParserState } from '../types.js';
import { runJsonlCliAdapter, safeJsonStringify } from './base.js';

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
        inputTokens: typeof usageObj?.input_tokens === 'number' ? usageObj.input_tokens : undefined,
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
      opts.accessMode === 'workspace-write' ? 'acceptEdits' : 'plan',
    ];

    // NOTE: never pass `--bare` — it ignores OAuth/keychain and would break the claude.ai login.
    if (opts.textOnly) {
      args.push('--tools', '', '--disable-slash-commands');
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
