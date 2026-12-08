import type {
  AgentId,
  CliSettings,
  PipelineStepConfig,
  Room,
  WorkspaceAccessMode,
} from '@aioagent/shared';
import { CliRegistry, getAdapter } from '../adapters/registry.js';
import { clip, resolveRunProfile } from './context.js';
import { PIPELINE_TEMPLATES } from './templates.js';

export interface PlannedPipeline {
  title: string;
  steps: Array<Omit<PipelineStepConfig, 'id'>>;
  plannedBy: AgentId | 'heuristic';
}

interface RawPlannedStep {
  title?: unknown;
  agentId?: unknown;
  rolePrompt?: unknown;
  accessMode?: unknown;
  requireApproval?: unknown;
}

interface RawPlanPayload {
  title?: unknown;
  steps?: unknown;
}

function normalizeAgentId(raw: unknown, available: AgentId[]): AgentId {
  const s = String(raw ?? '').toLowerCase();
  const candidate: AgentId =
    s.includes('codex') || s.includes('gpt')
      ? 'codex'
      : s.includes('gemini') || s.includes('agy')
        ? 'gemini'
        : 'claude';
  if (available.includes(candidate)) return candidate;
  return available[0] ?? candidate;
}

export function extractJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

export function parsePlannedPipelineJson(
  rawText: string,
  availableAgents: AgentId[],
  fallbackTitle: string
): Omit<PlannedPipeline, 'plannedBy'> | null {
  const jsonStr = extractJsonObject(rawText);
  if (!jsonStr) return null;

  let parsed: RawPlanPayload;
  try {
    parsed = JSON.parse(jsonStr) as RawPlanPayload;
  } catch {
    return null;
  }

  if (!Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    return null;
  }

  const validAgents: AgentId[] =
    availableAgents.length > 0 ? availableAgents : ['claude', 'codex', 'gemini'];

  const steps: Array<Omit<PipelineStepConfig, 'id'>> = [];
  for (const item of parsed.steps.slice(0, 5) as RawPlannedStep[]) {
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const rolePrompt = typeof item.rolePrompt === 'string' ? item.rolePrompt.trim() : '';
    if (!title || !rolePrompt) continue;

    const accessMode: WorkspaceAccessMode =
      item.accessMode === 'workspace-write' ? 'workspace-write' : 'read-only';

    steps.push({
      title: title.slice(0, 32),
      agentId: normalizeAgentId(item.agentId, validAgents),
      rolePrompt,
      accessMode,
      requireApproval: typeof item.requireApproval === 'boolean' ? item.requireApproval : true,
    });
  }

  if (steps.length === 0) return null;

  const title =
    typeof parsed.title === 'string' && parsed.title.trim()
      ? parsed.title.trim().slice(0, 30)
      : fallbackTitle;

  return { title, steps };
}

export function buildHeuristicPlan(
  goal: string,
  availableAgents: AgentId[]
): PlannedPipeline {
  const lower = goal.toLowerCase();
  const pickTemplateId =
    /ui|界面|样式|暗色|前端|css|设计|视觉|排版|颜色/.test(lower)
      ? 'redesign-ui'
      : /bug|报错|修复|异常|崩溃|失败|error|fix/.test(lower)
        ? 'fix-bug'
        : /调研|分析|评估|对比|评审|只读|不改代码/.test(lower)
          ? 'research-review'
          : 'build-feature';

  const tpl =
    PIPELINE_TEMPLATES.find((t) => t.id === pickTemplateId) ?? PIPELINE_TEMPLATES[0];
  const validAgents: AgentId[] =
    availableAgents.length > 0 ? availableAgents : ['claude', 'codex', 'gemini'];

  return {
    title: tpl.name.replace(/^[^\u4e00-\u9fa5a-zA-Z0-9]+\s*/, ''),
    steps: tpl.steps.map((s) => ({
      ...s,
      agentId: validAgents.includes(s.agentId) ? s.agentId : validAgents[0],
    })),
    plannedBy: 'heuristic',
  };
}

export async function autoPlanPipeline(params: {
  room: Room;
  goal: string;
  registry: CliRegistry;
  cliSettings: CliSettings;
}): Promise<PlannedPipeline> {
  const healthList = await params.registry.checkAll(params.cliSettings);
  const readyAgents = healthList.filter((h) => h.installed).map((h) => h.id);
  const fallback = buildHeuristicPlan(params.goal, readyAgents);

  // Pick fastest/strongest available planner CLI (Claude > Codex > Gemini)
  const plannerId: AgentId | undefined = (['claude', 'codex', 'gemini'] as AgentId[]).find((id) =>
    readyAgents.includes(id)
  );
  if (!plannerId) return fallback;

  const health = healthList.find((h) => h.id === plannerId);
  if (!health?.binaryPath) return fallback;

  const adapter = getAdapter(plannerId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  const systemPrompt = [
    '你是 AIOAgent 流水线自动编排器。请把用户的目标（或圆桌结论）拆解为 2 到 4 个清晰的分工步骤，合理分配给可用模型：',
    `- 当前可用模型：${readyAgents.join(', ')}`,
    '- 专长参考：gemini 擅长视觉/创意/大上下文调研；claude 擅长架构设计/规范制定/代码审查；codex 擅长代码实现/批量重构/测试验证。',
    '- 只输出严格合法的 JSON 对象，不要包含任何额外解释文字。',
    'JSON 格式：{"title":"简短流水线名称","steps":[{"title":"6-12字步骤名","agentId":"claude|codex|gemini","rolePrompt":"给该模型的具体执行指令（1-2句话）","accessMode":"read-only|workspace-write","requireApproval":true}]}',
  ].join('\n');

  const prompt = `目标（仅返回 JSON）：\n\n${clip(params.goal, 4000)}`;

  try {
    const result = await adapter.run({
      prompt,
      systemPrompt,
      cwd: params.room.workspace.directory,
      accessMode: 'read-only',
      ...resolveRunProfile('planner', 'read-only'),
      binaryPath: health.binaryPath,
      signal: controller.signal,
      onEvent: () => {},
    });

    const parsed = parsePlannedPipelineJson(result.content, readyAgents, fallback.title);
    if (parsed) {
      return {
        ...parsed,
        plannedBy: plannerId,
      };
    }
    return fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}
