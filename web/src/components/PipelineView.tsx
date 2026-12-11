import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  FastForward,
  GitBranch,
  Loader2,
  MessageSquare,
  PenTool,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  AGENT_CATALOG,
  type AgentHealth,
  type AgentId,
  type PipelineApproval,
  type PipelineStepConfig,
  type PipelineTemplate,
  type Room,
  type WorkspaceAccessMode,
} from '@aioagent/shared';
import { Markdown } from './MessageCard';

interface PipelineViewProps {
  room: Room;
  agents: AgentHealth[];
  templates: PipelineTemplate[];
  running: boolean;
  promotedGoal?: string;
  onClearPromotedGoal: () => void;
  onPlanPipeline: (goal: string) => Promise<{
    title: string;
    steps: Array<Omit<PipelineStepConfig, 'id'>>;
    plannedBy: string;
  }>;
  onStartPipeline: (body: {
    title: string;
    goal: string;
    templateId?: string;
    steps: Array<Omit<PipelineStepConfig, 'id'>>;
  }) => Promise<void>;
  onApproveStep: (approval: PipelineApproval) => Promise<void>;
  onRetryStep: (stepIndex: number, feedback?: string) => Promise<void>;
  onSkipStep: (stepIndex: number) => Promise<void>;
  onAbort: () => Promise<void>;
  onFollowUpRoundtable: (params: { sourceTitle: string; conclusion: string }) => Promise<void>;
  onFollowUpPipeline: (params: { sourceTitle: string; conclusion: string }) => Promise<void>;
}

interface DraftStep {
  localId: string;
  title: string;
  agentId: AgentId;
  rolePrompt: string;
  accessMode: WorkspaceAccessMode;
  requireApproval: boolean;
}

type RunPolicy = 'gate_each' | 'full_auto' | 'read_only';

const ALL_AGENTS: AgentId[] = ['claude', 'codex', 'gemini'];

const SHORT_NAME: Record<AgentId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

