import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliAdapter, CliRunOptions, CliStreamEvent, ParserState } from '../types.js';
import { runJsonlCliAdapter, safeJsonStringify, validMcpServers } from './base.js';

function unwrapNestedErrorMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string }; message?: string };
    return parsed?.error?.message || parsed?.message || raw;
  } catch {
    return raw;
  }
}

const MODEL_UNSUPPORTED_RE =
  /model_not_found|model_not_in_accessible_catalog|not supported when using Codex/i;

const rejectedCodexModels = new Set<string>();
let verifiedCodexFallbackModel: string | undefined;

function readConfiguredCodexModel(): string | undefined {
  const home = process.env.HOME;
  if (!home) return undefined;
  const configPath = join(home, '.codex', 'config.toml');
  if (!existsSync(configPath)) return undefined;
  try {
    const configRaw = readFileSync(configPath, 'utf8');
    const match = configRaw.match(/^\s*model\s*=\s*"([^"]+)"/m);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function listCodexFallbackCandidates(excludeModel?: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (slug?: string) => {
    if (!slug) return;
    if (slug === excludeModel) return;
    if (rejectedCodexModels.has(slug)) return;
    if (slug.includes('reserve') || slug.includes('auto-review')) return;
    if (!candidates.includes(slug)) candidates.push(slug);
  };

  // Prefer verified working fallback first, then known ChatGPT-accessible 5.6 series
  pushUnique(verifiedCodexFallbackModel);
  pushUnique('gpt-5.6-sol');
  pushUnique('gpt-5.6-terra');
  pushUnique('gpt-5.6-luna');

  const home = process.env.HOME;
  if (home) {
    const cachePath = join(home, '.codex', 'models_cache.json');
    if (existsSync(cachePath)) {
      try {
        const cache = JSON.parse(readFileSync(cachePath, 'utf8')) as {
          models?: Array<{ slug?: string }>;
        };
        for (const m of cache.models ?? []) {
          if (typeof m.slug === 'string') {
            pushUnique(m.slug);
          }
        }
      } catch {
        // Ignore cache read issues
      }
    }
  }
  return candidates;
}

/**
 * Resolve model for codex invocation if the configured default was already rejected
 * or is absent from models_cache.json.
 */
export function resolveCodexFallbackModel(): string | undefined {
  const configuredModel = readConfiguredCodexModel();
  if (configuredModel && rejectedCodexModels.has(configuredModel)) {
    return verifiedCodexFallbackModel ?? listCodexFallbackCandidates(configuredModel)[0];
  }
  return undefined;
}

function emitIncrementalMapText(
  map: Map<string, number>,
  itemId: string,
  fullText: string
): string | null {
  const prevLen = map.get(itemId) ?? 0;
  if (fullText.length <= prevLen) return null;
  const delta = fullText.slice(prevLen);
  map.set(itemId, fullText.length);
  return delta;
}

