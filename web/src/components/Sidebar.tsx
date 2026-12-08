import {
  Activity,
  GitBranch,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AgentHealth, Room } from '@aioagent/shared';

interface SidebarProps {
  rooms: Room[];
  activeRoomId: string | null;
  agents: AgentHealth[];
  wsConnected: boolean;
  runningRooms?: Record<string, { running: boolean; phaseLabel?: string }>;
  open?: boolean;
  onClose?: () => void;
  onSelectRoom: (id: string) => void;
  onCreateRoom: () => void;
  onDeleteRoom: (id: string) => void;
  onOpenHealth: () => void;
}

export function Sidebar({
  rooms,
  activeRoomId,
  agents,
  wsConnected,
  runningRooms,
  open = false,
  onClose,
  onSelectRoom,
  onCreateRoom,
  onDeleteRoom,
  onOpenHealth,
}: SidebarProps) {
  return (
    <>
      {open && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[1px] lg:hidden"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex h-full w-64 shrink-0 flex-col border-r border-slate-800/90 bg-[#0e1118] transition-transform lg:static lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
      {/* Logo */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 via-purple-500 to-emerald-500 shadow-lg shadow-indigo-500/20">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">AIOAgent</div>
            <div className="text-[10px] text-slate-400">Codex · Claude · Gemini</div>
          </div>
        </div>
        <span
          className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-400' : 'bg-rose-500'}`}
          title={wsConnected ? '实时流已连接' : '连接断开，正在重连'}
        />
      </div>

      {/* New Room Button */}
      <div className="p-3">
        <button
          type="button"
          onClick={onCreateRoom}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-600/20 px-3 py-2 text-xs font-medium text-indigo-200 transition hover:bg-indigo-600/30 hover:text-white"
        >
          <Plus className="h-4 w-4" />
          新建协作室
        </button>
      </div>

      {/* Rooms List */}
      <div className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
        <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
          协作室 ({rooms.length})
        </div>
        {rooms.map((room) => {
          const active = room.id === activeRoomId;
          const isRunning = Boolean(runningRooms?.[room.id]?.running);
          return (
            <div
              key={room.id}
              onClick={() => onSelectRoom(room.id)}
              className={`group flex cursor-pointer items-center justify-between rounded-xl px-3 py-2.5 transition ${
                active
                  ? 'border border-slate-700/80 bg-[#171c29] text-white'
                  : 'border border-transparent text-slate-400 hover:bg-[#131722] hover:text-slate-200'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {isRunning && (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-indigo-400" />
                  )}
                  <div className="truncate text-xs font-medium">{room.title}</div>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                  <span className="inline-flex items-center gap-0.5">
                    {room.activeMode === 'pipeline' ? (
                      <GitBranch className="h-2.5 w-2.5 text-emerald-400" />
                    ) : (
                      <MessageSquare className="h-2.5 w-2.5 text-indigo-400" />
                    )}
                    {room.activeMode === 'pipeline' ? '流水线' : '圆桌'}
                  </span>
                  <span>·</span>
                  <span>{room.messages.length} 条消息</span>
                </div>
              </div>
              {rooms.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteRoom(room.id);
                  }}
                  className="ml-1 rounded p-1 text-slate-500 opacity-0 transition hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
                  title="删除协作室"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom CLI Health Panel */}
      <div className="border-t border-slate-800/90 p-3">
        <button
          type="button"
          onClick={onOpenHealth}
          className="w-full rounded-xl border border-slate-800 bg-[#121622] p-3 text-left transition hover:border-slate-700 hover:bg-[#161b29]"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
              <Activity className="h-3.5 w-3.5 text-indigo-400" />
              本地官方 CLI 状态
            </span>
            <span className="text-[10px] text-indigo-400">诊断</span>
          </div>
          <div className="space-y-1.5">
            {agents.map((a) => (
              <div key={a.id} className="flex items-center justify-between text-[11px]">
                <span className="text-slate-300">{a.name}</span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      a.installed ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <span className={a.installed ? 'text-emerald-400' : 'text-amber-400'}>
                    {a.installed ? '就绪' : '未安装'}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </button>
      </div>
    </aside>
    </>
  );
}
