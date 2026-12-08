import { memo, useEffect, useRef, type CSSProperties } from 'react';
import { GitBranch, MessageSquare, Plus, Trash2, X } from 'lucide-react';
import { AGENT_CATALOG, type AgentHealth, type Room } from '@aioagent/shared';
import { AgentIcon } from './MessageCard';

interface SidebarProps {
  rooms: Room[];
  activeRoomId: string | null;
  agents: AgentHealth[];
  runningRooms: Record<string, { running: boolean; phaseLabel?: string }>;
  open: boolean;
  onClose: () => void;
  onSelectRoom: (id: string) => void;
  onCreateRoom: () => void;
  onDeleteRoom: (id: string) => void;
  onOpenHealth: () => void;
}

const CLI_STATUS_LABELS: Record<AgentHealth['status'], string> = {
  ready: '就绪',
  missing: '未安装',
  error: '检测失败',
};

interface RoomItemProps {
  id: string;
  title: string;
  activeMode: Room['activeMode'];
  messageCount: number;
  active: boolean;
  running: boolean;
  canDelete: boolean;
  onSelectRoom: (id: string) => void;
  onDeleteRoom: (id: string) => void;
}

/** Primitive props only, so token streaming in one room never re-renders the list. */
const RoomItem = memo(function RoomItem({
  id,
  title,
  activeMode,
  messageCount,
  active,
  running,
  canDelete,
  onSelectRoom,
  onDeleteRoom,
}: RoomItemProps) {
  return (
    <div
      className={`group flex items-center rounded-md border pr-2 ${
        active
          ? 'border-line bg-raised text-fg'
          : 'border-transparent text-fg-muted hover:bg-raised hover:text-fg'
      }`}
    >
      <button
        type="button"
        onClick={() => onSelectRoom(id)}
        aria-current={active ? 'true' : undefined}
        className="min-w-0 flex-1 rounded-md px-3 py-2.5 text-left"
      >
        <span className="flex items-center gap-1.5">
          {running && (
            <span title="运行中" className="size-1.5 shrink-0 animate-pulse rounded-full bg-fg-muted motion-reduce:animate-none" />
          )}
          <span className="truncate text-xs font-medium">{title}</span>
        </span>
        <span className="mt-1 flex items-center gap-2 text-[10px] text-fg-muted">
          <span className="inline-flex items-center gap-0.5">
            {activeMode === 'pipeline' ? (
              <GitBranch className="size-2.5" />
            ) : (
              <MessageSquare className="size-2.5" />
            )}
            {activeMode === 'pipeline' ? '流水线' : '圆桌'}
          </span>
          <span>·</span>
          <span>{messageCount} 条消息</span>
        </span>
      </button>
      {canDelete && (
        <button
          type="button"
          onClick={() => onDeleteRoom(id)}
          className="rounded-md p-1 text-fg-muted hover:bg-err/15 hover:text-fg md:pointer-fine:opacity-0 md:pointer-fine:group-hover:opacity-100 md:pointer-fine:focus-visible:opacity-100"
          title="删除协作室"
          aria-label={`删除协作室 ${title}`}
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );
});

export function Sidebar({
  rooms,
  activeRoomId,
  agents,
  runningRooms,
  open,
  onClose,
  onSelectRoom,
  onCreateRoom,
  onDeleteRoom,
  onOpenHealth,
}: SidebarProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) closeButtonRef.current?.focus();
  }, [open]);

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className="fixed inset-0 z-30 bg-bg/60 md:hidden"
        />
      )}
      <aside
        id="room-sidebar"
        aria-label="协作室列表"
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        onKeyDown={(event) => { if (open && event.key === 'Escape') onClose(); }}
        className={`fixed inset-y-0 left-0 z-40 w-60 max-w-full shrink-0 flex-col border-r border-line bg-surface md:static md:flex ${
          open ? 'flex' : 'hidden'
        }`}
      >
        <div className="flex items-center gap-1.5 p-3">
          <button
            type="button"
            onClick={onCreateRoom}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-fg px-3 py-2 text-xs font-medium text-bg hover:bg-fg/90"
          >
            <Plus className="size-4" />
            新建协作室
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="关闭协作室列表"
            className="grid size-8 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-raised hover:text-fg md:hidden"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
          <div className="px-2 py-1 text-[11px] font-medium text-fg-muted">
            协作室 ({rooms.length})
          </div>
          {rooms.map((room) => (
            <RoomItem
              key={room.id}
              id={room.id}
              title={room.title}
              activeMode={room.activeMode}
              messageCount={room.messageCount ?? room.messages.length}
              active={room.id === activeRoomId}
              running={Boolean(runningRooms[room.id]?.running)}
              canDelete={rooms.length > 1}
              onSelectRoom={onSelectRoom}
              onDeleteRoom={onDeleteRoom}
            />
          ))}
        </div>

        <div role="group" aria-label="本地官方 CLI 状态" className="flex items-center border-t border-line px-3 py-1.5">
          {Object.values(AGENT_CATALOG).map((agent) => {
            const status = agents.find((health) => health.id === agent.id)?.status;
            const label = `${agent.name} · ${status ? CLI_STATUS_LABELS[status] : '等待检测'}`;
            const iconClass = status === 'error' ? 'text-err'
              : status === 'ready' ? 'text-(--agent)'
                : 'text-(--agent) opacity-40';
            return (
              <button
                key={agent.id}
                type="button"
                onClick={onOpenHealth}
                aria-label={label}
                title={label}
                className="grid size-7 place-items-center rounded-md hover:bg-raised"
                style={{ '--agent': agent.accentColor } as CSSProperties}
              >
                <AgentIcon agentId={agent.id} className={iconClass} />
              </button>
            );
          })}
        </div>
      </aside>
    </>
  );
}