export function parseCodexLine(line: string, state: ParserState): CliStreamEvent[] {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: CliStreamEvent[] = [];

  // Format A: codex-cli 0.42+ msg envelope ({ id, msg: { type, ... } })
  if (obj.msg && typeof obj.msg === 'object') {
    const msg = obj.msg as Record<string, unknown>;
    const msgType = msg.type;

    if (msgType === 'session_configured') {
      events.push({
        type: 'init',
        sessionId: typeof msg.session_id === 'string' ? msg.session_id : undefined,
        model: typeof msg.model === 'string' ? msg.model : undefined,
      });
    } else if (msgType === 'agent_message_delta' && typeof msg.delta === 'string') {
      state.hasStreamedText = true;
      state.hasEmittedAnyText = true;
      events.push({ type: 'text_delta', text: msg.delta });
    } else if (msgType === 'agent_message' && typeof msg.message === 'string') {
      if (!state.hasStreamedText && msg.message.length > 0) {
        state.hasEmittedAnyText = true;
        events.push({ type: 'text_delta', text: msg.message });
      }
    } else if (msgType === 'agent_reasoning_delta' && typeof msg.delta === 'string') {
      events.push({ type: 'reasoning_delta', text: msg.delta });
    } else if (msgType === 'agent_reasoning' && typeof msg.text === 'string') {
      if (!state.hasStreamedText && msg.text.length > 0) {
        events.push({ type: 'reasoning_delta', text: msg.text });
      }
    } else if (msgType === 'exec_command_begin') {
      const cmd = Array.isArray(msg.command) ? msg.command.join(' ') : String(msg.command ?? '');
      events.push({
        type: 'tool_start',
        id: typeof msg.call_id === 'string' ? msg.call_id : `cmd-${Date.now()}`,
        name: 'shell',
        input: cmd,
      });
    } else if (msgType === 'exec_command_end') {
      const out =
        typeof msg.formatted_output === 'string'
          ? msg.formatted_output
          : typeof msg.stdout === 'string'
            ? msg.stdout
            : '';
      events.push({
        type: 'tool_end',
        id: typeof msg.call_id === 'string' ? msg.call_id : '',
        output: safeJsonStringify(out, 600),
        isError: typeof msg.exit_code === 'number' ? msg.exit_code !== 0 : false,
      });
    } else if (msgType === 'token_count') {
      const info = msg.info as Record<string, unknown> | undefined;
      const totalUsage = (info?.total_token_usage ?? msg) as Record<string, unknown>;
      events.push({
        type: 'usage',
        usage: {
          inputTokens: typeof totalUsage.input_tokens === 'number' ? totalUsage.input_tokens : undefined,
          cachedInputTokens:
            typeof totalUsage.cached_input_tokens === 'number' ? totalUsage.cached_input_tokens : undefined,
          outputTokens: typeof totalUsage.output_tokens === 'number' ? totalUsage.output_tokens : undefined,
        },
      });
    } else if (msgType === 'error' || msgType === 'stream_error') {
      const errMsg = typeof msg.message === 'string' ? msg.message : safeJsonStringify(msg);
      events.push({ type: 'error', message: errMsg });
    }
    return events;
  }

  // Format B: newer codex exec --json (thread.*/turn.*/item.*)
  const type = obj.type;
  if (type === 'thread.started') {
    events.push({
      type: 'init',
      sessionId: typeof obj.thread_id === 'string' ? obj.thread_id : undefined,
    });
    return events;
  }

  if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
    const item = obj.item as Record<string, unknown> | undefined;
    if (!item) return events;
    const itemId = typeof item.id === 'string' ? item.id : 'default';
    const itemType = item.type;

    if (itemType === 'agent_message' && typeof item.text === 'string') {
      const delta = emitIncrementalMapText(state.itemTextLengths, itemId, item.text);
      if (delta) {
        state.hasStreamedText = true;
        state.hasEmittedAnyText = true;
        events.push({ type: 'text_delta', text: delta });
      }
    } else if (itemType === 'reasoning' && typeof item.text === 'string') {
      const delta = emitIncrementalMapText(state.itemReasoningLengths, itemId, item.text);
      if (delta) {
        events.push({ type: 'reasoning_delta', text: delta });
      }
    } else if (itemType === 'command_execution') {
      if (type === 'item.started') {
        events.push({
          type: 'tool_start',
          id: itemId,
          name: 'shell',
          input: typeof item.command === 'string' ? item.command : safeJsonStringify(item.command),
        });
      } else if (type === 'item.completed') {
        events.push({
          type: 'tool_end',
          id: itemId,
          output:
            typeof item.aggregated_output === 'string'
              ? safeJsonStringify(item.aggregated_output, 600)
              : undefined,
          isError: typeof item.exit_code === 'number' ? item.exit_code !== 0 : false,
        });
      }
    } else if (itemType === 'file_change' && type === 'item.completed') {
      events.push({
        type: 'tool_start',
        id: itemId,
        name: 'file_change',
        input: safeJsonStringify(item.changes ?? item),
      });
      events.push({
        type: 'tool_end',
        id: itemId,
        output: typeof item.status === 'string' ? item.status : 'applied',
      });
    }
    return events;
  }

  if (type === 'turn.completed') {
    const u = obj.usage as Record<string, unknown> | undefined;
    if (u) {
      events.push({
        type: 'usage',
        usage: {
          inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
          cachedInputTokens: typeof u.cached_input_tokens === 'number' ? u.cached_input_tokens : undefined,
          outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
        },
      });
    }
    return events;
  }

  if (type === 'error' || type === 'turn.failed') {
    const errObj = obj.error as Record<string, unknown> | undefined;
    const rawMessage =
      typeof obj.message === 'string'
        ? obj.message
        : typeof errObj?.message === 'string'
          ? errObj.message
          : safeJsonStringify(obj);
    events.push({ type: 'error', message: unwrapNestedErrorMessage(rawMessage) });
  }

  return events;
}

