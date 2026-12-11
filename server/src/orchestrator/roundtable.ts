import { nanoid } from 'nanoid';
import {
  AGENT_CATALOG,
  isRoundtableReply,
  toRoomSummary,
  type AgentId,
  type Room,
  type RoomMessage,
  type ServerWsEvent,
  type ToolActivity,
  type FileRef,
  wantsFileOutput,
} from '@aioagent/shared';
import { existsSync } from 'node:fs';
import { CliRegistry, getAdapter } from '../adapters/registry.js';
import { dirname } from 'node:path';
import { collectOutputs, detectMediaTools, discoverSkills, type RoomFiles } from '../files.js';
import type { LocalStore } from '../store/db.js';
import {
  buildCreativeCard,
  buildCritiquePrompt,
  buildSkillsCard,
  buildDirectOrPositionPrompt,
  buildRoleCard,
  buildSynthesisPrompt,
  hasAllMention,
  parseMentions,
  resolveRunProfile,
  STABLE_SYSTEM_PROMPT,
  withAttachments,
  withRoleCard,
} from './context.js';

export type BroadcastFn = (event: ServerWsEvent) => void;

export const DELTA_FLUSH_MS = 80;
export const MAX_TOOLS_PER_MESSAGE = 80;
export const MAX_TOOL_TEXT = 2000;

function capText(text: string | undefined): string | undefined {
  if (!text || text.length <= MAX_TOOL_TEXT) return text;
  return `${text.slice(0, MAX_TOOL_TEXT)}…（已截断 ${text.length - MAX_TOOL_TEXT} 字）`;
}

/** Bound persisted tool logs: truncate text and keep only the most recent N entries. */
export function pushTool(tools: ToolActivity[], tool: ToolActivity): void {
  tool.input = capText(tool.input);
  tool.output = capText(tool.output);
  tools.push(tool);
  if (tools.length > MAX_TOOLS_PER_MESSAGE) tools.splice(0, tools.length - MAX_TOOLS_PER_MESSAGE);
}

type DeltaEvent = Extract<ServerWsEvent, { type: 'message:delta' }>;

/**
 * Coalesce high-frequency token deltas for one message into at most one WS frame per `intervalMs`.
 * Call `flush()` before any other event for the same message (tool / completed) to keep ordering.
 */
export function createDeltaBuffer(
  roomId: string,
  messageId: string,
  emit: (ev: DeltaEvent) => void,
  intervalMs = DELTA_FLUSH_MS
) {
  let text = '';
  let reasoning = '';
  let model: string | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!text && !reasoning && !model) return;
    emit({
      type: 'message:delta',
      roomId,
      messageId,
      ...(text && { deltaText: text }),
      ...(reasoning && { deltaReasoning: reasoning }),
      ...(model && { model }),
    });
    text = '';
    reasoning = '';
    model = undefined;
  };

  return {
    push(d: { text?: string; reasoning?: string; model?: string }) {
      text += d.text ?? '';
      reasoning += d.reasoning ?? '';
      if (d.model) model = d.model;
      if (!timer) timer = setTimeout(flush, intervalMs);
    },
    flush,
  };
}

export interface RunControllerManager {
  create(roomId: string): AbortController;
  abort(roomId: string): boolean;
  isRunning(roomId: string): boolean;
  clear(roomId: string, controller: AbortController): void;
}

export function createRunControllerManager(): RunControllerManager {
  const controllers = new Map<string, AbortController>();
  return {
    create(roomId: string) {
      const existing = controllers.get(roomId);
      if (existing) {
        existing.abort();
      }
      const next = new AbortController();
      controllers.set(roomId, next);
      return next;
    },
    abort(roomId: string) {
      const existing = controllers.get(roomId);
      if (!existing) return false;
      existing.abort();
      controllers.delete(roomId);
      return true;
    },
    isRunning(roomId: string) {
      return controllers.has(roomId);
    },
    clear(roomId: string, controller: AbortController) {
      if (controllers.get(roomId) === controller) {
        controllers.delete(roomId);
      }
    },
  };
}

