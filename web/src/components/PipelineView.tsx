import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Edit3,
  FastForward,
  GitBranch,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import {
  AGENT_CATALOG,
  type AgentHealth,
  type AgentId,
  type PipelineStepConfig,
  type PipelineTemplate,
  type Room,
  type WorkspaceAccessMode,
} from '@aioagent/shared';

interface PipelineViewProps {
  room: Room;
  agents: AgentHealth[];
  templates: PipelineTemplate[];
  running: boolean;
  promotedGoal?: string;
  onClearPromotedGoal: () => void;
  onStartPipeline: (body: {
    title: string;
    goal: string;
    templateId?: string;
    steps: Array<Omit<PipelineStepConfig, 'id'>>;
  }) => Promise<void>;
  onApproveStep: (editedOutput?: string) => Promise<void>;
  onRetryStep: (stepIndex: number, feedback?: string) => Promise<void>;
  onSkipStep: (stepIndex: number) => Promise<void>;
  onAbort: () => Promise<void>;
}

interface DraftStep {
  localId: string;
  title: string;
  agentId: AgentId;
  rolePrompt: string;
  accessMode: WorkspaceAccessMode;
  requireApproval: boolean;
}

function makeStepsFromTemplate(tpl: PipelineTemplate): DraftStep[] {
  return tpl.steps.map((s, idx) => ({
    localId: `${tpl.id}-${idx}-${Date.now()}`,
    title: s.title,
    agentId: s.agentId,
    rolePrompt: s.rolePrompt,
    accessMode: s.accessMode,
    requireApproval: s.requireApproval,
  }));
}

