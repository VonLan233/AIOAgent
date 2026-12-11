import { nanoid } from 'nanoid';
import {
  AGENT_CATALOG,
  wantsFileOutput,
  type PipelineApproval,
  type PipelineRun,
  type PipelineStepConfig,
  type Room,
} from '@aioagent/shared';
import type { LocalStore } from '../store/db.js';
import { buildPipelineStepPrompt } from './context.js';
import type { BroadcastFn, RoundtableEngine, RunControllerManager } from './roundtable.js';

export class PipelineApprovalConflict extends Error {}

export class PipelineEngine {
  constructor(
    private readonly store: LocalStore,
    private readonly roundtable: Pick<RoundtableEngine, 'executeAgentTurn'>,
    private readonly runs: RunControllerManager,
    private readonly broadcast: BroadcastFn
  ) {}

  async startPipeline(
    roomId: string,
    params: {
      title: string;
      goal: string;
      templateId?: string;
      steps: Array<Omit<PipelineStepConfig, 'id'> & { id?: string }>;
    }
  ): Promise<PipelineRun> {
    const room = this.store.getRoom(roomId);
    if (!room) throw new Error(`找不到协作室 ${roomId}`);
    if (!params.goal.trim()) throw new Error('流水线目标不能为空');
    if (!params.steps || params.steps.length === 0) throw new Error('至少需要一个流水线步骤');

    const now = new Date().toISOString();
    const pipeline: PipelineRun = {
      id: nanoid(10),
      roomId,
      templateId: params.templateId,
      title: params.title.trim() || '自定义分工流水线',
      goal: params.goal.trim(),
      status: 'running',
      currentStepIndex: 0,
      steps: params.steps.map((s) => ({
        stepId: s.id ?? nanoid(8),
        title: s.title.trim() || '未命名步骤',
        agentId: s.agentId,
        rolePrompt: s.rolePrompt,
        accessMode: s.accessMode,
        requireApproval: s.requireApproval,
        model: s.model,
        status: 'pending',
        output: '',
      })),
      createdAt: now,
      updatedAt: now,
    };

    room.activeMode = 'pipeline';
    room.activePipeline = pipeline;
    this.store.saveRoom(room);
    this.broadcast({ type: 'pipeline:updated', roomId, pipeline });

    // Kick off asynchronously so HTTP returns the created pipeline immediately
    void this.runFromStep(room.id, 0);
    return pipeline;
  }

  async approveCurrentStep(roomId: string, approval: PipelineApproval): Promise<PipelineRun> {
    const room = this.store.getRoom(roomId);
    const pipeline = room?.activePipeline;
    const step = pipeline?.steps[pipeline.currentStepIndex];
    if (
      !room ||
      pipeline?.status !== 'waiting_approval' ||
      step?.status !== 'waiting_approval' ||
      pipeline.id !== approval.pipelineId ||
      step.stepId !== approval.stepId ||
      !step.messageId ||
      step.messageId !== approval.messageId
    ) {
      throw new PipelineApprovalConflict('待审批交接稿已变更，请刷新并核对当前步骤后再审批。');
    }

    if (approval.editedOutput !== undefined) {
      step.editedOutput = approval.editedOutput;
    }
    step.status = 'approved';
    pipeline.updatedAt = new Date().toISOString();

    const nextIndex = pipeline.currentStepIndex + 1;
    if (nextIndex >= pipeline.steps.length) {
      pipeline.status = 'completed';
      this.store.saveRoom(room);
      this.broadcast({ type: 'pipeline:updated', roomId, pipeline });
      return pipeline;
    }

    pipeline.currentStepIndex = nextIndex;
    pipeline.status = 'running';
    this.store.saveRoom(room);
    this.broadcast({ type: 'pipeline:updated', roomId, pipeline });

    void this.runFromStep(roomId, nextIndex);
    return pipeline;
  }

  async retryStep(roomId: string, stepIndex: number, feedback?: string): Promise<PipelineRun> {
    const room = this.store.getRoom(roomId);
    const pipeline = room?.activePipeline;
    if (!room || !pipeline) throw new Error('当前协作室没有进行中的流水线');
    if (stepIndex < 0 || stepIndex >= pipeline.steps.length) {
      throw new Error('无效的步骤索引');
    }

    // Reset this step and downstream steps
    for (let i = stepIndex; i < pipeline.steps.length; i++) {
      pipeline.steps[i].status = 'pending';
      pipeline.steps[i].output = '';
      pipeline.steps[i].editedOutput = undefined;
      pipeline.steps[i].errorMessage = undefined;
      pipeline.steps[i].messageId = undefined;
      pipeline.steps[i].startedAt = undefined;
      pipeline.steps[i].completedAt = undefined;
    }
    pipeline.currentStepIndex = stepIndex;
    pipeline.status = 'running';
    pipeline.updatedAt = new Date().toISOString();
    this.store.saveRoom(room);
    this.broadcast({ type: 'pipeline:updated', roomId, pipeline });

    void this.runFromStep(roomId, stepIndex, feedback);
    return pipeline;
  }

