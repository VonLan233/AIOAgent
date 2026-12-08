import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentId, PipelineRun, RoomMessage, ServerWsEvent, ToolActivity } from '@aioagent/shared';
import { claudeAdapter } from '../adapters/claude.js';
import { codexAdapter } from '../adapters/codex.js';
import { geminiAdapter } from '../adapters/gemini.js';
import {
  BUDGET,
  buildCritiquePrompt,
  buildPipelineStepPrompt,
  buildSynthesisPrompt,
  clip,
  formatRecentHistory,
  resolveRunProfile,
} from '../orchestrator/context.js';
import { createDeltaBuffer, MAX_TOOL_TEXT, MAX_TOOLS_PER_MESSAGE, pushTool } from '../orchestrator/roundtable.js';
import type { CliRunOptions } from '../types.js';

const baseOpts = (over: Partial<CliRunOptions> = {}): CliRunOptions => ({
  prompt: 'hi',
  cwd: '/tmp',
  accessMode: 'read-only',
  binaryPath: '/usr/local/bin/x',
  onEvent: () => {},
  ...over,
});

describe('WS delta coalescing', () => {
  afterEach(() => vi.useRealTimers());

  it('merges many tokens into one frame per interval and flushes immediately on demand', () => {
    vi.useFakeTimers();
    const frames: Array<Extract<ServerWsEvent, { type: 'message:delta' }>> = [];
    const buf = createDeltaBuffer('r1', 'm1', (ev) => frames.push(ev), 80);

    buf.push({ model: 'm-x' });
    for (let i = 0; i < 100; i++) buf.push({ text: 'a' });
    buf.push({ reasoning: 'think' });
    expect(frames).toHaveLength(0);

    vi.advanceTimersByTime(80);
    expect(frames).toEqual([
      { type: 'message:delta', roomId: 'r1', messageId: 'm1', deltaText: 'a'.repeat(100), deltaReasoning: 'think', model: 'm-x' },
    ]);

    buf.push({ text: 'tail' });
    buf.flush(); // e.g. before message:completed
    expect(frames.at(-1)).toEqual({ type: 'message:delta', roomId: 'r1', messageId: 'm1', deltaText: 'tail' });

    buf.flush(); // nothing pending → no empty frame
    vi.advanceTimersByTime(200);
    expect(frames).toHaveLength(2);
  });
});

describe('Tool log limits', () => {
  it('truncates tool text and keeps only the newest entries', () => {
    const tools: ToolActivity[] = [];
    for (let i = 0; i < MAX_TOOLS_PER_MESSAGE + 5; i++) {
      pushTool(tools, { id: `t${i}`, name: 'shell', output: 'x'.repeat(MAX_TOOL_TEXT + 500), status: 'done' });
    }
    expect(tools).toHaveLength(MAX_TOOLS_PER_MESSAGE);
    expect(tools[0].id).toBe('t5');
    expect(tools[0].output!.length).toBeLessThan(MAX_TOOL_TEXT + 50);
  });
});

