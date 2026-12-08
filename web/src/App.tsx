import { useCallback, useEffect, useState } from 'react';
import {
  FolderOpen,
  GitBranch,
  PanelLeft,
  Lock,
  MessageSquare,
  Pencil,
  Unlock,
} from 'lucide-react';
import type {
  AgentHealth,
  CliSettings,
  OrchestrationMode,
  PipelineTemplate,
  Room,
  ServerWsEvent,
  WorkspaceAccessMode,
} from '@aioagent/shared';
import { api, connectWs } from './api';
import { AgentHealthModal } from './components/AgentHealthModal';
import { PipelineView } from './components/PipelineView';
import { RoundtableView } from './components/RoundtableView';
import { Sidebar } from './components/Sidebar';

export function App() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentHealth[]>([]);
  const [cliSettings, setCliSettings] = useState<CliSettings>({ customPaths: {} });
  const [templates, setTemplates] = useState<PipelineTemplate[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [healthModalOpen, setHealthModalOpen] = useState(false);

  const [runningRooms, setRunningRooms] = useState<Record<string, { running: boolean; phaseLabel?: string }>>({});
  const [promotedGoal, setPromotedGoal] = useState<{ roomId: string; text: string }>();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState<{ roomId: string; text: string }>();
  const [editingWorkspace, setEditingWorkspace] = useState(false);
  const [workspaceDirDraft, setWorkspaceDirDraft] = useState('');
  const [toastError, setToastError] = useState<string | null>(null);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? rooms[0] ?? null;
  const roomId = activeRoom?.id;

  const showError = useCallback((msg: string) => {
    setToastError(msg);
    window.setTimeout(() => setToastError((cur) => (cur === msg ? null : cur)), 5000);
  }, []);

  // Initial load
  useEffect(() => {
    void (async () => {
      try {
        const [roomsRes, healthRes, tplRes] = await Promise.all([
          api.listRooms(),
          api.getHealth(),
          api.getTemplates(),
        ]);
        setRooms(roomsRes.rooms);
        if (roomsRes.rooms[0]) {
          setActiveRoomId(roomsRes.rooms[0].id);
        }
        setAgents(healthRes.agents);
        setCliSettings(healthRes.cliSettings);
        setTemplates(tplRes.templates);
      } catch (err) {
        showError(err instanceof Error ? err.message : '初始化加载失败');
      }
    })();
  }, [showError]);

  // WebSocket live event reducer
  useEffect(() => {
    return connectWs(
      (event: ServerWsEvent) => {
        switch (event.type) {
          case 'health:updated':
            setAgents(event.agents);
            break;

          case 'room:updated':
            setRooms((prev) => {
              const idx = prev.findIndex((r) => r.id === event.room.id);
              if (idx === -1) return [event.room, ...prev];
              const copy = [...prev];
              copy[idx] = event.room;
              return copy;
            });
            break;

          case 'message:created':
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== event.roomId) return r;
                if (r.messages.some((m) => m.id === event.message.id)) return r;
                return { ...r, messages: [...r.messages, event.message] };
              })
            );
            break;

          case 'message:delta':
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== event.roomId) return r;
                const messages = r.messages.map((m) => {
                  if (m.id !== event.messageId) return m;
                  return {
                    ...m,
                    content: event.deltaText ? m.content + event.deltaText : m.content,
                    reasoning: event.deltaReasoning
                      ? (m.reasoning ?? '') + event.deltaReasoning
                      : m.reasoning,
                    model: event.model ?? m.model,
                  };
                });
                return { ...r, messages };
              })
            );
            break;

          case 'message:tool':
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== event.roomId) return r;
                return {
                  ...r,
                  messages: r.messages.map((m) => {
                    if (m.id !== event.messageId) return m;
                    const idx = m.tools.findIndex((t) => t.id === event.tool.id);
                    const tools =
                      idx === -1
                        ? [...m.tools, event.tool]
                        : m.tools.map((t, i) => (i === idx ? event.tool : t));
                    return { ...m, tools };
                  }),
                };
              })
            );
            break;

          case 'message:completed':
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== event.roomId) return r;
                return {
                  ...r,
                  messages: r.messages.map((m) =>
                    m.id === event.message.id ? event.message : m
                  ),
                };
              })
            );
            break;

          case 'pipeline:updated':
            setRooms((prev) =>
              prev.map((r) =>
                r.id === event.roomId ? { ...r, activePipeline: event.pipeline } : r
              )
            );
            break;

          case 'run:status':
            setRunningRooms((prev) => ({
              ...prev,
              [event.roomId]: { running: event.running, phaseLabel: event.phaseLabel },
            }));
            break;

          case 'error':
            showError(event.message);
            break;
        }
      },
      setWsConnected
    );
  }, [showError]);

  const handleCreateRoom = async () => {
    try {
      const { room } = await api.createRoom({
        workspaceDir: activeRoom?.workspace.directory,
      });
      setRooms((prev) => [room, ...prev.filter((r) => r.id !== room.id)]);
      setActiveRoomId(room.id);
    } catch (err) {
      showError(err instanceof Error ? err.message : '创建失败');
    }
  };

  const handleDeleteRoom = async (id: string) => {
    try {
      await api.deleteRoom(id);
      setRooms((prev) => {
        const next = prev.filter((r) => r.id !== id);
        if (activeRoomId === id) {
          setActiveRoomId(next[0]?.id ?? null);
        }
        return next;
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : '删除失败');
    }
  };

  const switchMode = useCallback(async (mode: OrchestrationMode) => {
    if (!roomId) return;
    try {
      const { room } = await api.updateRoom(roomId, { activeMode: mode });
      setRooms((prev) => prev.map((r) => r.id === roomId ? { ...r, activeMode: room.activeMode } : r));
    } catch (err) {
      showError(err instanceof Error ? err.message : '切换模式失败');
    }
  }, [roomId, showError]);

  const promoteToPipeline = useCallback((text: string) => {
    if (!roomId) return;
    setPromotedGoal({ roomId, text });
    void switchMode('pipeline');
  }, [roomId, switchMode]);

  const saveRoomName = async () => {
    if (!renameDraft?.text.trim()) return;
    const { roomId: id, text } = renameDraft;
    try {
      const { room } = await api.updateRoom(id, { title: text.trim() });
      setRooms((prev) => prev.map((r) => r.id === id ? { ...r, title: room.title } : r));
      setRenameDraft((current) => current === renameDraft ? undefined : current);
    } catch (err) {
      showError(err instanceof Error ? err.message : '重命名协作室失败');
    }
  };

  const toggleWorkspaceAccess = async () => {
    if (!activeRoom) return;
    const nextMode: WorkspaceAccessMode =
      activeRoom.workspace.accessMode === 'read-only' ? 'workspace-write' : 'read-only';
    await api.updateRoom(activeRoom.id, { workspace: { accessMode: nextMode } });
  };

  const saveWorkspaceDir = async () => {
    if (!activeRoom) return;
    if (workspaceDirDraft.trim()) {
      await api.updateRoom(activeRoom.id, {
        workspace: { directory: workspaceDirDraft.trim() },
      });
    }
    setEditingWorkspace(false);
  };

  const runState = activeRoom ? runningRooms[activeRoom.id] : undefined;

  return (
    <div className="relative flex h-dvh w-full overflow-hidden bg-workbench text-slate-100">
      <Sidebar
        rooms={rooms}
        activeRoomId={activeRoom?.id ?? null}
        agents={agents}
        wsConnected={wsConnected}
        runningRooms={runningRooms}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelectRoom={(id) => {
          setActiveRoomId(id);
          setSidebarOpen(false);
          setEditingWorkspace(false);
          setRenameDraft(undefined);
        }}
        onCreateRoom={() => {
          setSidebarOpen(false);
          void handleCreateRoom();
        }}
        onDeleteRoom={(id) => void handleDeleteRoom(id)}
        onOpenHealth={() => setHealthModalOpen(true)}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        {activeRoom && (
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-workbench-line bg-workbench-sidebar px-3 py-3 sm:px-5">
            {/* Mode Switcher */}
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={() => setSidebarOpen((open) => !open)}
                aria-label="打开协作室列表"
                aria-expanded={sidebarOpen}
                aria-controls="room-sidebar"
                className="rounded-lg border border-workbench-line p-2 md:hidden"
              >
                <PanelLeft className="size-4" />
              </button>
              {renameDraft && renameDraft.roomId === activeRoom.id ? (
                <form className="flex min-w-0 items-center gap-1.5" onSubmit={(event) => {
                  event.preventDefault();
                  void saveRoomName();
                }}>
                  <input
                    aria-label="协作室名称"
                    className="w-36 rounded-md border border-workbench-line bg-workbench px-2 py-1 text-sm"
                    value={renameDraft.text}
                    onChange={(e) => setRenameDraft({ roomId: activeRoom.id, text: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Escape') setRenameDraft(undefined); }}
                    autoFocus
                  />
                  <button type="submit" disabled={!renameDraft.text.trim()} className="px-1 text-xs text-indigo-300 disabled:opacity-50">保存</button>
                  <button type="button" onClick={() => setRenameDraft(undefined)} className="px-1 text-xs text-slate-400">取消</button>
                </form>
              ) : (
                <div className="flex min-w-0 items-center gap-1.5">
                  <h1 className="max-w-44 truncate text-sm font-semibold text-white" title={activeRoom.title}>
                    {activeRoom.title}
                  </h1>
                  <button
                    type="button"
                    title="重命名协作室"
                    aria-label="重命名协作室"
                    onClick={() => setRenameDraft({ roomId: activeRoom.id, text: activeRoom.title })}
                    className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-workbench-surface hover:text-white"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </div>
              )}
              <div className="inline-flex rounded-xl border border-slate-800 bg-[#0a0c12] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => void switchMode('roundtable')}
                  aria-pressed={activeRoom.activeMode === 'roundtable'}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                    activeRoom.activeMode === 'roundtable'
                      ? 'bg-[#1a2133] text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5 text-indigo-400" />
                  圆桌讨论
                </button>
                <button
                  type="button"
                  onClick={() => void switchMode('pipeline')}
                  aria-pressed={activeRoom.activeMode === 'pipeline'}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                    activeRoom.activeMode === 'pipeline'
                      ? 'bg-[#1a2133] text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                  分工流水线
                </button>
              </div>
            </div>

            {/* Workspace Bar */}
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              {editingWorkspace ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={workspaceDirDraft}
                    onChange={(e) => setWorkspaceDirDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveWorkspaceDir();
                      if (e.key === 'Escape') setEditingWorkspace(false);
                    }}
                    className="w-44 rounded-lg border border-indigo-500/60 bg-workbench px-2.5 py-1 font-mono text-[11px] text-slate-100 sm:w-64"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void saveWorkspaceDir()}
                    className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white"
                  >
                    确定
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceDirDraft(activeRoom.workspace.directory);
                    setEditingWorkspace(true);
                  }}
                  className="inline-flex max-w-44 items-center gap-1.5 rounded-lg border border-workbench-line bg-workbench-surface px-2.5 py-1.5 font-mono text-[11px] text-slate-300 transition hover:border-slate-700 hover:text-white sm:max-w-[260px]"
                  title={`工作目录：${activeRoom.workspace.directory}（点击修改）`}
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">{activeRoom.workspace.directory}</span>
                  <Pencil className="h-3 w-3 shrink-0 text-slate-500" />
                </button>
              )}

              <button
                type="button"
                onClick={() => void toggleWorkspaceAccess()}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                  activeRoom.workspace.accessMode === 'workspace-write'
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                }`}
                title="切换官方 CLI 对工作区的默认写入权限"
              >
                {activeRoom.workspace.accessMode === 'workspace-write' ? (
                  <>
                    <Unlock className="h-3 w-3" />
                    允许写入
                  </>
                ) : (
                  <>
                    <Lock className="h-3 w-3" />
                    只读安全
                  </>
                )}
              </button>
            </div>
          </header>
        )}

        {/* Toast Error */}
        {toastError && (
          <div role="alert" className="border-b border-rose-500/30 bg-rose-500/15 px-5 py-2 text-xs text-rose-200">
            {toastError}
          </div>
        )}

        {/* Active Stage */}
        {activeRoom && (
          <div className="flex-1 overflow-hidden">
            {activeRoom.activeMode === 'roundtable' ? (
              <RoundtableView
                key={activeRoom.id}
                room={activeRoom}
                agents={agents}
                running={Boolean(runState?.running)}
                phaseLabel={runState?.phaseLabel}
                onUpdateRoundtable={(patch) =>
                  void api.updateRoom(activeRoom.id, { roundtable: patch })
                }
                onSend={async (text) => {
                  await api.sendRoundtable(activeRoom.id, text);
                }}
                onSynthesize={async () => {
                  await api.synthesizeRoundtable(activeRoom.id);
                }}
                onAbort={async () => {
                  await api.abortRoom(activeRoom.id);
                }}
                onClear={async () => {
                  await api.clearRoom(activeRoom.id);
                }}
                onOpenHealth={() => setHealthModalOpen(true)}
                onPromoteToPipeline={promoteToPipeline}
              />
            ) : (
              <PipelineView
                key={activeRoom.id}
                room={activeRoom}
                agents={agents}
                templates={templates}
                running={Boolean(runState?.running)}
                promotedGoal={promotedGoal?.roomId === activeRoom.id ? promotedGoal.text : undefined}
                onClearPromotedGoal={() => setPromotedGoal(undefined)}
                onPlanPipeline={async (goal) => {
                  return api.planPipeline(activeRoom.id, goal);
                }}
                onStartPipeline={async (body) => {
                  await api.startPipeline(activeRoom.id, body);
                }}
                onApproveStep={async (approval) => {
                  await api.approvePipelineStep(activeRoom.id, approval);
                }}
                onRetryStep={async (stepIndex, feedback) => {
                  await api.retryPipelineStep(activeRoom.id, stepIndex, feedback);
                }}
                onSkipStep={async (stepIndex) => {
                  await api.skipPipelineStep(activeRoom.id, stepIndex);
                }}
                onAbort={async () => {
                  await api.abortRoom(activeRoom.id);
                }}
              />
            )}
          </div>
        )}
      </main>

      <AgentHealthModal
        open={healthModalOpen}
        onClose={() => setHealthModalOpen(false)}
        agents={agents}
        cliSettings={cliSettings}
        onRefresh={async () => {
          const res = await api.getHealth();
          setAgents(res.agents);
          setCliSettings(res.cliSettings);
        }}
        onSaveSettings={async (next) => {
          const res = await api.saveCliSettings(next);
          setCliSettings(res.cliSettings);
          setAgents(res.agents);
        }}
      />
    </div>
  );
}