export class RoundtableEngine {
  constructor(
    private readonly store: LocalStore,
    private readonly registry: CliRegistry,
    private readonly runs: RunControllerManager,
    private readonly broadcast: BroadcastFn,
    private readonly files: RoomFiles
  ) {}

  async executeAgentTurn(params: {
    room: Room;
    agentId: AgentId;
    prompt: string;
    /** Per-call identity/task, appended to the prompt tail (system prompt stays constant for caching) */
    roleCard: string;
    roleTag: string;
    roundNumber?: number;
    roundPhase: RoomMessage['roundPhase'];
    topicId?: string;
    pipelineStepId?: string;
    messageId?: string;
    accessModeOverride?: Room['workspace']['accessMode'];
    modelOverride?: string;
    /** Turn must produce files: gets its own output dir + media tool hints, results attached to the message */
    creative?: boolean;
    /** User attachments (images are also passed as vision input where supported) */
    attachments?: FileRef[];
    signal: AbortSignal;
  }): Promise<RoomMessage> {
    const { room, agentId } = params;
    const descriptor = AGENT_CATALOG[agentId];
    const now = new Date().toISOString();
    const accessMode = params.accessModeOverride ?? room.workspace.accessMode;

    const message: RoomMessage = {
      id: params.messageId ?? nanoid(12),
      roomId: room.id,
      sender: agentId,
      senderLabel: descriptor.name,
      roleTag: params.roleTag,
      roundNumber: params.roundNumber,
      roundPhase: params.roundPhase,
      topicId: params.topicId,
      pipelineStepId: params.pipelineStepId,
      accessMode,
      content: '',
      reasoning: '',
      tools: [],
      status: 'streaming',
      createdAt: now,
      updatedAt: now,
    };

    room.messages.push(message);
    this.store.saveRoom(room);
    this.broadcast({ type: 'message:created', roomId: room.id, message });

    const health =
      this.registry.getCached(agentId) ??
      (await this.registry.checkOne(agentId, this.store.getCliSettings()));

    if (!health.installed || !health.binaryPath) {
      message.status = 'error';
      message.errorMessage = `${descriptor.name} 尚未安装或不在 PATH 中。安装命令：${descriptor.installHint}`;
      message.updatedAt = new Date().toISOString();
      this.store.saveRoom(room);
      this.broadcast({ type: 'message:completed', roomId: room.id, message });
      return message;
    }

    const adapter = getAdapter(agentId);
    const model = params.modelOverride ?? room.roundtable.modelOverrides?.[agentId];
    const baseProfile = resolveRunProfile(params.roundPhase ?? 'direct', accessMode, room.roundtable.costProfile);

    // File-producing turn: own output dir, shell access to detected media tools.
    // In read-only rooms the CLI runs INSIDE the output dir so it can't write to the project.
    const projectWritable = accessMode === 'workspace-write';
    const outDir = params.creative ? this.files.outputDir(room.id, message.id) : undefined;
    const mediaTools = outDir ? detectMediaTools() : {};
    const uploads = this.files.uploadsDir(room.id);
    const toolProfile = outDir ? { ...baseProfile, textOnly: false, readOnlyTools: false } : baseProfile;

    // Workbench extensions (MCP / skills / plugins) only matter when the model can use tools
    const ext = toolProfile.textOnly ? undefined : this.store.getCliSettings().extensions;
    const skills = discoverSkills(ext?.skillDirs);
    const profile = { ...toolProfile, lean: toolProfile.lean && !ext?.keepUserExtensions };

    const roleCard = [
      params.roleCard,
      outDir ? buildCreativeCard(agentId, outDir, room.workspace.directory, projectWritable, mediaTools) : '',
      buildSkillsCard(skills),
    ]
      .filter(Boolean)
      .join('\n\n');
    const extraDirs = [
      existsSync(uploads) ? uploads : undefined,
      outDir && projectWritable ? outDir : undefined,
      ...new Set(skills.map((sk) => dirname(sk.path))),
    ].filter((d): d is string => Boolean(d));
    const allowCommands = outDir
      ? [
          ...new Set(
            ['ffmpeg', 'ffprobe', 'python3', 'sips', 'mkdir', 'cp', 'ls', ...Object.values(mediaTools)].filter(
              (c): c is string => Boolean(c)
            )
          ),
        ]
      : undefined;
    // Content is appended at flush time so the in-memory message (served by GET /api/rooms/:id)
    // always equals "everything already broadcast" — a client that loads mid-stream never double-applies.
    const deltas = createDeltaBuffer(room.id, message.id, (ev) => {
      if (ev.deltaText) message.content += ev.deltaText;
      if (ev.deltaReasoning) message.reasoning = (message.reasoning ?? '') + ev.deltaReasoning;
      this.broadcast(ev);
    });

    try {
      const result = await adapter.run({
        prompt: withRoleCard(params.prompt, roleCard),
        systemPrompt: STABLE_SYSTEM_PROMPT,
        cwd: outDir && !projectWritable ? outDir : room.workspace.directory,
        accessMode: outDir ? 'workspace-write' : accessMode,
        extraDirs,
        extensions: ext,
        images: params.attachments?.filter((a) => a.kind === 'image').map((a) => a.path),
        allowCommands,
        model,
        ...profile,
        binaryPath: health.binaryPath,
        signal: params.signal,
        onEvent: (ev) => {
          if (ev.type === 'init') {
            if (ev.model) message.model = ev.model;
            if (ev.sessionId) message.cliSessionId = ev.sessionId;
            if (ev.model) deltas.push({ model: ev.model });
          } else if (ev.type === 'text_delta') {
            deltas.push({ text: ev.text });
          } else if (ev.type === 'reasoning_delta') {
            deltas.push({ reasoning: ev.text });
          } else if (ev.type === 'tool_start') {
            const tool: ToolActivity = {
              id: ev.id,
              name: ev.name,
              input: ev.input,
              status: 'running',
            };
            pushTool(message.tools, tool);
            deltas.flush();
            this.broadcast({ type: 'message:tool', roomId: room.id, messageId: message.id, tool });
          } else if (ev.type === 'tool_end') {
            const existing = message.tools.find((t) => t.id === ev.id);
            const tool: ToolActivity = existing ?? {
              id: ev.id || nanoid(6),
              name: ev.name ?? 'tool',
              status: ev.isError ? 'error' : 'done',
            };
            tool.status = ev.isError ? 'error' : 'done';
            if (existing) {
              tool.output = capText(ev.output);
            } else {
              tool.output = ev.output;
              pushTool(message.tools, tool);
            }
            deltas.flush();
            this.broadcast({ type: 'message:tool', roomId: room.id, messageId: message.id, tool });
          } else if (ev.type === 'error') {
            message.errorMessage = ev.message;
          }
        },
      });
      deltas.flush();

      message.content = result.content || message.content;
      message.reasoning = result.reasoning || message.reasoning;
      message.model = result.model ?? message.model;
      message.cliSessionId = result.sessionId ?? message.cliSessionId;
      message.usage = result.usage;
      if (outDir) {
        const produced = collectOutputs(this.files, outDir);
        if (produced.length > 0) message.attachments = produced;
      }

      if (result.aborted) {
        message.status = 'aborted';
      } else if (!message.content.trim() && (result.exitCode !== 0 || message.errorMessage)) {
        message.status = 'error';
        message.errorMessage =
          message.errorMessage || result.stderr || `${descriptor.name} CLI 返回错误码 ${result.exitCode}`;
      } else {
        message.status = 'done';
      }
    } catch (err) {
      // Flush buffered tokens before completion so clients never see deltas after `message:completed`
      deltas.flush();
      message.status = 'error';
      message.errorMessage = err instanceof Error ? err.message : String(err);
    }
    message.updatedAt = new Date().toISOString();
    this.store.saveRoom(room);
    this.broadcast({ type: 'message:completed', roomId: room.id, message });
    return message;
  }

