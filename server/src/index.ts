import { createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { pipeline as streamPipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import {
  AGENT_CATALOG,
  isPipelineMessage,
  toRoomSummary,
  type AgentId,
  type CliSettings,
  type ExtensionsConfig,
  type FileRef,
  type OrchestrationMode,
  type PipelineApproval,
  type PipelineStepConfig,
  type RoundtableSettings,
  type ServerWsEvent,
  type WorkspaceConfig,
} from '@aioagent/shared';
import { CliRegistry } from './adapters/registry.js';
import { PipelineApprovalConflict, PipelineEngine } from './orchestrator/pipeline.js';
import { autoPlanPipeline } from './orchestrator/planner.js';
import { createRunControllerManager, RoundtableEngine } from './orchestrator/roundtable.js';
import { PIPELINE_TEMPLATES } from './orchestrator/templates.js';
import { LocalStore } from './store/db.js';
import { discoverSkills, RoomFiles, safeFileName } from './files.js';
import { validMcpServers } from './adapters/base.js';
import { nanoid } from 'nanoid';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = resolve(__dirname, '../..');
const PORT = Number(process.env.PORT || 3847);
const HOST = process.env.HOST || '127.0.0.1';

async function main() {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  const store = new LocalStore(WORKSPACE_ROOT);
  const registry = new CliRegistry();
  const runManager = createRunControllerManager();
  const sockets = new Set<WebSocket>();

  const broadcast = (event: ServerWsEvent) => {
    const payload = JSON.stringify(event);
    for (const ws of sockets) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  };

  const files = new RoomFiles(join(WORKSPACE_ROOT, '.aioagent', 'files'));
  const roundtableEngine = new RoundtableEngine(store, registry, runManager, broadcast, files);

  // Uploads arrive as a raw stream (no multipart dependency); the handler pipes it straight to disk.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  // Uploaded + generated files, read-only, with Range support so <video> can seek.
  await app.register(fastifyStatic, { root: files.root, prefix: '/files/', decorateReply: false });
  const pipelineEngine = new PipelineEngine(store, roundtableEngine, runManager, broadcast);

  // Initial CLI health detection
  const initialHealth = await registry.checkAll(store.getCliSettings());
  const readyAgents = initialHealth.filter((a) => a.installed).map((a) => a.id);

  // Ensure at least one starter room exists; auto-add newly ready agents to empty starter room
  const existingRooms = store.listRooms();
  if (existingRooms.length === 0) {
    store.createRoom({
      title: 'AIOAgent 协作室 #1',
      workspaceDir: WORKSPACE_ROOT,
      defaultParticipants: readyAgents.length > 0 ? readyAgents : ['claude', 'codex', 'gemini'],
    });
  } else if (
    existingRooms.length === 1 &&
    existingRooms[0].messages.length === 0 &&
    readyAgents.length > existingRooms[0].roundtable.participants.length
  ) {
    existingRooms[0].roundtable.participants = readyAgents;
    store.saveRoom(existingRooms[0]);
  }

  // WebSocket stream endpoint
  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.send(
      JSON.stringify({
        type: 'health:updated',
        agents: registry.getAllCached(),
      } satisfies ServerWsEvent)
    );
    socket.on('close', () => {
      sockets.delete(socket);
    });
  });

  // Agent & CLI health endpoints
  app.get('/api/agents/health', async () => {
    const agents = await registry.checkAll(store.getCliSettings());
    broadcast({ type: 'health:updated', agents });
    return {
      agents,
      catalog: AGENT_CATALOG,
      cliSettings: store.getCliSettings(),
    };
  });

  app.put<{ Body: CliSettings }>('/api/settings/cli', async (req) => {
    const updated = store.updateCliSettings(req.body ?? { customPaths: {} });
    const agents = await registry.checkAll(updated);
    broadcast({ type: 'health:updated', agents });
    return { cliSettings: updated, agents };
  });

  // Standard extension config (MCP servers / skills / Claude plugins), shared by all CLIs
  app.get('/api/settings/extensions', async () => ({
    extensions: store.getCliSettings().extensions ?? {},
    skills: discoverSkills(store.getCliSettings().extensions?.skillDirs),
  }));

  app.put<{ Body: ExtensionsConfig }>('/api/settings/extensions', async (req, reply) => {
    const body = req.body ?? {};
    const badMcp = Object.keys(body.mcpServers ?? {}).filter(
      (n) => !validMcpServers({ mcpServers: { [n]: body.mcpServers![n] } }).length
    );
    if (badMcp.length > 0) {
      return reply.code(400).send({ error: `MCP 配置无效（名称只能含字母数字_-，且需 command 或 http(s) url）：${badMcp.join(', ')}` });
    }
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);
    const extensions: ExtensionsConfig = {
      mcpServers: body.mcpServers ?? {},
      skillDirs: strings(body.skillDirs),
      claudePluginDirs: strings(body.claudePluginDirs),
      keepUserExtensions: Boolean(body.keepUserExtensions),
    };
    store.updateCliSettings({ customPaths: {}, extensions });
    return { extensions, skills: discoverSkills(extensions.skillDirs) };
  });

  // Pipeline templates
  app.get('/api/templates', async () => {
    return { templates: PIPELINE_TEMPLATES };
  });

  // Rooms CRUD
  app.get('/api/rooms', async () => {
    // Summaries only: full history is fetched per room via GET /api/rooms/:id
    return { rooms: store.listRooms().map(toRoomSummary) };
  });

  app.post<{ Body: { title?: string; workspaceDir?: string } }>('/api/rooms', async (req) => {
    const health = registry.getAllCached();
    const ready = health.filter((a) => a.installed).map((a) => a.id);
    const room = store.createRoom({
      title: req.body?.title,
      workspaceDir: req.body?.workspaceDir || WORKSPACE_ROOT,
      defaultParticipants: ready.length > 0 ? ready : ['claude', 'codex'],
    });
    broadcast({ type: 'room:updated', room: toRoomSummary(room) });
    return { room };
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id', async (req, reply) => {
    const room = store.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    return { room, running: runManager.isRunning(room.id) };
  });

  app.patch<{
    Params: { id: string };
    Body: {
      title?: string;
      activeMode?: OrchestrationMode;
      workspace?: Partial<WorkspaceConfig>;
      roundtable?: Partial<RoundtableSettings>;
    };
  }>('/api/rooms/:id', async (req, reply) => {
    const room = store.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: 'Room not found' });

    const { title, activeMode } = req.body;
    if (title !== undefined && typeof title !== 'string') {
      return reply.code(400).send({ error: '协作室名称必须是文本。' });
    }
    if (activeMode !== undefined && activeMode !== 'roundtable' && activeMode !== 'pipeline') {
      return reply.code(400).send({ error: '无效的协作模式。' });
    }
    if (title !== undefined) room.title = title.trim() || room.title;
    if (activeMode) room.activeMode = activeMode;
    if (req.body.workspace) {
      room.workspace = { ...room.workspace, ...req.body.workspace };
    }
    if (req.body.roundtable) {
      room.roundtable = {
        ...room.roundtable,
        ...req.body.roundtable,
        modelOverrides: {
          ...room.roundtable.modelOverrides,
          ...(req.body.roundtable.modelOverrides ?? {}),
        },
      };
    }

    store.saveRoom(room);
    const summary = toRoomSummary(room);
    broadcast({ type: 'room:updated', room: summary });
    return { room: summary };
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id', async (req) => {
    runManager.abort(req.params.id);
    const deleted = store.deleteRoom(req.params.id);
    if (deleted) rmSync(files.roomDir(req.params.id), { recursive: true, force: true });
    return { deleted };
  });

  // Clear messages in room
  app.post<{ Params: { id: string } }>('/api/rooms/:id/clear', async (req, reply) => {
    const room = store.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    if (runManager.isRunning(room.id)) {
      return reply.code(409).send({ error: '请等待当前运行结束后再清空圆桌记录。' });
    }
    room.messages = room.messages.filter(isPipelineMessage);
    store.saveRoom(room);
    broadcast({ type: 'room:updated', room: toRoomSummary(room) });
    // The caller gets the remaining (pipeline) messages to replace its local history
    return { room };
  });

  // Roundtable send message
  app.post<{
    Params: { id: string };
    Body: { text: string; modeOverride?: 'parallel' | 'debate'; attachments?: FileRef[] };
  }>('/api/rooms/:id/roundtable/send', async (req, reply) => {
    const room = store.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (!req.body?.text?.trim() && attachments.length === 0) {
      return reply.code(400).send({ error: 'Message text is required' });
    }

    // Run async while streaming over WebSocket
    void roundtableEngine
      .sendMessage(room.id, req.body.text ?? '', req.body.modeOverride, attachments)
      .catch((err) => {
        broadcast({
          type: 'error',
          roomId: room.id,
          message: err instanceof Error ? err.message : String(err),
        });
      });

    return { accepted: true };
  });

  // Upload one attachment: raw body, original name in ?name=
  app.post<{ Params: { id: string }; Querystring: { name?: string } }>(
    '/api/rooms/:id/files',
    async (req, reply) => {
      const room = store.getRoom(req.params.id);
      if (!room) return reply.code(404).send({ error: 'Room not found' });
      if (!req.body) return reply.code(400).send({ error: '请以 application/octet-stream 上传文件内容' });
      const dir = files.uploadsDir(room.id);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${nanoid(6)}-${safeFileName(req.query.name ?? 'file')}`);
      await streamPipeline(req.body as Readable, createWriteStream(path));
      return { file: files.ref(path) };
    }
  );

  // Trigger Moderator synthesis on latest roundtable replies
  app.post<{ Params: { id: string } }>('/api/rooms/:id/roundtable/synthesize', async (req, reply) => {
    const room = store.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: 'Room not found' });

    void roundtableEngine.synthesizeLatest(room.id).catch((err) => {
      broadcast({
        type: 'error',
        roomId: room.id,
        message: err instanceof Error ? err.message : String(err),
      });
    });

    return { accepted: true };
  });

  // Abort active roundtable or pipeline run
  app.post<{ Params: { id: string } }>('/api/rooms/:id/abort', async (req) => {
    const aborted = runManager.abort(req.params.id);
    broadcast({ type: 'run:status', roomId: req.params.id, running: false });
    return { aborted };
  });

  // AI Auto-Plan pipeline steps from a goal or roundtable summary
  app.post<{ Params: { id: string }; Body: { goal: string } }>(
    '/api/rooms/:id/pipeline/plan',
    async (req, reply) => {
      const room = store.getRoom(req.params.id);
      if (!room) return reply.code(404).send({ error: 'Room not found' });
      const goal = req.body?.goal?.trim();
      if (!goal) return reply.code(400).send({ error: '请先输入任务目标再自动分工' });

      const plan = await autoPlanPipeline({
        room,
        goal,
        registry,
        cliSettings: store.getCliSettings(),
      });
      return plan;
    }
  );

  // Pipeline start / approve / retry / skip
  app.post<{
    Params: { id: string };
    Body: {
      title: string;
      goal: string;
      templateId?: string;
      steps: Array<Omit<PipelineStepConfig, 'id'> & { id?: string }>;
    };
  }>('/api/rooms/:id/pipeline/start', async (req, reply) => {
    try {
      const pipeline = await pipelineEngine.startPipeline(req.params.id, req.body);
      return { pipeline };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string }; Body: Partial<PipelineApproval> }>(
    '/api/rooms/:id/pipeline/approve',
    async (req, reply) => {
      if (!store.getRoom(req.params.id)) return reply.code(404).send({ error: 'Room not found' });
      const { pipelineId, stepId, messageId, editedOutput } = req.body ?? {};
      if (!pipelineId || !stepId || !messageId) {
        return reply.code(409).send({ error: '缺少待审批交接稿的标识，请刷新页面后重试。' });
      }
      if (editedOutput !== undefined && typeof editedOutput !== 'string') {
        return reply.code(400).send({ error: '编辑后的交接稿必须是文本。' });
      }
      try {
        const pipeline = await pipelineEngine.approveCurrentStep(req.params.id, {
          pipelineId,
          stepId,
          messageId,
          editedOutput,
        });
        return { pipeline };
      } catch (err) {
        if (err instanceof PipelineApprovalConflict) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { stepIndex: number; feedback?: string } }>(
    '/api/rooms/:id/pipeline/retry',
    async (req, reply) => {
      try {
        const pipeline = await pipelineEngine.retryStep(
          req.params.id,
          req.body.stepIndex,
          req.body.feedback
        );
        return { pipeline };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { stepIndex: number } }>(
    '/api/rooms/:id/pipeline/skip',
    async (req, reply) => {
      try {
        const pipeline = await pipelineEngine.skipStep(req.params.id, req.body.stepIndex);
        return { pipeline };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  // Serve built frontend in production mode
  const webDist = join(WORKSPACE_ROOT, 'web', 'dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
    });
    app.setNotFoundHandler((_req, reply) => {
      return reply.sendFile('index.html');
    });
  }

  await app.listen({ port: PORT, host: HOST });

  console.log(`\n🚀 AIOAgent Workbench Server listening on http://${HOST}:${PORT}`);
  console.log(
    `   CLI Status: ${initialHealth
      .map((a) => `${a.name}=${a.installed ? `OK(${a.version ?? 'installed'})` : 'MISSING'}`)
      .join(' | ')}\n`
  );
}

main().catch((err) => {
  console.error('Failed to start AIOAgent server:', err);
  process.exit(1);
});
