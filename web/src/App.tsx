import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  GitBranch,
  Lock,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Unlock,
} from 'lucide-react';
import type {
  AgentHealth,
  CliSettings,
  OrchestrationMode,
  PipelineTemplate,
  Room,
  RoundtableSettings,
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
  const [prefilledDraft, setPrefilledDraft] = useState<{
    roomId: string;
    text: string;
    notice?: string;
  }>();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState<{ roomId: string; text: string }>();
  const [editingWorkspace, setEditingWorkspace] = useState(false);
  const [workspaceDirDraft, setWorkspaceDirDraft] = useState('');
  const [toastError, setToastError] = useState<string | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  /** Rooms whose full history has been fetched; the list endpoint only returns summaries. */
  const loadedRoomsRef = useRef(new Set<string>());
  /** Token deltas buffered until the next animation frame (one React update per frame for all streams). */
  const pendingDeltasRef = useRef(
    new Map<string, { roomId: string; text: string; reasoning: string; model?: string }>()
  );
  const deltaFrameRef = useRef<number | null>(null);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? rooms[0] ?? null;
  const roomId = activeRoom?.id;
  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;

  const showError = useCallback((msg: string) => {
    setToastError(msg);
    window.setTimeout(() => setToastError((cur) => (cur === msg ? null : cur)), 5000);
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 48rem)');
    const closeDrawerOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setSidebarOpen(false);
    };
    desktop.addEventListener('change', closeDrawerOnDesktop);
    return () => desktop.removeEventListener('change', closeDrawerOnDesktop);
  }, []);

  const closeSidebar = useCallback(() => {
    if (!sidebarOpen) return;
    setSidebarOpen(false);
    window.requestAnimationFrame(() => sidebarToggleRef.current?.focus());
  }, [sidebarOpen]);

  const flushDeltas = useCallback(() => {
    if (deltaFrameRef.current !== null) {
      window.cancelAnimationFrame(deltaFrameRef.current);
      deltaFrameRef.current = null;
    }
    const pending = pendingDeltasRef.current;
    if (pending.size === 0) return;
    const batch = new Map(pending);
    pending.clear();
    const roomIds = new Set(Array.from(batch.values(), (d) => d.roomId));
    setRooms((prev) =>
      prev.map((r) => {
        if (!roomIds.has(r.id)) return r;
        let changed = false;
        const messages = r.messages.map((m) => {
          const d = batch.get(m.id);
          if (!d) return m;
          changed = true;
          return {
            ...m,
            content: d.text ? m.content + d.text : m.content,
            reasoning: d.reasoning ? (m.reasoning ?? '') + d.reasoning : m.reasoning,
            model: d.model ?? m.model,
          };
        });
        return changed ? { ...r, messages } : r;
      })
    );
  }, []);

  const loadRoom = useCallback(async (id: string) => {
    try {
      const { room, running } = await api.getRoom(id);
      // Apply buffered deltas to the old copy first; the snapshot already contains them.
      flushDeltas();
      loadedRoomsRef.current.add(id);
      setRooms((prev) => prev.map((r) => (r.id === id ? { ...room, messageCount: room.messages.length } : r)));
      setRunningRooms((prev) => (prev[id]?.running === running ? prev : { ...prev, [id]: { running } }));
    } catch (err) {
      showError(err instanceof Error ? err.message : '加载协作室失败');
    }
  }, [flushDeltas, showError]);

  // Lazily fetch full history for the room being viewed
  useEffect(() => {
    if (roomId && !loadedRoomsRef.current.has(roomId)) void loadRoom(roomId);
  }, [roomId, loadRoom]);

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
          setActiveRoomId((cur) => cur ?? roomsRes.rooms[0].id);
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
    const stopWs = connectWs(
      (event: ServerWsEvent) => {
        if (event.type === 'message:delta') {
          const pending = pendingDeltasRef.current;
          const cur = pending.get(event.messageId) ?? { roomId: event.roomId, text: '', reasoning: '' };
          cur.text += event.deltaText ?? '';
          cur.reasoning += event.deltaReasoning ?? '';
          if (event.model) cur.model = event.model;
          pending.set(event.messageId, cur);
          if (deltaFrameRef.current === null) {
            deltaFrameRef.current = window.requestAnimationFrame(() => {
              deltaFrameRef.current = null;
              flushDeltas();
            });
          }
          return;
        }
        // Keep ordering: buffered tokens land before any tool / completion / structural event
        flushDeltas();

        switch (event.type) {
          case 'health:updated':
            setAgents(event.agents);
            break;

          case 'room:updated':
            // Payload is a summary (`messages: []`); keep our locally loaded history
            setRooms((prev) => {
              const idx = prev.findIndex((r) => r.id === event.room.id);
              if (idx === -1) return [event.room, ...prev];
              const copy = [...prev];
              copy[idx] = { ...event.room, messages: prev[idx].messages };
              return copy;
            });
            break;

          case 'message:created':
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== event.roomId) return r;
                if (r.messages.some((m) => m.id === event.message.id)) return r;
                return {
                  ...r,
                  messages: [...r.messages, event.message],
                  messageCount: (r.messageCount ?? r.messages.length) + 1,
                };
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
      (connected, isReconnect) => {
        setWsConnected(connected);
        if (connected && isReconnect) {
          // Events were missed while offline: drop cached histories and refetch summaries.
          pendingDeltasRef.current.clear();
          loadedRoomsRef.current.clear();
          void api
            .listRooms()
            .then(({ rooms: fresh }) => {
              setRooms(fresh);
              if (roomIdRef.current) void loadRoom(roomIdRef.current);
            })
            .catch(() => {});
        }
      }
    );
    return () => {
      stopWs();
      if (deltaFrameRef.current !== null) window.cancelAnimationFrame(deltaFrameRef.current);
      deltaFrameRef.current = null;
      pendingDeltasRef.current.clear();
    };
  }, [showError, flushDeltas, loadRoom]);

  const activeWorkspaceDir = activeRoom?.workspace.directory;
  const handleCreateRoom = useCallback(async () => {
    try {
      const { room } = await api.createRoom({ workspaceDir: activeWorkspaceDir });
      loadedRoomsRef.current.add(room.id);
      setRooms((prev) => [room, ...prev.filter((r) => r.id !== room.id)]);
      setActiveRoomId(room.id);
    } catch (err) {
      showError(err instanceof Error ? err.message : '创建失败');
    }
  }, [activeWorkspaceDir, showError]);

  const handleDeleteRoom = useCallback(async (id: string) => {
    try {
      await api.deleteRoom(id);
      loadedRoomsRef.current.delete(id);
      setRooms((prev) => {
        const next = prev.filter((r) => r.id !== id);
        setActiveRoomId((cur) => (cur === id ? next[0]?.id ?? null : cur));
        return next;
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : '删除失败');
    }
  }, [showError]);

  const handleSelectRoom = useCallback((id: string) => {
    setActiveRoomId(id);
    closeSidebar();
    setEditingWorkspace(false);
    setRenameDraft(undefined);
  }, [closeSidebar]);

  const handleSidebarCreate = useCallback(() => {
    closeSidebar();
    void handleCreateRoom();
  }, [closeSidebar, handleCreateRoom]);

  const handleSidebarDelete = useCallback((id: string) => void handleDeleteRoom(id), [handleDeleteRoom]);
  const openHealth = useCallback(() => setHealthModalOpen(true), []);

  const switchMode = useCallback(async (mode: OrchestrationMode, roundtableMode?: RoundtableSettings['mode']) => {
    if (!roomId) return;
    try {
      const { room } = await api.updateRoom(roomId, {
        activeMode: mode,
        roundtable: roundtableMode ? { mode: roundtableMode } : undefined,
      });
      setRooms((prev) => prev.map((r) => r.id === roomId ? {
        ...r,
        activeMode: room.activeMode,
        roundtable: roundtableMode ? { ...r.roundtable, mode: room.roundtable.mode } : r.roundtable,
      } : r));
    } catch (err) {
      showError(err instanceof Error ? err.message : '切换模式失败');
    }
  }, [roomId, showError]);

  const promoteToPipeline = useCallback((text: string) => {
    if (!roomId) return;
    setPromotedGoal({ roomId, text });
    void switchMode('pipeline');
  }, [roomId, switchMode]);

  const handleFollowUpRoundtable = useCallback(
    async ({ sourceTitle, conclusion }: { sourceTitle: string; conclusion: string }) => {
      if (!activeRoom) return;
      try {
        const cleanTitle = sourceTitle.replace(/^(复盘|迭代)\s*·\s*/, '').slice(0, 18);
        const { room: created } = await api.createRoom({
          title: `复盘 · ${cleanTitle}`,
          workspaceDir: activeRoom.workspace.directory,
        });
        const { room: updated } = await api.updateRoom(created.id, {
          activeMode: 'roundtable',
          workspace: {
            directory: activeRoom.workspace.directory,
            accessMode: 'read-only',
          },
          roundtable: {
            participants: activeRoom.roundtable.participants,
            mode: 'debate',
            rounds: activeRoom.roundtable.rounds,
            moderator: activeRoom.roundtable.moderator,
          },
        });
        loadedRoomsRef.current.add(updated.id);
        setRooms((prev) => [updated, ...prev.filter((r) => r.id !== updated.id)]);
        setActiveRoomId(updated.id);
        setPrefilledDraft({
          roomId: updated.id,
          notice: `已基于「${sourceTitle}」的最终审查结论创建新圆桌，可直接按 Enter 开议或补充要求`,
          text: `基于上一轮流水线「${sourceTitle}」的最终审查结论，请三家讨论接下来最值得优先修复与优化的事项，并给出新一轮落地建议：\n\n${conclusion}`,
        });
      } catch (err) {
        showError(err instanceof Error ? err.message : '发起新圆桌失败');
      }
    },
    [activeRoom, showError]
  );

  const handleFollowUpPipeline = useCallback(
    async ({ sourceTitle, conclusion }: { sourceTitle: string; conclusion: string }) => {
      if (!activeRoom) return;
      try {
        const cleanTitle = sourceTitle.replace(/^(复盘|迭代)\s*·\s*/, '').slice(0, 18);
        const { room: created } = await api.createRoom({
          title: `迭代 · ${cleanTitle}`,
          workspaceDir: activeRoom.workspace.directory,
        });
        const { room: updated } = await api.updateRoom(created.id, {
          activeMode: 'pipeline',
          workspace: {
            directory: activeRoom.workspace.directory,
            accessMode: activeRoom.workspace.accessMode,
          },
          roundtable: {
            participants: activeRoom.roundtable.participants,
            mode: activeRoom.roundtable.mode,
            rounds: activeRoom.roundtable.rounds,
            moderator: activeRoom.roundtable.moderator,
          },
        });
        loadedRoomsRef.current.add(updated.id);
        setRooms((prev) => [updated, ...prev.filter((r) => r.id !== updated.id)]);
        setActiveRoomId(updated.id);
        setPromotedGoal({
          roomId: updated.id,
          text: `基于上一轮流水线「${sourceTitle}」的最终审查结论，请逐项完成修复、改进与最终回归验收：\n\n${conclusion}`,
        });
      } catch (err) {
        showError(err instanceof Error ? err.message : '发起新流水线失败');
      }
    },
    [activeRoom, showError]
  );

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
    <div className="grid h-dvh w-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-bg text-fg md:grid-cols-[15rem_minmax(0,1fr)]">
      <header inert={sidebarOpen} className="col-span-full flex h-8 items-center gap-2 border-b border-line bg-surface px-2 text-xs sm:gap-3 sm:px-3">
        <button
          ref={sidebarToggleRef}
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="打开协作室列表"
          aria-expanded={sidebarOpen}
          aria-controls="room-sidebar"
          className="grid size-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-raised hover:text-fg md:hidden"
        >
          <PanelLeft className="size-4" />
        </button>
        <span className="shrink-0 font-semibold">AIOAgent</span>

        {activeRoom && (
          <>
            {editingWorkspace ? (
              <form
                className="flex min-w-0 flex-1 items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveWorkspaceDir();
                }}
              >
                <input
                  aria-label="工作目录"
                  value={workspaceDirDraft}
                  onChange={(e) => setWorkspaceDirDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') setEditingWorkspace(false); }}
                  className="h-6 w-full min-w-0 max-w-md rounded-md border border-fg-subtle bg-bg px-1.5 font-mono text-[11px]"
                  autoFocus
                />
                <button type="submit" className="shrink-0 rounded-md bg-fg px-1.5 py-0.5 text-[11px] text-bg hover:bg-fg/90">
                  确定
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setWorkspaceDirDraft(activeRoom.workspace.directory);
                  setEditingWorkspace(true);
                }}
                className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 font-mono text-[11px] text-fg-muted hover:bg-raised hover:text-fg"
                title={`工作目录：${activeRoom.workspace.directory}（点击修改）`}
              >
                <FolderOpen className="size-3.5 shrink-0" />
                <span className="truncate">{activeRoom.workspace.directory}</span>
                <Pencil className="hidden size-3 shrink-0 sm:block" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void toggleWorkspaceAccess()}
              className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium ${
                activeRoom.workspace.accessMode === 'workspace-write'
                  ? 'bg-warn/15 text-warn hover:bg-warn/25'
                  : 'text-fg-muted hover:bg-raised hover:text-fg'
              }`}
              title="切换官方 CLI 对工作区的默认写入权限"
            >
              {activeRoom.workspace.accessMode === 'workspace-write' ? (
                <>
                  <Unlock className="size-3" />
                  允许写入
                </>
              ) : (
                <>
                  <Lock className="size-3" />
                  只读
                </>
              )}
            </button>
          </>
        )}
        <span
          role="img"
          aria-label={wsConnected ? '实时流已连接' : '连接断开，正在重连'}
          title={wsConnected ? '实时流已连接' : '连接断开，正在重连'}
          className={`ml-auto mr-1 size-2 shrink-0 rounded-full ${wsConnected ? 'bg-ok' : 'bg-err'}`}
        />
      </header>

      <Sidebar
        rooms={rooms}
        activeRoomId={activeRoom?.id ?? null}
        agents={agents}
        runningRooms={runningRooms}
        open={sidebarOpen}
        onClose={closeSidebar}
        onSelectRoom={handleSelectRoom}
        onCreateRoom={handleSidebarCreate}
        onDeleteRoom={handleSidebarDelete}
        onOpenHealth={openHealth}
      />

      <main inert={sidebarOpen} className="flex min-w-0 flex-col overflow-hidden">
        {activeRoom && (
          <nav aria-label="协作室工作台" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line bg-surface px-3 py-1.5 sm:px-5">
            {renameDraft?.roomId === activeRoom.id ? (
              <form
                className="flex min-w-0 basis-full items-center gap-1.5 sm:basis-auto"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveRoomName();
                }}
              >
                <input
                  aria-label="协作室名称"
                  className="w-36 min-w-0 rounded-md border border-fg-subtle bg-bg px-2 py-0.5 text-sm"
                  value={renameDraft.text}
                  onChange={(e) => setRenameDraft({ roomId: activeRoom.id, text: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Escape') setRenameDraft(undefined); }}
                  autoFocus
                />
                <button type="submit" disabled={!renameDraft.text.trim()} className="px-1 text-xs text-fg-muted disabled:opacity-50">保存</button>
                <button type="button" onClick={() => setRenameDraft(undefined)} className="px-1 text-xs text-fg-muted">取消</button>
              </form>
            ) : (
              <div className="flex min-w-0 basis-full items-center gap-1.5 sm:basis-auto">
                <h1 className="max-w-44 truncate text-sm font-semibold" title={activeRoom.title}>{activeRoom.title}</h1>
                <button
                  type="button"
                  title="重命名协作室"
                  aria-label="重命名协作室"
                  onClick={() => setRenameDraft({ roomId: activeRoom.id, text: activeRoom.title })}
                  className="shrink-0 rounded-md p-1.5 text-fg-muted hover:bg-raised hover:text-fg"
                >
                  <Pencil className="size-3.5" />
                </button>
              </div>
            )}

            <div className="flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => void switchMode('roundtable')}
                aria-pressed={activeRoom.activeMode === 'roundtable'}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium text-fg-muted hover:bg-raised hover:text-fg aria-pressed:bg-raised aria-pressed:text-fg"
              >
                <MessageSquare className="size-3.5" />
                圆桌讨论
              </button>
              <button
                type="button"
                onClick={() => void switchMode('pipeline')}
                aria-pressed={activeRoom.activeMode === 'pipeline'}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium text-fg-muted hover:bg-raised hover:text-fg aria-pressed:bg-raised aria-pressed:text-fg"
              >
                <GitBranch className="size-3.5" />
                分工流水线
              </button>

              <details
                className="relative"
                onBlur={(event) => {
                  if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                    event.currentTarget.open = false;
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && event.currentTarget.open) {
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary')?.focus();
                  }
                }}
              >
                <summary
                  aria-label="对比与扩展"
                  title="对比与扩展"
                  className="grid size-7 cursor-pointer list-none place-items-center rounded-md text-fg-muted hover:bg-raised hover:text-fg [&::-webkit-details-marker]:hidden"
                >
                  <MoreHorizontal className="size-4" />
                </summary>
                <div className="absolute right-0 z-10 mt-1 w-48 space-y-1 rounded-md border border-line bg-raised p-1.5">
                  <div className="px-2 py-1 text-fg-muted">三栏并行对比 · 待接入</div>
                  <button
                    type="button"
                    onClick={(event) => {
                      const menu = event.currentTarget.closest('details');
                      if (menu) {
                        menu.open = false;
                        menu.querySelector('summary')?.focus();
                      }
                      void switchMode('roundtable', 'parallel');
                    }}
                    className="w-full rounded-md px-2 py-1.5 text-left hover:bg-line"
                  >
                    在圆桌中使用并行直答
                  </button>
                  <div className="border-t border-line px-2 py-1.5 text-fg-muted">Git Worktree 隔离 · 待接入</div>
                </div>
              </details>
            </div>
          </nav>
        )}

        {/* Toast Error */}
        {toastError && (
          <div role="alert" className="border-b border-err/30 bg-err/10 px-5 py-2 text-xs text-fg">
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
                onSend={async (text, attachments) => {
                  await api.sendRoundtable(activeRoom.id, text, attachments);
                }}
                onSynthesize={async () => {
                  await api.synthesizeRoundtable(activeRoom.id);
                }}
                onAbort={async () => {
                  await api.abortRoom(activeRoom.id);
                }}
                onClear={async () => {
                  const { room } = await api.clearRoom(activeRoom.id);
                  flushDeltas();
                  setRooms((prev) =>
                    prev.map((r) => (r.id === room.id ? { ...room, messageCount: room.messages.length } : r))
                  );
                }}
                onOpenHealth={() => setHealthModalOpen(true)}
                onPromoteToPipeline={promoteToPipeline}
                prefilledDraft={prefilledDraft?.roomId === activeRoom.id ? prefilledDraft : undefined}
                onClearPrefilledDraft={() => setPrefilledDraft(undefined)}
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
                onFollowUpRoundtable={handleFollowUpRoundtable}
                onFollowUpPipeline={handleFollowUpPipeline}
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