export function PipelineView({
  room,
  agents,
  templates,
  running,
  promotedGoal,
  onClearPromotedGoal,
  onStartPipeline,
  onApproveStep,
  onRetryStep,
  onSkipStep,
  onAbort,
}: PipelineViewProps) {
  const healthMap = new Map(agents.map((a) => [a.id, a]));
  const allReady = (['claude', 'codex', 'gemini'] as AgentId[]).every(
    (id) => healthMap.get(id)?.installed
  );
  const defaultTemplate =
    templates.find((t) => t.id === (allReady ? 'triad-dev' : 'dual-architect-build')) ??
    templates[0];

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    defaultTemplate?.id ?? 'dual-architect-build'
  );
  const [title, setTitle] = useState(defaultTemplate?.name ?? '自定义分工流水线');
  const [goal, setGoal] = useState('');
  const [steps, setSteps] = useState<DraftStep[]>(
    defaultTemplate ? makeStepsFromTemplate(defaultTemplate) : []
  );

  // Execution view state
  const [viewMode, setViewMode] = useState<'builder' | 'run'>(
    room.activePipeline ? 'run' : 'builder'
  );
  const [selectedStepIdx, setSelectedStepIdx] = useState(0);
  const [isEditingOutput, setIsEditingOutput] = useState(false);
  const [editedOutputDraft, setEditedOutputDraft] = useState('');
  const [retryFeedback, setRetryFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Sync templates when loaded
  useEffect(() => {
    if (steps.length === 0 && templates.length > 0) {
      const tpl = templates.find((t) => t.id === 'dual-architect-build') ?? templates[0];
      setSelectedTemplateId(tpl.id);
      setTitle(tpl.name);
      setSteps(makeStepsFromTemplate(tpl));
    }
  }, [templates, steps.length]);

  // Accept promoted goal from Roundtable
  useEffect(() => {
    if (promotedGoal) {
      setGoal(promotedGoal);
      setViewMode('builder');
      onClearPromotedGoal();
    }
  }, [promotedGoal, onClearPromotedGoal]);

  // Auto focus active running / waiting step
  useEffect(() => {
    if (room.activePipeline) {
      setSelectedStepIdx(room.activePipeline.currentStepIndex);
    }
  }, [room.activePipeline?.id, room.activePipeline?.currentStepIndex]);

  const applyTemplate = (tpl: PipelineTemplate) => {
    setSelectedTemplateId(tpl.id);
    setTitle(tpl.name);
    setSteps(makeStepsFromTemplate(tpl));
  };

  const updateStep = (idx: number, patch: Partial<DraftStep>) => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const addStep = () => {
    setSteps((prev) => [
      ...prev,
      {
        localId: `custom-${Date.now()}`,
        title: `自定义步骤 ${prev.length + 1}`,
        agentId: 'claude',
        rolePrompt: '请结合上游产物，完成本阶段交付并给出清晰的下一步交接说明。',
        accessMode: 'read-only',
        requireApproval: true,
      },
    ]);
  };

  const handleLaunch = async () => {
    if (!goal.trim() || steps.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await onStartPipeline({
        title,
        goal,
        templateId: selectedTemplateId,
        steps: steps.map(({ localId: _unused, ...rest }) => rest),
      });
      setViewMode('run');
      setSelectedStepIdx(0);
    } finally {
      setSubmitting(false);
    }
  };

  const pipeline = room.activePipeline;
  const activeStep = pipeline?.steps[selectedStepIdx];
  const isWaitingHere =
    pipeline?.status === 'waiting_approval' &&
    pipeline.currentStepIndex === selectedStepIdx &&
    activeStep?.status === 'waiting_approval';

  const handleApprove = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onApproveStep(isEditingOutput ? editedOutputDraft : undefined);
      setIsEditingOutput(false);
      setRetryFeedback('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetry = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onRetryStep(selectedStepIdx, retryFeedback.trim() || undefined);
      setIsEditingOutput(false);
      setRetryFeedback('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header */}
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0f131c] px-5 py-2.5">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b0e15] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('builder')}
              className={`rounded-md px-3 py-1 font-medium transition ${
                viewMode === 'builder'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              编排流水线
            </button>
            <button
              type="button"
              onClick={() => setViewMode('run')}
              disabled={!pipeline}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition disabled:opacity-40 ${
                viewMode === 'run'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              运行与审批
              {pipeline?.status === 'waiting_approval' && (
                <span className="h-2 w-2 rounded-full bg-amber-400" />
              )}
            </button>
          </div>
        </div>

        {running && (
          <button
            type="button"
            onClick={onAbort}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
          >
            <Square className="h-3 w-3 fill-current" />
            中止流水线
          </button>
        )}
      </div>

      {viewMode === 'builder' || !pipeline ? (
        /* Builder View */
        <div className="flex-1 overflow-y-auto p-5">
          <div className="mx-auto max-w-4xl space-y-5">
            {/* Template Picker */}
            <div>
              <div className="mb-2 text-xs font-semibold text-slate-300">选择分工模板（可自由修改）</div>
              <div className="grid gap-3 md:grid-cols-3">
                {templates.map((tpl) => {
                  const selected = tpl.id === selectedTemplateId;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className={`rounded-xl border p-3.5 text-left transition ${
                        selected
                          ? 'border-indigo-500/70 bg-indigo-500/10'
                          : 'border-slate-800 bg-[#121622] hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold text-white">{tpl.name}</div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                        {tpl.description}
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-1">
                        {tpl.steps.map((s, i) => (
                          <span
                            key={`${tpl.id}-${i}`}
                            className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            {i + 1}. {AGENT_CATALOG[s.agentId].name.split(' ')[0]}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Goal Input */}
            <div className="rounded-2xl border border-slate-800 bg-[#121622] p-4">
              <div className="mb-2 flex items-center justify-between">
                <label className="text-xs font-semibold text-white">流水线任务目标 / 上下文</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-56 rounded-lg border border-slate-700/80 bg-[#0b0e16] px-2.5 py-1 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                  placeholder="流水线名称"
                />
              </div>
              <textarea
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="描述要交付的任务目标、验收标准，或从圆桌讨论结果一键转入…"
                className="w-full rounded-xl border border-slate-700/80 bg-[#0b0e16] p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {/* Editable Steps */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-300">
                  角色分工步骤（按顺序接力，每步自动继承上游已确认产物）
                </span>
                <button
                  type="button"
                  onClick={addStep}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加步骤
                </button>
              </div>

              {steps.map((step, idx) => {
                const agentHealth = healthMap.get(step.agentId);
                const missing = agentHealth && !agentHealth.installed;
                return (
                  <div
                    key={step.localId}
                    className="rounded-2xl border border-slate-800 bg-[#121622] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-bold text-indigo-300">
                          {idx + 1}
                        </span>
                        <input
                          type="text"
                          value={step.title}
                          onChange={(e) => updateStep(idx, { title: e.target.value })}
                          className="rounded-lg border border-slate-700/80 bg-[#0b0e16] px-2.5 py-1 text-xs font-medium text-white focus:border-indigo-500 focus:outline-none"
                        />
                        <select
                          value={step.agentId}
                          onChange={(e) =>
                            updateStep(idx, { agentId: e.target.value as AgentId })
                          }
                          className="rounded-lg border border-slate-700/80 bg-[#0b0e16] px-2.5 py-1 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="claude">Claude Code</option>
                          <option value="codex">Codex CLI</option>
                          <option value="gemini">Gemini (AGY)</option>
                        </select>
                        <select
                          value={step.accessMode}
                          onChange={(e) =>
                            updateStep(idx, {
                              accessMode: e.target.value as WorkspaceAccessMode,
                            })
                          }
                          className="rounded-lg border border-slate-700/80 bg-[#0b0e16] px-2 py-1 text-[11px] text-slate-300 focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="read-only">只读模式</option>
                          <option value="workspace-write">工作区可写</option>
                        </select>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                          <input
                            type="checkbox"
                            checked={step.requireApproval}
                            onChange={(e) =>
                              updateStep(idx, { requireApproval: e.target.checked })
                            }
                            className="accent-indigo-500"
                          />
                          完成后暂停人工审批
                        </label>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveStep(idx, -1)}
                          disabled={idx === 0}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStep(idx, 1)}
                          disabled={idx === steps.length - 1}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        {steps.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setSteps((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {missing && (
                      <div className="mt-2.5 flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                        <span className="inline-flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                          {AGENT_CATALOG[step.agentId].name} 当前未安装，执行到此步会报错。你可以先改派给已安装的 CLI：
                        </span>
                        <div className="flex gap-1.5">
                          {(['claude', 'codex', 'gemini'] as AgentId[])
                            .filter((id) => healthMap.get(id)?.installed)
                            .map((id) => (
                              <button
                                key={id}
                                type="button"
                                onClick={() => updateStep(idx, { agentId: id })}
                                className="rounded bg-amber-500/20 px-2 py-0.5 font-medium text-amber-100 hover:bg-amber-500/35"
                              >
                                改派 {AGENT_CATALOG[id].name.split(' ')[0]}
                              </button>
                            ))}
                        </div>
                      </div>
                    )}

                    <textarea
                      rows={2}
                      value={step.rolePrompt}
                      onChange={(e) => updateStep(idx, { rolePrompt: e.target.value })}
                      className="mt-2.5 w-full rounded-xl border border-slate-800 bg-[#0b0e16] px-3 py-2 text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                      placeholder="输入这一步的角色职责与交付要求…"
                    />
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pb-6">
              <button
                type="button"
                onClick={() => void handleLaunch()}
                disabled={!goal.trim() || steps.length === 0 || submitting || running}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-40"
              >
                <Play className="h-4 w-4 fill-current" />
                {submitting ? '正在启动…' : '启动分工流水线'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Live Pipeline Execution & Approval View */
        <div className="flex flex-1 overflow-hidden">
          {/* Left Stepper */}
          <div className="w-72 shrink-0 overflow-y-auto border-r border-slate-800/80 bg-[#0e121b] p-4">
            <div className="mb-3">
              <div className="text-xs font-semibold text-white">{pipeline.title}</div>
              <div className="mt-1 line-clamp-2 text-[11px] text-slate-400">{pipeline.goal}</div>
            </div>

            <div className="space-y-2">
              {pipeline.steps.map((s, idx) => {
                const selected = idx === selectedStepIdx;
                return (
                  <button
                    key={s.stepId}
                    type="button"
                    onClick={() => {
                      setSelectedStepIdx(idx);
                      setIsEditingOutput(false);
                    }}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-indigo-500/60 bg-indigo-500/10'
                        : 'border-slate-800 bg-[#131824] hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        {idx + 1}. {s.title}
                      </span>
                      {s.status === 'running' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                      )}
                      {s.status === 'approved' && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      {s.status === 'waiting_approval' && (
                        <Clock className="h-3.5 w-3.5 text-amber-400" />
                      )}
                      {s.status === 'error' && (
                        <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span>{AGENT_CATALOG[s.agentId].name}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px]">
                        {s.status === 'pending'
                          ? '待执行'
                          : s.status === 'running'
                            ? '执行中'
                            : s.status === 'waiting_approval'
                              ? '待人工审批'
                              : s.status === 'approved'
                                ? '已通过'
                                : s.status === 'skipped'
                                  ? '已跳过'
                                  : '异常'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Step Output & Human Gate */}
          <div className="flex flex-1 flex-col overflow-hidden">
            {activeStep && (
              <>
                <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">
                        步骤 {selectedStepIdx + 1}：{activeStep.title}
                      </span>
                      <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                        {AGENT_CATALOG[activeStep.agentId].name}
                      </span>
                      <span className="rounded-md bg-slate-800/70 px-2 py-0.5 text-[10px] text-slate-400">
                        {activeStep.accessMode === 'workspace-write' ? '工作区可写' : '只读模式'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{activeStep.rolePrompt}</div>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  {activeStep.errorMessage && (
                    <div className="mb-4 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                      <div className="font-semibold text-rose-300">步骤执行出错</div>
                      <div className="mt-1 font-mono text-[11px]">{activeStep.errorMessage}</div>
                    </div>
                  )}

                  {isEditingOutput ? (
                    <textarea
                      rows={16}
                      value={editedOutputDraft}
                      onChange={(e) => setEditedOutputDraft(e.target.value)}
                      className="w-full rounded-xl border border-indigo-500/50 bg-[#0b0e16] p-4 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none"
                    />
                  ) : activeStep.editedOutput || activeStep.output ? (
                    <div className="markdown-body rounded-2xl border border-slate-800 bg-[#121620] p-5">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {activeStep.editedOutput ?? activeStep.output}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <div className="flex h-48 items-center justify-center text-xs text-slate-500">
                      {activeStep.status === 'running' ? (
                        <span className="inline-flex items-center gap-2 text-indigo-300">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          正在调用 {AGENT_CATALOG[activeStep.agentId].name} 执行本步骤…
                        </span>
                      ) : (
                        '该步骤尚未产出内容'
                      )}
                    </div>
                  )}
                </div>

                {/* Human Approval & Retry Bar */}
                {(isWaitingHere || activeStep.status === 'error' || activeStep.status === 'approved') && (
                  <div className="border-t border-slate-800 bg-[#0e121b] p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={retryFeedback}
                        onChange={(e) => setRetryFeedback(e.target.value)}
                        placeholder="如需重跑本步，可输入补充意见或修改要求…"
                        className="min-w-[220px] flex-1 rounded-xl border border-slate-700/80 bg-[#131824] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                      />

                      <button
                        type="button"
                        onClick={() => void handleRetry()}
                        disabled={running || submitting}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        重跑本步
                      </button>

                      {isWaitingHere && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              if (!isEditingOutput) {
                                setEditedOutputDraft(activeStep.editedOutput ?? activeStep.output);
                              }
                              setIsEditingOutput((v) => !v);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            {isEditingOutput ? '完成编辑' : '编辑交接稿'}
                          </button>

                          <button
                            type="button"
                            onClick={() => void onSkipStep(selectedStepIdx)}
                            disabled={running || submitting}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700"
                          >
                            <FastForward className="h-3.5 w-3.5" />
                            跳过
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleApprove()}
                            disabled={running || submitting}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {selectedStepIdx === pipeline.steps.length - 1
                              ? '确认验收完成'
                              : '通过并移交下一步'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
