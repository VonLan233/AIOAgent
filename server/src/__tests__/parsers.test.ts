import { describe, expect, it } from 'vitest';
import { createParserState } from '../adapters/base.js';
import { claudeAdapter, parseClaudeLine } from '../adapters/claude.js';
import { codexAdapter, parseCodexLine } from '../adapters/codex.js';
import { geminiAdapter, parseGeminiLine } from '../adapters/gemini.js';

describe('Claude stream-json parser', () => {
  it('parses init, partial deltas without duplicating assistant text, tools, and result usage', () => {
    const state = createParserState();

    const e1 = parseClaudeLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-sonnet-4' }),
      state
    );
    expect(e1).toEqual([{ type: 'init', sessionId: 'sess-1', model: 'claude-sonnet-4' }]);

    const e2 = parseClaudeLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } },
      }),
      state
    );
    expect(e2).toEqual([{ type: 'text_delta', text: 'Hello ' }]);

    const e3 = parseClaudeLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Hello world' },
            { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'README.md' } },
          ],
        },
      }),
      state
    );
    // Text is skipped because partial deltas already streamed; tool_use is preserved
    expect(e3).toHaveLength(1);
    expect(e3[0].type).toBe('tool_start');

    const e4 = parseClaudeLine(
      JSON.stringify({
        type: 'result',
        session_id: 'sess-1',
        total_cost_usd: 0.012,
        duration_ms: 1450,
        usage: { input_tokens: 100, output_tokens: 50 },
        result: 'Hello world',
      }),
      state
    );
    expect(e4.some((e) => e.type === 'usage')).toBe(true);
    expect(e4.some((e) => e.type === 'text_delta')).toBe(false);
  });

  it('builds read-only plan invocation without OAuth or API keys', () => {
    const inv = claudeAdapter.buildInvocation({
      prompt: 'hi',
      systemPrompt: 'be concise',
      cwd: '/tmp',
      accessMode: 'read-only',
      binaryPath: '/opt/homebrew/bin/claude',
      onEvent: () => {},
    });
    expect(inv.args).toContain('-p');
    expect(inv.args).toContain('stream-json');
    expect(inv.args).toContain('plan');
    expect(inv.args).toContain('--append-system-prompt');
    expect(inv.stdin).toBe('hi');
  });
});

describe('Codex JSONL parser', () => {
  it('supports codex 0.42 msg envelope streaming deltas and deduplicates final agent_message', () => {
    const state = createParserState();
    const e1 = parseCodexLine(
      JSON.stringify({ id: '1', msg: { type: 'session_configured', session_id: 'codex-s1', model: 'o3' } }),
      state
    );
    expect(e1).toEqual([{ type: 'init', sessionId: 'codex-s1', model: 'o3' }]);

    const e2 = parseCodexLine(
      JSON.stringify({ id: '2', msg: { type: 'agent_message_delta', delta: 'Part 1' } }),
      state
    );
    expect(e2).toEqual([{ type: 'text_delta', text: 'Part 1' }]);

    const e3 = parseCodexLine(
      JSON.stringify({ id: '3', msg: { type: 'agent_message', message: 'Part 1' } }),
      state
    );
    expect(e3).toEqual([]);
  });

  it('supports newer thread/item JSONL format with incremental diffing', () => {
    const state = createParserState();
    const e1 = parseCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 't-1' }), state);
    expect(e1).toEqual([{ type: 'init', sessionId: 't-1' }]);

    const e2 = parseCodexLine(
      JSON.stringify({ type: 'item.updated', item: { id: 'i1', type: 'agent_message', text: 'Hello' } }),
      state
    );
    expect(e2).toEqual([{ type: 'text_delta', text: 'Hello' }]);

    const e3 = parseCodexLine(
      JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'Hello Codex' } }),
      state
    );
    expect(e3).toEqual([{ type: 'text_delta', text: ' Codex' }]);
  });

  it('builds sandboxed codex exec invocation', () => {
    const inv = codexAdapter.buildInvocation({
      prompt: 'fix bug',
      systemPrompt: 'role',
      cwd: '/tmp',
      accessMode: 'workspace-write',
      binaryPath: '/opt/homebrew/bin/codex',
      onEvent: () => {},
    });
    expect(inv.args).toContain('exec');
    expect(inv.args).toContain('--json');
    expect(inv.args).toContain('workspace-write');
    expect(inv.args.at(-1)).toBe('-');
    expect(inv.stdin).toContain('role');
    expect(inv.stdin).toContain('fix bug');
  });
});