describe('Context budgets', () => {
  const msg = (sender: RoomMessage['sender'], content: string, roundPhase?: RoomMessage['roundPhase']): RoomMessage => ({
    id: Math.random().toString(36),
    roomId: 'r',
    sender,
    senderLabel: '',
    content,
    roundPhase,
    tools: [],
    status: 'done',
    createdAt: '',
    updatedAt: '',
  });

  it('clip keeps head and tail within budget', () => {
    const out = clip(`HEAD${'x'.repeat(5000)}TAIL`, 1000);
    expect(out.startsWith('HEAD')).toBe(true);
    expect(out.endsWith('TAIL')).toBe(true);
    expect(out.length).toBeLessThan(1100);
    expect(clip('short', 1000)).toBe('short');
  });

  it('history keeps only recent user/conclusion messages within the total budget', () => {
    const history: RoomMessage[] = [];
    for (let i = 0; i < 20; i++) {
      history.push(msg('user', `Q${i} ${'q'.repeat(3000)}`));
      history.push(msg('claude', `POSITION${i}`, 'position'));
      history.push(msg('codex', `CRITIQUE${i}`, 'critique'));
      history.push(msg('claude', `SYN${i} ${'s'.repeat(3000)}`, 'synthesis'));
    }
    const text = formatRecentHistory(history);
    expect(text).not.toContain('POSITION');
    expect(text).not.toContain('CRITIQUE');
    expect(text).toContain('SYN19');
    expect(text).not.toContain('Q0 ');
    expect(text.length).toBeLessThanOrEqual(BUDGET.historyTotal + 200);
  });

  it('critique and synthesis prompts cap each model input', () => {
    const big = (id: AgentId) => ({ agentId: id, content: 'z'.repeat(50_000) });
    const critique = buildCritiquePrompt('topic', 'claude', [big('claude'), big('codex'), big('gemini')]);
    expect(critique.length).toBeLessThan(3 * (BUDGET.peerPerAgent + 100) + 200);
    const synthesis = buildSynthesisPrompt('topic', [big('claude'), big('codex')], [big('claude'), big('codex')]);
    expect(synthesis.length).toBeLessThan(2 * (BUDGET.synthesisPerAgent + 200) + 200);
  });

  it('pipeline handoff sends the previous step in full-ish and older steps as digests', () => {
    const step = (i: number, output: string) => ({
      stepId: `s${i}`,
      title: `Step${i}`,
      agentId: 'claude' as AgentId,
      rolePrompt: 'r',
      accessMode: 'read-only' as const,
      requireApproval: false,
      status: 'approved' as const,
      output,
    });
    const run: PipelineRun = {
      id: 'p',
      roomId: 'r',
      title: 't',
      goal: 'g',
      status: 'running',
      currentStepIndex: 3,
      createdAt: '',
      updatedAt: '',
      steps: [step(0, '甲'.repeat(20_000)), step(1, '乙'.repeat(20_000)), step(2, '丙'.repeat(20_000)), { ...step(3, ''), status: 'running' }],
    };
    const { userPrompt } = buildPipelineStepPrompt(run, 3);
    const count = (ch: string) => userPrompt.split(ch).length - 1;
    expect(count('甲')).toBeLessThanOrEqual(BUDGET.upstreamOlder);
    expect(count('丙')).toBeGreaterThan(BUDGET.upstreamOlder);
    expect(count('丙')).toBeLessThanOrEqual(BUDGET.upstreamPrev);
  });
});

describe('Per-phase cost profile', () => {
  it('eco lowers effort for read-only phases, keeps CLI default for write steps, disables tools for text phases', () => {
    expect(resolveRunProfile('position', 'read-only')).toEqual({ reasoningEffort: 'medium', textOnly: false });
    expect(resolveRunProfile('critique', 'read-only')).toEqual({ reasoningEffort: 'low', textOnly: true });
    expect(resolveRunProfile('synthesis', 'read-only')).toEqual({ reasoningEffort: 'medium', textOnly: true });
    expect(resolveRunProfile('pipeline', 'workspace-write')).toEqual({ textOnly: false });
    expect(resolveRunProfile('planner', 'read-only', 'deep')).toEqual({ reasoningEffort: 'low', textOnly: true });
    expect(resolveRunProfile('position', 'read-only', 'deep')).toEqual({ textOnly: false });
    expect(resolveRunProfile('synthesis', 'read-only', 'deep')).toEqual({ textOnly: true });
  });
});

describe('CLI argument generation', () => {
  it('claude: text-only disables tools and slash commands, passes effort, never uses --bare', () => {
    const args = claudeAdapter.buildInvocation(baseOpts({ textOnly: true, reasoningEffort: 'low' })).args;
    const i = args.indexOf('--tools');
    expect(args[i + 1]).toBe('');
    expect(args).toContain('--disable-slash-commands');
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'low']);
    expect(args).not.toContain('--bare');

    const plain = claudeAdapter.buildInvocation(baseOpts()).args;
    expect(plain).not.toContain('--tools');
    expect(plain).not.toContain('--effort');
  });

  it('codex: overrides model_reasoning_effort only when requested', () => {
    const args = codexAdapter.buildInvocation(baseOpts({ reasoningEffort: 'medium' })).args;
    expect(args).toContain('model_reasoning_effort="medium"');
    expect(args.at(-1)).toBe('-');
    const write = codexAdapter.buildInvocation(baseOpts({ accessMode: 'workspace-write' })).args;
    expect(write.join(' ')).not.toContain('model_reasoning_effort');
  });

  it('agy: keeps --sandbox (+ skip-permissions for write), adds effort and text-only guard', () => {
    const inv = geminiAdapter.buildInvocation(
      baseOpts({ binaryPath: '/x/agy', textOnly: true, reasoningEffort: 'low', systemPrompt: 'sys' })
    );
    expect(inv.args[0]).toBe('--sandbox');
    expect(inv.args).toContain('--disable-slash-commands');
    expect(inv.args).toContain('--effort');
    expect(inv.args).not.toContain('--dangerously-skip-permissions');
    expect(inv.args.at(-1)).toContain('不要遍历项目目录');

    const write = geminiAdapter.buildInvocation(baseOpts({ binaryPath: '/x/agy', accessMode: 'workspace-write' }));
    expect(write.args).toContain('--sandbox');
    expect(write.args).toContain('--dangerously-skip-permissions');
  });
});