  async sendMessage(
    roomId: string,
    rawText: string,
    overrideMode?: 'parallel' | 'debate',
    rawAttachments: FileRef[] = []
  ): Promise<void> {
    const room = this.store.getRoom(roomId);
    if (!room) throw new Error(`找不到协作室 ${roomId}`);

    const text = rawText.trim();
    // Client-supplied paths are untrusted: keep only real files in this room's area, rebuilt server-side
    const attachments = rawAttachments
      .filter((a) => typeof a?.path === 'string' && this.files.owns(room.id, a.path))
      .map((a) => this.files.ref(a.path));
    if (!text && attachments.length === 0) throw new Error('消息内容不能为空');
    const topic = withAttachments(text || '请查看并处理这些附件', attachments);
    const creative = wantsFileOutput(text, attachments);

    // Auto-title brand new rooms from first message
    if (room.messages.length === 0 && room.title === '新建协作室') {
      room.title = text.replace(/@(claude|codex|gemini|all)\s*/gi, '').trim().slice(0, 24) || '新建协作室';
    }

    const priorHistory = [...room.messages];
    const now = new Date().toISOString();
    const userMessage: RoomMessage = {
      id: nanoid(12),
      roomId: room.id,
      sender: 'user',
      senderLabel: '你',
      content: text,
      attachments: attachments.length > 0 ? attachments : undefined,
      tools: [],
      status: 'done',
      createdAt: now,
      updatedAt: now,
    };

    room.messages.push(userMessage);
    this.store.saveRoom(room);
    this.broadcast({ type: 'room:updated', room: toRoomSummary(room) });
    this.broadcast({ type: 'message:created', roomId: room.id, message: userMessage });

    const controller = this.runs.create(room.id);
    const signal = controller.signal;

    const healthList = await this.registry.checkAll(this.store.getCliSettings());
    const readyIds = new Set(healthList.filter((h) => h.installed).map((h) => h.id));

    const mentions = parseMentions(text, room.roundtable.participants);
    const isAll = hasAllMention(text);
    const mode = overrideMode ?? room.roundtable.mode;

    try {
      if (signal.aborted) return;

      // Case 1: Explicit subset @mention (e.g. `@claude ...` or `@claude @codex ...`, NOT `@all`)
      const isSubsetMention =
        mentions.length > 0 &&
        !isAll &&
        mentions.length < room.roundtable.participants.length;

      if (isSubsetMention) {
        this.broadcast({
          type: 'run:status',
          roomId: room.id,
          running: true,
          phaseLabel: `定向呼叫 ${mentions.map((m) => AGENT_CATALOG[m].name).join('、')}`,
        });

        const prompt = buildDirectOrPositionPrompt(topic, priorHistory);
        await Promise.all(
          mentions.map((agentId) =>
            this.executeAgentTurn({
              room,
              agentId,
              prompt,
              roleCard: buildRoleCard(agentId, room, 'direct'),
              roleTag: '定向回应',
              roundPhase: 'direct',
              topicId: userMessage.id,
              creative,
              attachments,
              signal,
            })
          )
        );
        return;
      }

      // Case 2: Full Roundtable (no mention, `@all`, or all participants mentioned)
      const targetPool = mentions.length > 0 ? mentions : room.roundtable.participants;
      const activeParticipants = targetPool.filter((id) => readyIds.has(id));
      const missingParticipants = targetPool.filter((id) => !readyIds.has(id));

      if (activeParticipants.length === 0) {
        this.postSystemNote(
          room,
          userMessage.id,
          `当前选中的参与模型（${targetPool.join(', ')}）均未在本机检测到官方 CLI，请先在左下角「本地官方 CLI 状态」中检查安装与登录状态。`
        );
        return;
      }

      if (missingParticipants.length > 0) {
        this.postSystemNote(
          room,
          userMessage.id,
          `已自动跳过未安装的 CLI：${missingParticipants.map((id) => AGENT_CATALOG[id].name).join('、')}。本次由 ${activeParticipants.map((id) => AGENT_CATALOG[id].name).join('、')} 参与讨论。`
        );
      }

      if (mode === 'parallel' || room.roundtable.rounds <= 1 || activeParticipants.length === 1) {
        this.broadcast({
          type: 'run:status',
          roomId: room.id,
          running: true,
          phaseLabel: `并行回应中（${activeParticipants.map((id) => AGENT_CATALOG[id].name).join(' · ')}）`,
        });
        const prompt = buildDirectOrPositionPrompt(topic, priorHistory);
        await Promise.all(
          activeParticipants.map((agentId) =>
            this.executeAgentTurn({
              room,
              agentId,
              prompt,
              roleCard: buildRoleCard(agentId, room, 'direct'),
              roleTag: '并行视角',
              roundNumber: 1,
              roundPhase: 'direct',
              topicId: userMessage.id,
              creative,
              attachments,
              signal,
            })
          )
        );
        return;
      }

      // Multi-round Roundtable:
      // - rounds === 2: Round 1 (Independent Proposals) -> Moderator Unified Synthesis
      // - rounds >= 3: Round 1 (Independent Proposals) -> Round 2 (Cross-critique) -> Round 3 (Moderator Unified Synthesis)
      this.broadcast({
        type: 'run:status',
        roomId: room.id,
        running: true,
        phaseLabel: '第 1 轮 / 各模型独立方案',
      });
      const r1Prompt = buildDirectOrPositionPrompt(topic, priorHistory);
      const r1Messages = await Promise.all(
        activeParticipants.map((agentId) =>
          this.executeAgentTurn({
            room,
            agentId,
            prompt: r1Prompt,
            roleCard: buildRoleCard(agentId, room, 'position'),
            roleTag: '第 1 轮 · 独立立场',
            roundNumber: 1,
            roundPhase: 'position',
            topicId: userMessage.id,
            creative,
            attachments,
            signal,
          })
        )
      );

      if (signal.aborted) return;

      const r1Success = r1Messages
        .filter((m) => m.status === 'done' && m.content.trim().length > 0)
        .map((m) => ({ agentId: m.sender as AgentId, content: m.content }));

      if (r1Success.length === 0) return;

      let r2Success: Array<{ agentId: AgentId; content: string }> = [];

      if (room.roundtable.rounds >= 3) {
        this.broadcast({
          type: 'run:status',
          roomId: room.id,
          running: true,
          phaseLabel: '第 2 轮 / 交叉互评与挑战',
        });

        const r2Messages = await Promise.all(
          activeParticipants.map((agentId) =>
            this.executeAgentTurn({
              room,
              agentId,
              prompt: buildCritiquePrompt(topic, agentId, r1Success),
              roleCard: buildRoleCard(agentId, room, 'critique'),
              roleTag: '第 2 轮 · 交叉互评',
              roundNumber: 2,
              roundPhase: 'critique',
              topicId: userMessage.id,
              signal,
            })
          )
        );

        if (signal.aborted) return;

        r2Success = r2Messages
          .filter((m) => m.status === 'done' && m.content.trim().length > 0)
          .map((m) => ({ agentId: m.sender as AgentId, content: m.content }));
      }

      // Final step: Moderator synthesizes all models' perspectives into one unified plan
      const moderator = readyIds.has(room.roundtable.moderator)
        ? room.roundtable.moderator
        : activeParticipants[0];
      const finalRoundNum = room.roundtable.rounds >= 3 ? 3 : 2;

      this.broadcast({
        type: 'run:status',
        roomId: room.id,
        running: true,
        phaseLabel: `第 ${finalRoundNum} 轮 / 主持人 ${AGENT_CATALOG[moderator].name} 综合三家方案`,
      });

      await this.executeAgentTurn({
        room,
        agentId: moderator,
        prompt: buildSynthesisPrompt(topic, r1Success, r2Success),
        roleCard: buildRoleCard(moderator, room, 'synthesis'),
        roleTag: `第 ${finalRoundNum} 轮 · 主持人综合方案`,
        roundNumber: finalRoundNum,
        roundPhase: 'synthesis',
        topicId: userMessage.id,
        signal,
      });
    } finally {
      this.runs.clear(room.id, controller);
      if (!this.runs.isRunning(room.id)) {
        this.broadcast({ type: 'run:status', roomId: room.id, running: false });
      }
    }
  }

