import { basename } from 'node:path';
import type { CliAdapter, CliRunOptions, CliStreamEvent, ParserState } from '../types.js';
import { runJsonlCliAdapter, safeJsonStringify } from './base.js';

function emitTextChunk(
  content: string,
  isExplicitDelta: boolean,
  state: ParserState,
  events: CliStreamEvent[]
): void {
  if (!content) return;
  if (isExplicitDelta) {
    state.hasStreamedText = true;
    state.hasEmittedAnyText = true;
    state.lastCumulativeText += content;
    events.push({ type: 'text_delta', text: content });
  } else if (state.lastCumulativeText && content.startsWith(state.lastCumulativeText)) {
    const delta = content.slice(state.lastCumulativeText.length);
    state.lastCumulativeText = content;
    if (delta.length > 0) {
      state.hasStreamedText = true;
      state.hasEmittedAnyText = true;
      events.push({ type: 'text_delta', text: delta });
    }
  } else if (content !== state.lastCumulativeText) {
    state.lastCumulativeText += content;
    state.hasEmittedAnyText = true;
    events.push({ type: 'text_delta', text: content });
  }
}

export function parseGeminiLine(line: string, state: ParserState): CliStreamEvent[] {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: CliStreamEvent[] = [];
  // Antigravity CLI (`agy`) uses `event` or `type`; `@google/gemini-cli` uses `type`
  const kind =
    typeof obj.event === 'string'
      ? obj.event
      : typeof obj.type === 'string'
        ? obj.type
        : '';

  if (kind === 'init') {
    const sessionId =
      typeof obj.session_id === 'string'
        ? obj.session_id
        : typeof obj.sessionId === 'string'
          ? obj.sessionId
          : typeof obj.conversation_id === 'string'
            ? obj.conversation_id
            : typeof obj.conversationId === 'string'
              ? obj.conversationId
              : undefined;
    events.push({
      type: 'init',
      sessionId,
      model: typeof obj.model === 'string' ? obj.model : undefined,
    });
    return events;
  }

  // Antigravity CLI (`agy`) step_update events:
  // { "event": "step_update", "step_update": { "state": "ACTIVE"|"DONE", "step_type": "agent_response", "text_delta": "..." } }
  if (kind === 'step_update') {
    const step = (
      obj.step_update && typeof obj.step_update === 'object'
        ? obj.step_update
        : obj.step && typeof obj.step === 'object'
          ? obj.step
          : obj
    ) as Record<string, unknown>;

    if (typeof step.text_delta === 'string' && step.text_delta.length > 0) {
      emitTextChunk(step.text_delta, true, state, events);
    } else if (typeof step.delta === 'string' && step.delta.length > 0) {
      emitTextChunk(step.delta, true, state, events);
    } else if (typeof step.text === 'string' && step.text.length > 0) {
      emitTextChunk(step.text, false, state, events);
    } else if (typeof step.response === 'string' && step.response.length > 0) {
      emitTextChunk(step.response, false, state, events);
    }

    const thought =
      typeof step.thinking_delta === 'string'
        ? step.thinking_delta
        : typeof step.thought === 'string'
          ? step.thought
          : typeof step.thinking === 'string'
            ? step.thinking
            : undefined;
    if (thought) {
      events.push({ type: 'reasoning_delta', text: thought });
    }

    const toolName =
      typeof step.tool_name === 'string'
        ? step.tool_name
        : typeof step.tool === 'string'
          ? step.tool
          : undefined;
    if (toolName) {
      const toolInfo =
        step.tool_info && typeof step.tool_info === 'object'
          ? (step.tool_info as Record<string, unknown>)
          : undefined;
      const toolId =
        typeof step.tool_id === 'string'
          ? step.tool_id
          : typeof step.step_index === 'number'
            ? `agy-step-${step.step_index}`
            : typeof step.id === 'string'
              ? step.id
              : `agy-tool-${toolName}`;
      const stateVal = String(step.state ?? obj.state ?? '').toUpperCase();
      if (stateVal === 'DONE' || stateVal === 'COMPLETED' || stateVal === 'ERROR') {
        const errInfo = toolInfo?.error as Record<string, unknown> | undefined;
        const outputVal =
          errInfo?.message ?? step.output ?? toolInfo?.output ?? toolInfo?.result;
        events.push({
          type: 'tool_end',
          id: toolId,
          name: toolName,
          output: outputVal !== undefined ? safeJsonStringify(outputVal, 600) : undefined,
          isError: stateVal === 'ERROR',
        });
      } else {
        const rawInput = toolInfo?.parameters ?? step.arguments ?? step.parameters;
        events.push({
          type: 'tool_start',
          id: toolId,
          name: toolName,
          input: rawInput !== undefined ? safeJsonStringify(rawInput) : undefined,
        });
      }
    }
    return events;
  }

  // `@google/gemini-cli` or generic assistant message chunks
  if (kind === 'message' && obj.role === 'assistant' && typeof obj.content === 'string') {
    emitTextChunk(obj.content, obj.delta === true, state, events);
    return events;
  }

  if ((kind === 'thought' || kind === 'reasoning') && typeof obj.content === 'string') {
    events.push({ type: 'reasoning_delta', text: obj.content });
    return events;
  }

  if (kind === 'tool_use') {
    const id =
      typeof obj.tool_id === 'string'
        ? obj.tool_id
        : typeof obj.id === 'string'
          ? obj.id
          : `tool-${Date.now()}`;
    const name =
      typeof obj.tool_name === 'string'
        ? obj.tool_name
        : typeof obj.tool === 'string'
          ? obj.tool
          : 'tool';
    const rawArgs = obj.parameters ?? obj.arguments;
    events.push({
      type: 'tool_start',
      id,
      name,
      input: rawArgs !== undefined ? safeJsonStringify(rawArgs) : undefined,
    });
    return events;
  }

  if (kind === 'tool_result') {
    const id =
      typeof obj.tool_id === 'string'
        ? obj.tool_id
        : typeof obj.id === 'string'
          ? obj.id
          : '';
    events.push({
      type: 'tool_end',
      id,
      output: obj.output !== undefined ? safeJsonStringify(obj.output, 600) : undefined,
      isError: obj.status === 'error' || (typeof obj.exitCode === 'number' && obj.exitCode !== 0),
    });
    return events;
  }

  if (kind === 'error') {
    const message = typeof obj.message === 'string' ? obj.message : safeJsonStringify(obj);
    events.push({ type: 'error', message });
    return events;
  }

  // Terminal `result` envelope (supports both `agy` nested `{ event: "result", result: {...} }` and flat `@google/gemini-cli`)
  if (kind === 'result') {
    const payload = (
      obj.result && typeof obj.result === 'object' ? obj.result : obj
    ) as Record<string, unknown>;

    const sessionId =
      typeof payload.conversation_id === 'string'
        ? payload.conversation_id
        : typeof payload.session_id === 'string'
          ? payload.session_id
          : undefined;
    if (sessionId) {
      events.push({ type: 'init', sessionId });
    }

    const finalResponse =
      typeof payload.response === 'string'
        ? payload.response
        : typeof obj.response === 'string'
          ? obj.response
          : typeof obj.result === 'string'
            ? obj.result
            : undefined;

    if (finalResponse && !state.hasEmittedAnyText) {
      state.hasEmittedAnyText = true;
      state.lastCumulativeText = finalResponse;
      events.push({ type: 'text_delta', text: finalResponse });
    }

    const usageObj = (payload.usage ?? payload.stats ?? obj.stats) as
      | Record<string, unknown>
      | undefined;
    const durationSec =
      typeof payload.duration_seconds === 'number' ? payload.duration_seconds : undefined;

    if (usageObj || durationSec !== undefined) {
      const inputTokens =
        typeof usageObj?.input_tokens === 'number'
          ? usageObj.input_tokens
          : typeof usageObj?.promptTokens === 'number'
            ? usageObj.promptTokens
            : undefined;
      const outputTokens =
        typeof usageObj?.output_tokens === 'number'
          ? usageObj.output_tokens
          : typeof usageObj?.responseTokens === 'number'
            ? usageObj.responseTokens
            : undefined;
      const durationMs =
        typeof usageObj?.duration_ms === 'number'
          ? usageObj.duration_ms
          : typeof usageObj?.latencyMs === 'number'
            ? usageObj.latencyMs
            : durationSec !== undefined
              ? Math.round(durationSec * 1000)
              : undefined;
      events.push({
        type: 'usage',
        usage: {
          inputTokens,
          cachedInputTokens:
            typeof usageObj?.cache_read_tokens === 'number'
              ? usageObj.cache_read_tokens
              : typeof usageObj?.cachedContentTokenCount === 'number'
                ? usageObj.cachedContentTokenCount
                : undefined,
          outputTokens,
          durationMs,
        },
      });
    }

    const statusStr = String(payload.status ?? obj.status ?? '').toUpperCase();
    if ((statusStr === 'ERROR' || statusStr === 'FAILED') && !finalResponse && !state.hasEmittedAnyText) {
      const errText =
        typeof payload.error === 'string'
          ? payload.error
          : typeof obj.error === 'string'
            ? obj.error
            : `CLI 返回异常状态：${statusStr}`;
      events.push({ type: 'error', message: errText });
    } else if (!finalResponse && !state.hasEmittedAnyText && Array.isArray(payload.denied_actions) && payload.denied_actions.length > 0) {
      events.push({
        type: 'error',
        message: 'AGY 在无头模式下触发了未授权操作并中止了回答，请检查沙箱或权限设置。',
      });
    }
    return events;
  }

  return events;
}