describe('Gemini / AGY stream-json parser', () => {
  it('parses official Antigravity CLI (agy) init, step_update.text_delta streaming, and nested result envelope', () => {
    const state = createParserState();
    const e1 = parseGeminiLine(
      JSON.stringify({ event: 'init', conversation_id: 'conv-42', model: 'gemini-3-pro' }),
      state
    );
    expect(e1).toEqual([{ type: 'init', sessionId: 'conv-42', model: 'gemini-3-pro' }]);

    const e2 = parseGeminiLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Hello AGY',
        },
      }),
      state
    );
    expect(e2).toEqual([{ type: 'text_delta', text: 'Hello AGY' }]);

    const e3 = parseGeminiLine(
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: 'Hello AGY',
          duration_seconds: 2.5,
          usage: { input_tokens: 300, output_tokens: 90 },
        },
      }),
      state
    );
    // Already streamed via step_update.text_delta, so result.response is not duplicated
    expect(e3).toEqual([
      { type: 'usage', usage: { inputTokens: 300, outputTokens: 90, durationMs: 2500 } },
    ]);

    const inv = geminiAdapter.buildInvocation({
      prompt: 'research architecture',
      systemPrompt: 'be concise',
      cwd: '/tmp',
      accessMode: 'read-only',
      binaryPath: '/Users/test/.local/bin/agy',
      onEvent: () => {},
    });
    expect(inv.args).toContain('--sandbox');
    expect(inv.args).toContain('--output-format');
    expect(inv.args).toContain('stream-json');
    expect(inv.args).not.toContain('--mode');
    expect(inv.args).not.toContain('--disable-slash-commands');
    expect(inv.args.at(-2)).toBe('-p');
    expect(inv.args.at(-1)).toContain('research architecture');
    expect(inv.args.at(-1)).toContain('只读安全约束');
    expect(inv.stdin).toBe('');
  });

  it('also supports fallback @google/gemini-cli format and invocation', () => {
    const state = createParserState();
    const e1 = parseGeminiLine(
      JSON.stringify({ type: 'init', sessionId: 'g-1', model: 'gemini-2.5-pro' }),
      state
    );
    expect(e1).toEqual([{ type: 'init', sessionId: 'g-1', model: 'gemini-2.5-pro' }]);

    const e2 = parseGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: 'Hi ', delta: true }),
      state
    );
    expect(e2).toEqual([{ type: 'text_delta', text: 'Hi ' }]);

    const e3 = parseGeminiLine(
      JSON.stringify({ type: 'tool_use', id: 'gt1', tool: 'read_file', arguments: { path: 'a.ts' } }),
      state
    );
    expect(e3[0].type).toBe('tool_start');

    const e4 = parseGeminiLine(
      JSON.stringify({
        type: 'result',
        status: 'success',
        stats: { promptTokens: 200, responseTokens: 80, latencyMs: 900 },
      }),
      state
    );
    expect(e4).toEqual([
      { type: 'usage', usage: { inputTokens: 200, outputTokens: 80, durationMs: 900 } },
    ]);

    const inv = geminiAdapter.buildInvocation({
      prompt: 'research',
      cwd: '/tmp',
      accessMode: 'read-only',
      binaryPath: '/usr/local/bin/gemini',
      onEvent: () => {},
    });
    expect(inv.args).toContain('--output-format');
    expect(inv.args).toContain('stream-json');
    expect(inv.args).toContain('-p');
    expect(inv.stdin).toContain('research');
  });
});