export const codexAdapter: CliAdapter = {
  id: 'codex',
  buildInvocation(opts: CliRunOptions) {
    const args: string[] = [
      'exec',
      // `-i` is variadic, so it must be followed by another flag, never by the trailing `-`
      ...(opts.images ?? []).flatMap((img) => ['-i', img]),
      '--json',
      '--skip-git-repo-check',
      '-c',
      'approval_policy="never"',
      '-C',
      opts.cwd,
      '-s',
      opts.accessMode === 'workspace-write' ? 'workspace-write' : 'read-only',
    ];

    for (const dir of opts.extraDirs ?? []) args.push('--add-dir', dir);
    // Workbench MCP servers as config overrides (JSON strings/arrays are valid TOML values)
    for (const [name, s] of validMcpServers(opts.extensions)) {
      const key = `mcp_servers.${name}`;
      if (s.url) {
        args.push('-c', `${key}.url=${JSON.stringify(s.url)}`);
        continue;
      }
      args.push('-c', `${key}.command=${JSON.stringify(s.command)}`, '-c', `${key}.args=${JSON.stringify(s.args ?? [])}`);
      const env = Object.entries(s.env ?? {});
      if (env.length > 0) {
        args.push('-c', `${key}.env={${env.map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(',')}}`);
      }
    }

    // Override ~/.codex/config.toml (often `xhigh`) for cheap phases; undefined keeps the user's default.
    if (opts.reasoningEffort) {
      args.push('-c', `model_reasoning_effort="${opts.reasoningEffort}"`);
    }

    const resolvedModel = opts.model?.trim() || resolveCodexFallbackModel();
    if (resolvedModel) {
      args.push('-m', resolvedModel);
    }

    // Read full prompt from stdin
    args.push('-');

    const fullPrompt = opts.systemPrompt?.trim()
      ? `[系统角色与约束]\n${opts.systemPrompt.trim()}\n\n[任务与上下文]\n${opts.prompt}`
      : opts.prompt;

    return {
      args,
      stdin: fullPrompt,
    };
  },
  parseLine: parseCodexLine,
  async run(opts: CliRunOptions) {
    const configuredDefault = readConfiguredCodexModel();
    const initialModel = opts.model?.trim() || resolveCodexFallbackModel();
    let attemptError = '';

    const runAttempt = (modelOverride: string | undefined, suppressUnsupportedError: boolean) => {
      attemptError = '';
      const displayModel = modelOverride || configuredDefault;
      if (displayModel) {
        opts.onEvent({ type: 'init', model: displayModel });
      }
      return runJsonlCliAdapter(this, {
        ...opts,
        model: modelOverride,
        onEvent: (ev) => {
          if (ev.type === 'error') {
            attemptError = ev.message;
            if (suppressUnsupportedError && MODEL_UNSUPPORTED_RE.test(ev.message)) {
              return;
            }
          }
          opts.onEvent(ev);
        },
      });
    };

    const first = await runAttempt(initialModel, !opts.model?.trim());
    if (
      first.aborted ||
      first.content.trim().length > 0 ||
      !MODEL_UNSUPPORTED_RE.test(attemptError || first.stderr)
    ) {
      if (!first.aborted && first.content.trim().length > 0 && initialModel) {
        verifiedCodexFallbackModel = initialModel;
      }
      return first;
    }

    // Mark rejected model and transparently retry with the best accessible fallback
    const rejectedName = initialModel || configuredDefault;
    if (rejectedName) {
      rejectedCodexModels.add(rejectedName);
    }

    const candidates = listCodexFallbackCandidates(rejectedName).slice(0, 3);
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const isLast = i === candidates.length - 1;
      const retry = await runAttempt(candidate, !isLast);
      if (retry.aborted || retry.content.trim().length > 0) {
        if (!retry.aborted && retry.content.trim().length > 0) {
          verifiedCodexFallbackModel = candidate;
        }
        return retry;
      }
      if (MODEL_UNSUPPORTED_RE.test(attemptError || retry.stderr)) {
        rejectedCodexModels.add(candidate);
      } else {
        return retry;
      }
    }

    // Surface original error if all fallbacks also failed
    if (attemptError) {
      opts.onEvent({ type: 'error', message: attemptError });
    }
    return first;
  },
};
