import { describe, expect, it } from 'vitest';
import type { PipelineRun } from '@aioagent/shared';
import { buildPipelineStepPrompt, parseMentions } from '../orchestrator/context.js';
import { buildHeuristicPlan, parsePlannedPipelineJson } from '../orchestrator/planner.js';

describe('Roundtable @mention parser', () => {
  it('extracts deduplicated agent mentions in order', () => {
    expect(parseMentions('@codex 请帮我看看 @claude 的设计 @codex', ['claude', 'codex', 'gemini'])).toEqual([
      'codex',
      'claude',
    ]);
  });

  it('expands @all to enabled participants and maps @agy to gemini', () => {
    expect(parseMentions('@all 一起评审这个方案', ['claude', 'gemini'])).toEqual(['claude', 'gemini']);
    expect(parseMentions('@agy 请做调研', ['claude', 'codex', 'gemini'])).toEqual(['gemini']);
  });

  it('returns empty array when no mention is present', () => {
    expect(parseMentions('请大家讨论一下架构方案', ['claude', 'codex'])).toEqual([]);
  });
});

describe('Pipeline prompt handoff builder', () => {
  it('uses editedOutput over raw output and includes feedback on retry', () => {
    const run: PipelineRun = {
      id: 'p1',
      roomId: 'r1',
      title: 'Test Pipeline',
      goal: 'Build auth module',
      status: 'running',
      currentStepIndex: 1,
      createdAt: '',
      updatedAt: '',
      steps: [
        {
          stepId: 's1',
          title: 'Design',
          agentId: 'claude',
          rolePrompt: 'Architect',
          accessMode: 'read-only',
          requireApproval: true,
          status: 'approved',
          output: 'Raw draft',
          editedOutput: 'Human refined architecture spec',
        },
        {
          stepId: 's2',
          title: 'Implement',
          agentId: 'codex',
          rolePrompt: 'Coder',
          accessMode: 'workspace-write',
          requireApproval: false,
          status: 'running',
          output: '',
        },
      ],
    };

    const { systemPrompt, userPrompt } = buildPipelineStepPrompt(run, 1, 'Add unit tests too');
    expect(systemPrompt).toContain('Codex CLI');
    expect(userPrompt).toContain('Build auth module');
    expect(userPrompt).toContain('Human refined architecture spec');
    expect(userPrompt).not.toContain('Raw draft');
    expect(userPrompt).toContain('Add unit tests too');
  });
});

describe('Pipeline AI auto-planner parser and fallback', () => {
  it('parses fenced JSON plan and remaps unavailable agents to installed ones', () => {
    const raw = [
      '```json',
      JSON.stringify({
        title: 'UI 改版流',
        steps: [
          {
            title: '视觉设计',
            agentId: 'gemini',
            rolePrompt: '设计暗色 token',
            accessMode: 'read-only',
            requireApproval: true,
          },
          {
            title: '代码落地',
            agentId: 'codex',
            rolePrompt: '修改样式文件',
            accessMode: 'workspace-write',
            requireApproval: false,
          },
        ],
      }),
      '```',
    ].join('\n');

    const parsed = parsePlannedPipelineJson(raw, ['claude', 'codex'], '默认');
    expect(parsed).not.toBeNull();
    expect(parsed?.title).toBe('UI 改版流');
    expect(parsed?.steps).toHaveLength(2);
    // gemini not available -> automatically remapped to claude
    expect(parsed?.steps[0].agentId).toBe('claude');
    expect(parsed?.steps[1].agentId).toBe('codex');
  });

  it('picks UI redesign heuristic plan when goal mentions UI/dark theme', () => {
    const plan = buildHeuristicPlan('帮我重做暗色风格 UI 界面', ['claude', 'codex', 'gemini']);
    expect(plan.title).toContain('UI');
    expect(plan.steps[0].agentId).toBe('gemini');
    expect(plan.steps[1].agentId).toBe('codex');
  });
});