function makeStepsFromRaw(
  rawSteps: Array<Omit<PipelineStepConfig, 'id'>>,
  prefix: string
): DraftStep[] {
  return rawSteps.map((s, idx) => ({
    localId: `${prefix}-${idx}-${Date.now()}`,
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
  onPlanPipeline,
  onStartPipeline,
  onApproveStep,
  onRetryStep,
  onSkipStep,
  onAbort,
  onFollowUpRoundtable,
  onFollowUpPipeline,
}: PipelineViewProps) {
  const healthMap = new Map(agents.map((a) => [a.id, a]));
  const defaultTemplate = templates[0];

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    defaultTemplate?.id ?? 'build-feature'
  );
  const [title, setTitle] = useState(
    defaultTemplate?.name.replace(/^[^\u4e00-\u9fa5a-zA-Z0-9]+\s*/, '') ?? '开发新功能'
  );
  const [goal, setGoal] = useState('');
  const [steps, setSteps] = useState<DraftStep[]>(
    defaultTemplate ? makeStepsFromRaw(defaultTemplate.steps, defaultTemplate.id) : []
  );

  // Foolproof global controls
  const [runPolicy, setRunPolicy] = useState<RunPolicy>('gate_each');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planBadge, setPlanBadge] = useState<string | null>(null);
  const [fromRoundtableNotice, setFromRoundtableNotice] = useState(false);

  // Execution view state
  const [viewMode, setViewMode] = useState<'builder' | 'run'>(
    room.activePipeline ? 'run' : 'builder'
  );
  const [selectedStepIdx, setSelectedStepIdx] = useState(0);
  const [isEditingOutput, setIsEditingOutput] = useState(false);
  const [editedOutputDraft, setEditedOutputDraft] = useState('');
  const [retryFeedback, setRetryFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [branching, setBranching] = useState<'roundtable' | 'pipeline' | null>(null);

  useEffect(() => {
    if (steps.length === 0 && templates.length > 0) {
      const tpl = templates[0];
      setSelectedTemplateId(tpl.id);
      setTitle(tpl.name.replace(/^[^\u4e00-\u9fa5a-zA-Z0-9]+\s*/, ''));
      setSteps(makeStepsFromRaw(tpl.steps, tpl.id));
    }
  }, [templates, steps.length]);

  const runAutoPlan = async (targetGoal: string) => {
    if (!targetGoal.trim() || planning) return;
    setPlanning(true);
    setPlanBadge(null);
    try {
      const res = await onPlanPipeline(targetGoal);
      setSelectedTemplateId('ai-planned');
      setTitle(res.title);
      setSteps(makeStepsFromRaw(res.steps, 'ai'));
      setPlanBadge(
        res.plannedBy === 'heuristic'
          ? '已按任务类型自动匹配分工'
          : `已由 ${SHORT_NAME[res.plannedBy as AgentId] ?? res.plannedBy} 智能拆解为 ${res.steps.length} 步`
      );
    } finally {
      setPlanning(false);
    }
  };

  // When promoted from Roundtable, fill goal and immediately auto-plan tailored steps
  useEffect(() => {
    if (promotedGoal) {
      setGoal(promotedGoal);
      setViewMode('builder');
      setFromRoundtableNotice(true);
      onClearPromotedGoal();
      void runAutoPlan(promotedGoal);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promotedGoal]);

  useEffect(() => {
    if (room.activePipeline) {
      setSelectedStepIdx(room.activePipeline.currentStepIndex);
    }
  }, [room.activePipeline?.id, room.activePipeline?.currentStepIndex]);

  const applyTemplate = (tpl: PipelineTemplate) => {
    setSelectedTemplateId(tpl.id);
    setTitle(tpl.name.replace(/^[^\u4e00-\u9fa5a-zA-Z0-9]+\s*/, ''));
    setSteps(makeStepsFromRaw(tpl.steps, tpl.id));
    setPlanBadge(null);
    if (tpl.id === 'research-review') {
      setRunPolicy('read_only');
    } else if (runPolicy === 'read_only') {
      setRunPolicy('gate_each');
    }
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
        title: `补充步骤 ${prev.length + 1}`,
        agentId: 'claude',
        rolePrompt: '结合上游产物，完成本阶段任务并输出清晰交接结论。',
        accessMode: 'read-only',
        requireApproval: true,
      },
    ]);
  };

  const handleLaunch = async () => {
    if (!goal.trim() || steps.length === 0 || submitting || planning) return;
    setSubmitting(true);
    try {
      const normalizedSteps = steps.map(({ localId: _unused, ...rest }, idx) => {
        const isLast = idx === steps.length - 1;
        return {
          ...rest,
          accessMode: runPolicy === 'read_only' ? ('read-only' as const) : rest.accessMode,
          requireApproval:
            runPolicy === 'full_auto'
              ? false
              : runPolicy === 'gate_each'
                ? !isLast
                : rest.requireApproval,
        };
      });

      await onStartPipeline({
        title,
        goal,
        templateId: selectedTemplateId,
        steps: normalizedSteps,
      });
      setViewMode('run');
      setSelectedStepIdx(0);
    } finally {
      setSubmitting(false);
    }
  };

  const latestSynthesis = useMemo(
    () =>
      [...room.messages]
        .reverse()
        .find((m) => m.roundPhase === 'synthesis' && m.status === 'done' && m.content.trim())?.content,
    [room.messages]
  );

  const pipeline = room.activePipeline;
  const activeStep = pipeline?.steps[selectedStepIdx];
  const activeStepMessage = activeStep
    ? [...room.messages]
        .reverse()
        .find((m) => (activeStep.messageId && m.id === activeStep.messageId) || m.pipelineStepId === activeStep.stepId)
    : undefined;

  // Locate the final review / concluding step with output for follow-up iteration
  const finalStepWithOutput = pipeline
    ? [...pipeline.steps]
        .reverse()
        .find((s) => s.status !== 'skipped' && (s.editedOutput ?? s.output).trim().length > 0)
    : undefined;
  const activeStepOutput = (activeStep?.editedOutput ?? activeStep?.output ?? '').trim();
  const finalConclusion = (
    finalStepWithOutput?.editedOutput ??
    finalStepWithOutput?.output ??
    ''
  ).trim();

  const triggerFollowUp = async (target: 'roundtable' | 'pipeline', customConclusion?: string) => {
    if (!pipeline || branching) return;
    const conclusion = (customConclusion ?? finalConclusion).trim();
    if (!conclusion) return;
    setBranching(target);
    try {
      const payload = { sourceTitle: pipeline.title, conclusion };
      if (target === 'roundtable') {
        await onFollowUpRoundtable(payload);
      } else {
        await onFollowUpPipeline(payload);
      }
    } finally {
      setBranching(null);
    }
  };
  const isWaitingHere =
    pipeline?.status === 'waiting_approval' &&
    pipeline.currentStepIndex === selectedStepIdx &&
    activeStep?.status === 'waiting_approval';

  const handleApprove = async () => {
    if (submitting || !pipeline || !activeStep || !activeStep.messageId) return;
    setSubmitting(true);
    try {
      await onApproveStep({
        pipelineId: pipeline.id,
        stepId: activeStep.stepId,
        messageId: activeStep.messageId,
        editedOutput: isEditingOutput ? editedOutputDraft : undefined,
      });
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
      {/* Top Sub-header */}
      <div className="flex items-center justify-between border-b border-line bg-surface px-5 py-2.5">
        <div className="inline-flex rounded-md border border-line bg-bg p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setViewMode('builder')}
            className={`rounded-md px-3 py-1 font-medium transition ${
              viewMode === 'builder'
                ? 'bg-raised text-fg'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            快速安排分工
          </button>
          <button
            type="button"
            onClick={() => setViewMode('run')}
            disabled={!pipeline}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition disabled:opacity-40 ${
              viewMode === 'run'
                ? 'bg-raised text-fg'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            进度与确认
            {pipeline?.status === 'waiting_approval' && (
              <span className="h-2 w-2 animate-pulse motion-reduce:animate-none rounded-full bg-warn" />
            )}
          </button>
        </div>

        {running && (
          <button
            type="button"
            onClick={onAbort}
            className="inline-flex items-center gap-1.5 rounded-md border border-err/40 bg-err/10 px-3 py-1 text-xs font-medium text-fg hover:bg-err/20"
          >
            <Square className="h-3 w-3 fill-current text-err" />
            停止执行
          </button>
        )}
      </div>

      {viewMode === 'builder' || !pipeline ? (
        /* Foolproof 2-step Builder */
        <div className="flex-1 overflow-y-auto px-5 py-5">
          <div className="mx-auto max-w-5xl space-y-5">
            {fromRoundtableNotice && (
              <div className="flex items-center justify-between rounded-md border border-line bg-raised px-4 py-2.5 text-xs text-fg-muted">
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-fg-muted" />
                  已自动带入圆桌讨论结论，正在为你智能排好分工步骤，确认后直接点底部「一键启动」即可。
                </span>
                <button
                  type="button"
                  onClick={() => setFromRoundtableNotice(false)}
                  className="text-[11px] text-fg-muted hover:text-fg"
                >
                  知道了
                </button>
              </div>
            )}

            {/* Step 1: Plain-language Goal + 1-click Scenarios + AI Auto-Plan */}
            <section className="rounded-md border border-line bg-surface p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-raised text-xs font-bold text-fg">
                    1
                  </span>
                  <h2 className="text-sm font-semibold text-fg">你想让三个模型合力完成什么？</h2>
                </div>
                <button
                  type="button"
                  onClick={() => void runAutoPlan(goal)}
                  disabled={!goal.trim() || planning || running}
                  className="inline-flex items-center gap-1.5 rounded-md border border-fg-subtle bg-raised px-3.5 py-1.5 text-xs font-medium text-fg-muted transition hover:bg-line hover:text-fg disabled:opacity-40"
                >
                  {planning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {planning ? 'AI 正在为你排分工…' : '✨ AI 智能自动分工'}
                </button>
              </div>

              <textarea
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  // Tab / → on an empty goal pulls in the latest moderator plan and auto-plans it
                  if (!goal && latestSynthesis && !e.shiftKey && (e.key === 'Tab' || e.key === 'ArrowRight')) {
                    e.preventDefault();
                    setGoal(latestSynthesis);
                    void runAutoPlan(latestSynthesis);
                  }
                }}
                placeholder={
                  latestSynthesis
                    ? '按 Tab ⇥ 带入最近一次圆桌主持人方案，自动拆解分工'
                    : '用大白话写下目标即可，例如：「按刚才圆桌的暗色方案重新整理这个工作台的 UI」或「给项目加上三栏对比视图」…'
                }
                className="w-full rounded-md border border-line bg-bg p-3.5 text-sm leading-relaxed text-fg placeholder:text-fg-muted focus:border-fg-muted focus:outline-none"
              />

              {/* Quick Scenario Chips */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-fg-muted">或一键套用常见场景：</span>
                {templates.map((tpl) => {
                  const active = selectedTemplateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-fg-subtle bg-raised text-fg'
                          : 'border-line bg-bg text-fg-muted hover:border-fg-subtle hover:text-fg'
                      }`}
                      title={tpl.description}
                    >
                      {tpl.name}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Step 2: Visual Horizontal Flow Cards */}
            <section className="rounded-md border border-line bg-surface p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-raised text-xs font-bold text-fg">
                    2
                  </span>
                  <h2 className="text-sm font-semibold text-fg">
                    分工流程预览（点卡片上的模型名即可秒换谁来做）
                  </h2>
                  {planBadge && (
                    <span className="rounded-md bg-ok/15 px-2.5 py-0.5 text-[11px] text-ok">
                      {planBadge}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${
                    showAdvanced
                      ? 'border-fg-subtle bg-raised text-fg-muted'
                      : 'border-line bg-bg text-fg-muted hover:text-fg'
                  }`}
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  {showAdvanced ? '收起高级编辑' : '高级编辑（提示词/增删步骤）'}
                </button>
              </div>

              {planning ? (
                <div className="flex h-36 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-fg-subtle bg-bg text-xs text-fg-muted">
                  <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
                  <span>正在根据你的目标自动拆解步骤并匹配最合适的模型…</span>
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-3">
                  {steps.map((step, idx) => {
                    const agentHealth = healthMap.get(step.agentId);
                    const missing = agentHealth && !agentHealth.installed;
                    const effectiveAccess: WorkspaceAccessMode =
                      runPolicy === 'read_only' ? 'read-only' : step.accessMode;

                    return (
                      <div key={step.localId} className="relative flex items-stretch">
                        <div className="flex w-full flex-col justify-between rounded-md border border-line bg-bg p-4 transition hover:border-fg-subtle">
                          <div>
                            {/* Header */}
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-raised text-[11px] font-bold text-fg-muted">
                                  {idx + 1}
                                </span>
                                {showAdvanced ? (
                                  <input
                                    type="text"
                                    value={step.title}
                                    onChange={(e) => updateStep(idx, { title: e.target.value })}
                                    className="w-full rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-semibold text-fg focus:border-fg-muted focus:outline-none"
                                  />
                                ) : (
                                  <span className="text-xs font-semibold text-fg">
                                    {step.title}
                                  </span>
                                )}
                              </div>

                              {/* Clickable read/write pill */}
                              <button
                                type="button"
                                disabled={runPolicy === 'read_only'}
                                onClick={() =>
                                  updateStep(idx, {
                                    accessMode:
                                      step.accessMode === 'workspace-write'
                                        ? 'read-only'
                                        : 'workspace-write',
                                  })
                                }
                                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                                  effectiveAccess === 'workspace-write'
                                    ? 'bg-warn/15 text-warn hover:bg-warn/25'
                                    : 'bg-raised text-fg-muted hover:text-fg'
                                } disabled:opacity-60`}
                                title="点击切换该步骤是否允许修改工作区代码"
                              >
                                {effectiveAccess === 'workspace-write' ? (
                                  <>
                                    <PenTool className="h-2.5 w-2.5" />
                                    改代码
                                  </>
                                ) : (
                                  <>
                                    <Eye className="h-2.5 w-2.5" />
                                    只读
                                  </>
                                )}
                              </button>
                            </div>

                            {/* 1-Click Model Switcher Pills */}
                            <div className="mt-3 flex items-center gap-1.5">
                              {ALL_AGENTS.map((aid) => {
                                const selected = step.agentId === aid;
                                const installed = healthMap.get(aid)?.installed ?? true;
                                return (
                                  <button
                                    key={aid}
                                    type="button"
                                    onClick={() => updateStep(idx, { agentId: aid })}
                                    style={{ '--agent': AGENT_CATALOG[aid].accentColor } as CSSProperties}
                                    className={`flex-1 rounded-md border py-1 text-[11px] font-medium transition ${
                                      selected
                                        ? 'border-(--agent) bg-raised text-(--agent)'
                                        : 'border-line bg-surface text-fg-muted hover:border-fg-subtle hover:text-fg'
                                    }`}
                                    title={
                                      installed
                                        ? `点击把这一步交给 ${AGENT_CATALOG[aid].name}`
                                        : `${AGENT_CATALOG[aid].name} 未安装`
                                    }
                                  >
                                    {SHORT_NAME[aid]}
                                  </button>
                                );
                              })}
                            </div>

                            {missing && (
                              <div className="mt-2 flex items-center gap-1.5 rounded-md bg-warn/10 px-2.5 py-1 text-[10px] text-warn">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                该 CLI 未安装，点上方按钮改派其他模型
                              </div>
                            )}

                            {/* Summary or editable Role Prompt */}
                            {showAdvanced ? (
                              <textarea
                                rows={3}
                                value={step.rolePrompt}
                                onChange={(e) => updateStep(idx, { rolePrompt: e.target.value })}
                                className="mt-2.5 w-full rounded-md border border-line bg-surface p-2 text-[11px] leading-relaxed text-fg focus:border-fg-muted focus:outline-none"
                              />
                            ) : (
                              <p className="mt-2.5 line-clamp-3 text-[11px] leading-relaxed text-fg-muted">
                                {step.rolePrompt}
                              </p>
                            )}
                          </div>

                          {/* Advanced reorder/delete footer */}
                          {showAdvanced && (
                            <div className="mt-3 flex items-center justify-between border-t border-line pt-2">
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => moveStep(idx, -1)}
                                  disabled={idx === 0}
                                  className="rounded-md p-1 text-fg-muted hover:bg-raised hover:text-fg disabled:opacity-30"
                                  title="往前移"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveStep(idx, 1)}
                                  disabled={idx === steps.length - 1}
                                  className="rounded-md p-1 text-fg-muted hover:bg-raised hover:text-fg disabled:opacity-30"
                                  title="往后移"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                              </div>
                              {steps.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSteps((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-err hover:bg-err/15 hover:text-fg"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  删除
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {idx < steps.length - 1 && (
                          <div className="hidden items-center pl-2 text-fg-subtle md:flex">
                            <ArrowRight className="h-4 w-4" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {showAdvanced && (
                <div className="mt-3 flex items-center justify-between">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-60 rounded-md border border-line bg-bg px-2.5 py-1 text-xs text-fg-muted focus:border-fg-muted focus:outline-none"
                    placeholder="流水线名称"
                  />
                  <button
                    type="button"
                    onClick={addStep}
                    className="inline-flex items-center gap-1 rounded-md border border-line bg-raised px-3 py-1.5 text-xs text-fg hover:bg-line"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    增加一步
                  </button>
                </div>
              )}
            </section>

            {/* Step 3: Global Execution Policy + 1-Click Launch */}
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-line bg-surface px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-fg-muted">执行方式：</span>
                {(
                  [
                    {
                      id: 'gate_each',
                      label: '🚦 每步我来把关',
                      hint: '每做完一步暂停，点一下再交给下一个模型（推荐）',
                    },
                    {
                      id: 'full_auto',
                      label: '🚀 全自动跑完',
                      hint: '中间不打断，自动接力完成全部步骤',
                    },
                    {
                      id: 'read_only',
                      label: '🔍 全程只读不改文件',
                      hint: '强制所有步骤仅分析出方案，绝不修改工作区文件',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRunPolicy(opt.id)}
                    title={opt.hint}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                      runPolicy === opt.id
                        ? 'border-fg-subtle bg-raised text-fg'
                        : 'border-line bg-bg text-fg-muted hover:text-fg'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void handleLaunch()}
                disabled={!goal.trim() || steps.length === 0 || submitting || planning || running}
                className="inline-flex items-center gap-2 rounded-md bg-fg px-6 py-2.5 text-sm font-semibold text-bg transition hover:bg-fg/90 disabled:opacity-40"
              >
                <Play className="h-4 w-4 fill-current" />
                {submitting ? '正在启动…' : '一键启动流水线'}
              </button>
            </section>
          </div>
        </div>
      ) : (
        /* Live Pipeline Execution & Dead-Simple Approval View */
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Top Horizontal Stepper */}
          <div className="border-b border-line bg-surface px-5 py-3.5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-semibold text-fg">{pipeline.title}</span>
                <span className="ml-2 text-[11px] text-fg-muted">
                  {pipeline.status === 'completed'
                    ? '✅ 全部完成'
                    : pipeline.status === 'waiting_approval'
                      ? '⏳ 等待你确认后进入下一步'
                      : pipeline.status === 'running'
                        ? '⚙️ 执行中…'
                        : pipeline.status === 'error'
                          ? '⚠️ 执行遇到错误'
                          : '已停止'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('builder')}
                className="rounded-md border border-line bg-raised px-2.5 py-1 text-[11px] text-fg-muted hover:text-fg"
              >
                发起新任务
              </button>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {pipeline.steps.map((s, idx) => {
                const selected = idx === selectedStepIdx;
                return (
                  <div key={s.stepId} className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStepIdx(idx);
                        setIsEditingOutput(false);
                      }}
                      style={{ '--agent': AGENT_CATALOG[s.agentId].accentColor } as CSSProperties}
                      className={`flex min-w-[180px] items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition ${
                        selected
                          ? 'border-(--agent) bg-raised'
                          : 'border-line bg-raised hover:border-fg-subtle'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-fg">
                          {idx + 1}. {s.title}
                        </div>
                        <div className="mt-0.5 text-[10px] text-fg-muted">
                          <span className="text-(--agent)">{SHORT_NAME[s.agentId]}</span> ·{' '}
                          {s.status === 'pending'
                            ? '排队中'
                            : s.status === 'running'
                              ? '干活中…'
                              : s.status === 'waiting_approval'
                                ? '等你确认'
                                : s.status === 'approved'
                                  ? '已完成'
                                  : s.status === 'skipped'
                                    ? '已跳过'
                                    : '出错'}
                        </div>
                      </div>
                      {s.status === 'running' && (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none text-fg-muted" />
                      )}
                      {s.status === 'approved' && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                      )}
                      {s.status === 'waiting_approval' && (
                        <Clock className="h-4 w-4 shrink-0 text-warn" />
                      )}
                      {s.status === 'error' && (
                        <ShieldAlert className="h-4 w-4 shrink-0 text-err" />
                      )}
                    </button>
                    {idx < pipeline.steps.length - 1 && (
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Step Output Stage */}
          {activeStep && (
            <>
              <div className="flex-1 overflow-y-auto p-5">
                <div className="mx-auto max-w-4xl">
                  {/* Follow-up Iteration Banner based on Final Review Conclusion */}
                  {pipeline.status === 'completed' && finalConclusion && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-ok/35 bg-surface px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                          <span>流水线已完成 · 可直接基于最终审查结论发起下一轮迭代</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-fg-muted">
                          将自动保留当前历史记录，并以「{finalStepWithOutput?.title}」的结论创建新协作室
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void triggerFollowUp('roundtable')}
                          disabled={running || branching !== null}
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-1.5 text-xs font-medium text-fg hover:bg-line disabled:opacity-40"
                        >
                          {branching === 'roundtable' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MessageSquare className="h-3.5 w-3.5" />
                          )}
                          基于结论发起新圆桌
                        </button>
                        <button
                          type="button"
                          onClick={() => void triggerFollowUp('pipeline')}
                          disabled={running || branching !== null}
                          className="inline-flex items-center gap-1.5 rounded-md bg-fg px-3.5 py-1.5 text-xs font-semibold text-bg hover:bg-fg/90 disabled:opacity-40"
                        >
                          {branching === 'pipeline' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <GitBranch className="h-3.5 w-3.5" />
                          )}
                          基于结论发起新流水线
                        </button>
                      </div>
                    </div>
                  )}

                  {(activeStep.errorMessage || activeStepMessage?.errorMessage) && (
                    <div className="mb-4 rounded-md border border-err/35 bg-surface p-3 text-xs text-fg">
                      <div className="font-semibold text-err">步骤执行出错</div>
                      <div className="mt-1 font-mono text-[11px]">
                        {activeStep.errorMessage || activeStepMessage?.errorMessage}
                      </div>
                    </div>
                  )}

                  {/* Live CLI Tool Activity Feed */}
                  {activeStepMessage && activeStepMessage.tools.length > 0 && (
                    <div className="mb-4 rounded-md border border-line bg-surface p-3">
                      <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-fg-muted">
                        <span>
                          实时工具动态（{activeStepMessage.tools.length} 次操作）
                        </span>
                        {activeStep.status === 'running' && (
                          <span className="inline-flex items-center gap-1 text-fg">
                            <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />
                            执行中
                          </span>
                        )}
                      </div>
                      <div className="max-h-44 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                        {activeStepMessage.tools.slice(-10).map((tool) => (
                          <div
                            key={tool.id}
                            className="flex items-start justify-between gap-2 rounded bg-bg px-2.5 py-1.5"
                          >
                            <div className="min-w-0 flex-1">
                              <span className="font-semibold text-fg">{tool.name}</span>
                              {tool.input && (
                                <span className="ml-2 break-all text-fg-muted">
                                  {tool.input.length > 140 ? `${tool.input.slice(0, 140)}…` : tool.input}
                                </span>
                              )}
                            </div>
                            <span
                              className={`shrink-0 ${
                                tool.status === 'error'
                                  ? 'text-err'
                                  : tool.status === 'running'
                                    ? 'text-warn'
                                    : 'text-ok'
                              }`}
                            >
                              {tool.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {isEditingOutput ? (
                    <textarea
                      rows={18}
                      value={editedOutputDraft}
                      onChange={(e) => setEditedOutputDraft(e.target.value)}
                      className="w-full rounded-md border border-fg-subtle bg-bg p-4 font-mono text-xs leading-relaxed text-fg focus:outline-none"
                    />
                  ) : activeStep.editedOutput || activeStep.output ? (
                    <div className="markdown-body rounded-md border border-line bg-surface p-5">
                      <Markdown text={activeStep.editedOutput ?? activeStep.output} />
                    </div>
                  ) : (
                    <div className="flex h-52 items-center justify-center text-xs text-fg-muted">
                      {activeStep.status === 'running' ? (
                        <span className="inline-flex items-center gap-2 text-fg-muted">
                          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                          {AGENT_CATALOG[activeStep.agentId].name} 正在执行「{activeStep.title}」…
                        </span>
                      ) : activeStep.status === 'approved' ? (
                        '该步骤已完成但未返回文本总结（可查看上方工具动态或点「重做本步」）'
                      ) : activeStep.status === 'error' ? (
                        '该步骤已中止或失败，可直接点击下方「重做本步」继续'
                      ) : (
                        '等待上一步完成后自动开始'
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Simple Bottom Action Bar */}
              {(isWaitingHere || activeStep.status === 'error' || activeStep.status === 'approved') && (
                <div className="border-t border-line bg-surface px-5 py-3.5">
                  <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={retryFeedback}
                      onChange={(e) => setRetryFeedback(e.target.value)}
                      placeholder="不满意？直接输入修改意见，点「重做本步」…"
                      className="min-w-[220px] flex-1 rounded-md border border-line bg-raised px-3.5 py-2 text-xs text-fg placeholder:text-fg-muted focus:border-fg-muted focus:outline-none"
                    />

                    <button
                      type="button"
                      onClick={() => void handleRetry()}
                      disabled={running || submitting}
                      className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs font-medium text-fg hover:bg-line disabled:opacity-40"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重做本步
                    </button>

                    {!isWaitingHere && activeStepOutput && (
                      <>
                        <button
                          type="button"
                          onClick={() => void triggerFollowUp('roundtable', activeStepOutput)}
                          disabled={running || branching !== null}
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs font-medium text-fg-muted hover:bg-line hover:text-fg disabled:opacity-40"
                          title="带着这一步的输出结论，开启一个新的三模型圆桌讨论"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          发起新圆桌
                        </button>
                        <button
                          type="button"
                          onClick={() => void triggerFollowUp('pipeline', activeStepOutput)}
                          disabled={running || branching !== null}
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs font-medium text-fg hover:bg-line disabled:opacity-40"
                          title="带着这一步的输出结论，自动拆解并开启新一轮流水线"
                        >
                          <GitBranch className="h-3.5 w-3.5" />
                          发起新流水线
                        </button>
                      </>
                    )}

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
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs font-medium text-fg-muted hover:bg-line"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          {isEditingOutput ? '完成编辑' : '微调交接稿'}
                        </button>

                        <button
                          type="button"
                          onClick={() => void onSkipStep(selectedStepIdx)}
                          disabled={running || submitting}
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs font-medium text-fg-muted hover:bg-line"
                        >
                          <FastForward className="h-3.5 w-3.5" />
                          跳过
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleApprove()}
                          disabled={running || submitting}
                          className="inline-flex items-center gap-1.5 rounded-md bg-fg px-4 py-2 text-xs font-semibold text-bg hover:bg-fg/90 disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {selectedStepIdx === pipeline.steps.length - 1
                            ? '确认完成'
                            : '没问题，交给下一步'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