  async skipStep(roomId: string, stepIndex: number): Promise<PipelineRun> {
    const room = this.store.getRoom(roomId);
    const pipeline = room?.activePipeline;
    if (!room || !pipeline) throw new Error('当前协作室没有进行中的流水线');
    const step = pipeline.steps[stepIndex];
    if (!step) throw new Error('无效的步骤索引');

    step.status = 'skipped';
    const nextIndex = stepIndex + 1;
    if (nextIndex >= pipeline.steps.length) {
      pipeline.status = 'completed';
      pipeline.updatedAt = new Date().toISOString();
      this.store.saveRoom(room);
      this.broadcast({ type: 'pipeline:updated', roomId, pipeline });
      return pipeline;
    }

    pipeline.currentStepIndex = nextIndex;
    pipeline.status = 'running';
    pipeline.updatedAt = new Date().toISOString();
    this.store.saveRoom(room);
    this.broadcast({ type: 'pipeline:updated', roomId, pipeline });
    void this.runFromStep(roomId, nextIndex);
    return pipeline;
  }

  private async runFromStep(roomId: string, startIndex: number, firstStepFeedback?: string): Promise<void> {
    const room = this.store.getRoom(roomId);
    const pipeline = room?.activePipeline;
    if (!room || !pipeline) return;

    const controller = this.runs.create(roomId);
    const signal = controller.signal;

    try {
      for (let i = startIndex; i < pipeline.steps.length; i++) {
        if (signal.aborted) {
          pipeline.status = 'aborted';
          this.persistAndBroadcast(room, pipeline);
          return;
        }

        const step = pipeline.steps[i];
        const messageId = nanoid(12);
        pipeline.currentStepIndex = i;
        pipeline.status = 'running';
        step.status = 'running';
        step.messageId = messageId;
        step.startedAt = new Date().toISOString();
        step.errorMessage = undefined;
        this.persistAndBroadcast(room, pipeline);

        this.broadcast({
          type: 'run:status',
          roomId,
          running: true,
          phaseLabel: `流水线步骤 ${i + 1}/${pipeline.steps.length} · ${step.title} (${AGENT_CATALOG[step.agentId].name})`,
        });

        const feedback = i === startIndex ? firstStepFeedback : undefined;
        const { roleCard, userPrompt } = buildPipelineStepPrompt(pipeline, i, feedback);

        const message = await this.roundtable.executeAgentTurn({
          room,
          agentId: step.agentId,
          prompt: userPrompt,
          roleCard,
          roleTag: `流水线 ${i + 1}/${pipeline.steps.length} · ${step.title}`,
          roundPhase: 'pipeline',
          pipelineStepId: step.stepId,
          messageId,
          accessModeOverride: step.accessMode,
          modelOverride: step.model,
          creative: wantsFileOutput(`${step.title} ${step.rolePrompt}`),
          signal,
        });

        const currentRoom = this.store.getRoom(roomId);
        if (currentRoom?.activePipeline !== pipeline || step.messageId !== messageId || step.status !== 'running') {
          return;
        }
        // Hand produced files to downstream steps by path
        step.output = message.attachments?.length
          ? `${message.content}\n\n【本步产出文件】\n${message.attachments.map((a) => `- ${a.name}：${a.path}`).join('\n')}`
          : message.content;
        step.completedAt = new Date().toISOString();

        if (message.status === 'aborted' || signal.aborted) {
          step.status = 'error';
          step.errorMessage = '已手动中止';
          pipeline.status = 'aborted';
          this.persistAndBroadcast(room, pipeline);
          return;
        }

        if (message.status === 'error') {
          step.status = 'error';
          step.errorMessage = message.errorMessage ?? '执行失败';
          pipeline.status = 'error';
          this.persistAndBroadcast(room, pipeline);
          return;
        }

        const isLast = i === pipeline.steps.length - 1;
        if (step.requireApproval) {
          step.status = 'waiting_approval';
          pipeline.status = 'waiting_approval';
          this.persistAndBroadcast(room, pipeline);
          return;
        }

        step.status = 'approved';
        if (isLast) {
          pipeline.status = 'completed';
        }
        this.persistAndBroadcast(room, pipeline);
      }
    } finally {
      this.runs.clear(roomId, controller);
      if (!this.runs.isRunning(roomId)) {
        this.broadcast({ type: 'run:status', roomId, running: false });
      }
    }
  }

  private persistAndBroadcast(room: Room, pipeline: PipelineRun): void {
    pipeline.updatedAt = new Date().toISOString();
    room.activePipeline = pipeline;
    this.store.saveRoom(room);
    this.broadcast({ type: 'pipeline:updated', roomId: room.id, pipeline });
  }
}