  /**
   * Manually trigger the Moderator to synthesize all agent replies since the latest user prompt.
   */
  async synthesizeLatest(roomId: string): Promise<void> {
    const room = this.store.getRoom(roomId);
    if (!room) throw new Error(`找不到协作室 ${roomId}`);

    let lastUserIdx = -1;
    for (let i = room.messages.length - 1; i >= 0; i--) {
      if (room.messages[i].sender === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) {
      throw new Error('当前还没有可汇总的讨论记录');
    }

    const topic = room.messages[lastUserIdx];
    const repliesAfterUser = room.messages
      .slice(lastUserIdx + 1)
      .filter(
        (m) => (!m.topicId || m.topicId === topic.id) && isRoundtableReply(m)
      );

    if (repliesAfterUser.length === 0) {
      throw new Error('最新议题下暂无有效的模型回复可供汇总');
    }

    const r1 = repliesAfterUser
      .filter((m) => m.roundPhase !== 'critique')
      .map((m) => ({ agentId: m.sender as AgentId, content: m.content }));
    const r2 = repliesAfterUser
      .filter((m) => m.roundPhase === 'critique')
      .map((m) => ({ agentId: m.sender as AgentId, content: m.content }));

    const controller = this.runs.create(room.id);
    const signal = controller.signal;

    try {
      const healthList = await this.registry.checkAll(this.store.getCliSettings());
      if (signal.aborted) return;
      const readyIds = new Set(healthList.filter((h) => h.installed).map((h) => h.id));
      const moderator = readyIds.has(room.roundtable.moderator)
        ? room.roundtable.moderator
        : Array.from(readyIds)[0];
      if (!moderator) throw new Error('没有可用的主持人 CLI');

      this.broadcast({
        type: 'run:status',
        roomId: room.id,
        running: true,
        phaseLabel: `主持人 ${AGENT_CATALOG[moderator].name} 正在综合各方方案…`,
      });

      await this.executeAgentTurn({
        room,
        agentId: moderator,
        prompt: buildSynthesisPrompt(topic.content, r1.length > 0 ? r1 : r2, r1.length > 0 ? r2 : []),
        roleCard: buildRoleCard(moderator, room, 'synthesis'),
        roleTag: '主持人综合方案',
        roundPhase: 'synthesis',
        topicId: topic.id,
        signal,
      });
    } finally {
      this.runs.clear(room.id, controller);
      if (!this.runs.isRunning(room.id)) {
        this.broadcast({ type: 'run:status', roomId: room.id, running: false });
      }
    }
  }

  private postSystemNote(room: Room, topicId: string, content: string): void {
    const now = new Date().toISOString();
    const msg: RoomMessage = {
      id: nanoid(12),
      roomId: room.id,
      sender: 'system',
      senderLabel: '工作台调度器',
      topicId,
      content,
      tools: [],
      status: 'done',
      createdAt: now,
      updatedAt: now,
    };
    room.messages.push(msg);
    this.store.saveRoom(room);
    this.broadcast({ type: 'message:created', roomId: room.id, message: msg });
  }
}