function isLegacyGeminiBinary(binaryPath: string): boolean {
  const name = basename(binaryPath).toLowerCase();
  return name === 'gemini' || name === 'gemini.cmd' || name === 'gemini.exe';
}

export const geminiAdapter: CliAdapter = {
  id: 'gemini',
  buildInvocation(opts: CliRunOptions) {
    const readOnlyGuard =
      opts.accessMode === 'read-only'
        ? '\n[只读安全约束] 当前为只读讨论模式，仅允许读取/检索文件，严禁修改或写入任何文件。'
        : '';
    const textOnlyGuard = opts.textOnly
      ? '\n[纯文本阶段] 所需材料已全部在下方提供，请直接基于这些文本作答，不要遍历项目目录或调用工具。'
      : '';
    const guards = `${readOnlyGuard}${textOnlyGuard}`;
    const fullPrompt = opts.systemPrompt?.trim()
      ? `[系统角色与约束]\n${opts.systemPrompt.trim()}${guards}\n\n[任务与上下文]\n${opts.prompt}`
      : `${opts.prompt}${guards}`;

    // Fallback when user explicitly points to `@google/gemini-cli` (`gemini`)
    if (isLegacyGeminiBinary(opts.binaryPath)) {
      const args: string[] = ['--output-format', 'stream-json'];
      if (opts.model?.trim()) {
        args.push('-m', opts.model.trim());
      }
      if (opts.accessMode === 'workspace-write') {
        args.push('--approval-mode', 'auto_edit');
      }
      if (opts.resumeSessionId?.trim()) {
        args.push('--resume', opts.resumeSessionId.trim());
      }
      args.push('-p', '');
      return { args, stdin: fullPrompt };
    }

    // Default: Official Google Antigravity CLI (`agy`)
    // NOTE: In headless `-p` mode, `--mode plan` and `--mode accept-edits` still deny `run_command`;
    // keep `--sandbox` always on, and add `--dangerously-skip-permissions` only for workspace-write.
    const args: string[] = ['--sandbox', '--output-format', 'stream-json'];

    if (opts.accessMode === 'workspace-write') {
      args.push('--dangerously-skip-permissions');
    }
    if (opts.textOnly) {
      args.push('--disable-slash-commands');
    }
    for (const dir of opts.extraDirs ?? []) args.push('--add-dir', dir);
    if (opts.reasoningEffort) {
      args.push('--effort', opts.reasoningEffort);
    }

    if (opts.model?.trim()) {
      args.push('--model', opts.model.trim());
    }
    if (opts.resumeSessionId?.trim()) {
      args.push('--resume', opts.resumeSessionId.trim());
    }

    // Place `-p` and the prompt last so it works whether `-p` is parsed as bool+positional or string flag
    args.push('-p', fullPrompt);

    return {
      args,
      stdin: '',
    };
  },
  parseLine: parseGeminiLine,
  run(opts: CliRunOptions) {
    return runJsonlCliAdapter(this, opts);
  },
};
