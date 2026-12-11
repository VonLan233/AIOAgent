import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { MCP_NAME_PATTERN, type ExtensionsConfig, type McpServerSpec, type MessageUsage } from '@aioagent/shared';
import type { CliAdapter, CliRunOptions, CliRunResult, CliStreamEvent, ParserState } from '../types.js';

/** MCP servers safe to pass on a command line: identifier-like name and a command or http(s) URL. */
export function validMcpServers(ext?: ExtensionsConfig): [string, McpServerSpec][] {
  return Object.entries(ext?.mcpServers ?? {}).filter(
    ([name, s]) =>
      MCP_NAME_PATTERN.test(name) &&
      (typeof s?.command === 'string' ? s.command.trim() !== '' : typeof s?.url === 'string' && /^https?:\/\//.test(s.url))
  );
}

export function createParserState(): ParserState {
  return {
    hasStreamedText: false,
    hasEmittedAnyText: false,
    itemTextLengths: new Map(),
    itemReasoningLengths: new Map(),
    lastCumulativeText: '',
  };
}

export function buildCleanEnv(adapterId?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Avoid nested Claude Code session guard when server is launched from inside Claude Code
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;

  // Claude Code uses its own bundled CA chain; inherited Homebrew SSL_CERT_FILE +
  // NODE_OPTIONS=--use-openssl-ca causes UNABLE_TO_GET_ISSUER_CERT_LOCALLY errors.
  if (adapterId === 'claude') {
    delete env.SSL_CERT_FILE;
    if (env.NODE_OPTIONS) {
      const cleaned = env.NODE_OPTIONS.replace(/--use-openssl-ca\b/g, '').trim();
      if (cleaned) {
        env.NODE_OPTIONS = cleaned;
      } else {
        delete env.NODE_OPTIONS;
      }
    }
  }

  const extraPaths = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${process.env.HOME ?? ''}/.npm-global/bin`,
    `${process.env.HOME ?? ''}/.local/bin`,
    `${process.env.HOME ?? ''}/.bun/bin`,
  ].filter(Boolean);

  const currentPath = env.PATH ?? '';
  const merged = Array.from(new Set([...currentPath.split(':').filter(Boolean), ...extraPaths]));
  env.PATH = merged.join(':');
  return env;
}

export async function runJsonlCliAdapter(
  adapter: Pick<CliAdapter, 'id' | 'buildInvocation' | 'parseLine'>,
  opts: CliRunOptions
): Promise<CliRunResult> {
  const { args, stdin } = adapter.buildInvocation(opts);
  const cwd = existsSync(opts.cwd) ? opts.cwd : process.cwd();
  const state = createParserState();

  let content = '';
  let reasoning = '';
  let sessionId: string | undefined = opts.resumeSessionId;
  let model: string | undefined = opts.model;
  let usage: MessageUsage | undefined;
  let stderr = '';
  let lastErrorMessage = '';
  let aborted = false;

  const startedAt = Date.now();

  const dispatch = (ev: CliStreamEvent) => {
    switch (ev.type) {
      case 'init':
        if (ev.sessionId) sessionId = ev.sessionId;
        if (ev.model) model = ev.model;
        break;
      case 'text_delta':
        content += ev.text;
        break;
      case 'reasoning_delta':
        reasoning += ev.text;
        break;
      case 'usage':
        usage = { ...usage, ...ev.usage };
        break;
      case 'error':
        lastErrorMessage = ev.message;
        break;
      default:
        break;
    }
    opts.onEvent(ev);
  };

  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(opts.binaryPath, args, {
      cwd,
      env: buildCleanEnv(adapter.id),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutBuffer = '';
    let killTimer: NodeJS.Timeout | null = null;

    const onAbort = () => {
      aborted = true;
      if (!child.killed) {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          if (!child.killed) {
            child.kill('SIGKILL');
          }
        }, 1500);
      }
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          const events = adapter.parseLine(line, state);
          for (const ev of events) {
            dispatch(ev);
          }
        }
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      // Cap stderr buffer to 32KB
      if (stderr.length > 32768) {
        stderr = stderr.slice(-32768);
      }
    });

    child.on('error', (err) => {
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(new Error(`无法启动 ${adapter.id} CLI (${opts.binaryPath}): ${err.message}`));
    });

    child.on('close', (exitCode) => {
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);

      const trailing = stdoutBuffer.trim();
      if (trailing.length > 0) {
        const events = adapter.parseLine(trailing, state);
        for (const ev of events) {
          dispatch(ev);
        }
      }

      const durationMs = Date.now() - startedAt;
      const finalUsage: MessageUsage = {
        ...usage,
        durationMs: usage?.durationMs ?? durationMs,
      };

      if (!aborted && exitCode !== 0 && !content.trim() && !lastErrorMessage) {
        const detail = stderr.trim() || `CLI 进程异常退出 (code ${exitCode ?? 'unknown'})`;
        dispatch({ type: 'error', message: detail });
      }

      resolve({
        content: content.trim(),
        reasoning: reasoning.trim(),
        sessionId,
        model,
        usage: finalUsage,
        aborted,
        exitCode,
        stderr: stderr.trim(),
      });
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits early
    });
    if (stdin.length > 0) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

export function safeJsonStringify(value: unknown, maxLen = 400): string {
  try {
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
  } catch {
    return String(value);
  }
}
