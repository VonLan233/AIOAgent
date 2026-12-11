import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  ArrowDown,
  AtSign,
  Loader2,
  Paperclip,
  X,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import {
  AGENT_CATALOG,
  suggestNextStep,
  type AgentHealth,
  type AgentId,
  type FileRef,
  type Room,
  type RoomMessage,
  type RoundtableSettings,
} from '@aioagent/shared';
import { api } from '../api';
import { MessageCard } from './MessageCard';

interface RoundtableViewProps {
  room: Room;
  agents: AgentHealth[];
  running: boolean;
  phaseLabel?: string;
  onUpdateRoundtable: (patch: Partial<RoundtableSettings>) => void;
  onSend: (text: string, attachments: FileRef[]) => Promise<void>;
  onSynthesize: () => Promise<void>;
  onAbort: () => Promise<void>;
  onClear: () => Promise<void>;
  onOpenHealth: () => void;
  onPromoteToPipeline: (text: string) => void;
  prefilledDraft?: { text: string; notice?: string };
  onClearPrefilledDraft?: () => void;
}

const ALL_AGENTS: AgentId[] = ['claude', 'codex', 'gemini'];
const PHASE_LABELS = {
  position: '独立立场',
  critique: '交叉互评',
  synthesis: '主持人综合',
  direct: '定向回应',
  pipeline: '分工流水线',
} satisfies Record<NonNullable<RoomMessage['roundPhase']>, string>;

export function RoundtableView({
  room,
  agents,
  running,
  phaseLabel,
  onUpdateRoundtable,
  onSend,
  onSynthesize,
  onAbort,
  onClear,
  onOpenHealth,
  onPromoteToPipeline,
  prefilledDraft,
  onClearPrefilledDraft,
}: RoundtableViewProps) {
  const [draft, setDraft] = useState('');
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<FileRef[]>([]);
  const [uploading, setUploading] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: Iterable<File>) => {
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const ref = await api.uploadFile(room.id, file);
        setAttachments((list) => [...list, ref]);
      } catch (err) {
        setDraftNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const feedRef = useRef<HTMLDivElement>(null);
  /** Auto-follow only while the reader is at (or near) the bottom; scrolling up pauses it. */
  const stickToBottomRef = useRef(true);
  const scrollFrameRef = useRef<number | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (prefilledDraft?.text) {
      setDraft(prefilledDraft.text);
      setDraftNotice(prefilledDraft.notice ?? '已带入上一轮审查结论，确认后按 Enter 发起讨论');
      onClearPrefilledDraft?.();
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }, [prefilledDraft, onClearPrefilledDraft]);

  const healthMap = new Map(agents.map((a) => [a.id, a]));

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickToBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  };

  // Instant (not smooth) follow, at most once per frame, and only when the reader hasn't scrolled away
  useEffect(() => {
    if (!stickToBottomRef.current || scrollFrameRef.current !== null) return;
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const el = feedRef.current;
      if (el && stickToBottomRef.current) el.scrollTop = el.scrollHeight;
    });
  }, [room.messages]);

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
    },
    []
  );

  const jumpToBottom = () => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const toggleParticipant = (id: AgentId) => {
    const health = healthMap.get(id);
    if (health && !health.installed) {
      onOpenHealth();
      return;
    }
    const current = room.roundtable.participants;
    const exists = current.includes(id);
    if (exists && current.length <= 1) return;
    const next = exists ? current.filter((p) => p !== id) : [...current, id];
    onUpdateRoundtable({ participants: next });
  };

  const insertMention = (token: string) => {
    setDraft((prev) => {
      const prefix = prev.trim().length > 0 ? `${prev.trimEnd()} ` : '';
      return `${prefix}@${token} `;
    });
    textareaRef.current?.focus();
  };

  const suggestion = useMemo(() => suggestNextStep(room.messages, running || sending), [room.messages, running, sending]);
  const showSuggestion = Boolean(suggestion) && draft.length === 0 && attachments.length === 0;

  const acceptSuggestion = () => {
    if (!suggestion) return;
    if (suggestion.kind === 'synthesize') void onSynthesize();
    else if (suggestion.kind === 'promote') onPromoteToPipeline(suggestion.text);
    else {
      setDraft(suggestion.text);
      textareaRef.current?.focus();
    }
  };

  const handleSubmit = async () => {
    const text = draft.trim();
    if ((!text && attachments.length === 0) || uploading > 0 || running || sending) return;
    const files = attachments;
    setSending(true);
    stickToBottomRef.current = true;
    setDraft('');
    setAttachments([]);
    setDraftNotice(null);
    try {
      await onSend(text, files);
    } finally {
      setSending(false);
    }
  };

  let previousPhaseMessage: RoomMessage | undefined;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Control Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2 sm:px-5">
        <div role="group" aria-label="圆桌席位" className="flex flex-wrap items-center gap-1.5">
          {ALL_AGENTS.map((id) => {
            const health = healthMap.get(id);
            const installed = health?.installed ?? false;
            const active = room.roundtable.participants.includes(id) && installed;
            const desc = AGENT_CATALOG[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => toggleParticipant(id)}
                aria-pressed={installed ? active : undefined}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                  !installed
                    ? 'border-warn/30 bg-warn/10 text-warn hover:bg-warn/20'
                    : active
                      ? 'border-fg-subtle bg-raised text-fg'
                      : 'border-line bg-bg text-fg-muted hover:text-fg'
                }`}
                title={
                  installed
                    ? `${desc.name}（${desc.defaultRole}）- 点击切换是否参与`
                    : `未检测到 ${desc.cliCommand}，点击查看安装引导`
                }
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-(--agent)"
                  style={{ '--agent': desc.accentColor } as CSSProperties}
                />
                <span>{desc.name}</span>
                {!installed && <AlertCircle className="h-3 w-3 text-warn" />}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={room.roundtable.costProfile ?? 'eco'}
            onChange={(e) => onUpdateRoundtable({ costProfile: e.target.value as 'eco' | 'deep' })}
            className="rounded-md border border-line bg-bg px-2 py-1 text-[11px] text-fg-muted"
            aria-label="推理档位"
            title="省流：只读讨论/互评/综合压低推理强度并精简上下文（写代码步骤仍用 CLI 默认档位）。深度：沿用各 CLI 全局默认推理强度。"
          >
            <option value="eco">省流高效</option>
            <option value="deep">深度推理</option>
          </select>

          {room.roundtable.mode === 'debate' && (
            <>
              <select
                value={room.roundtable.rounds}
                onChange={(e) => onUpdateRoundtable({ rounds: Number(e.target.value) })}
                className="rounded-md border border-line bg-bg px-2 py-1 text-[11px] text-fg-muted"
                aria-label="圆桌轮次"
                title="2 轮：独立立场 → 主持人综合。3 轮：独立立场 → 互评 → 主持人综合。"
              >
                <option value={1} hidden>1 轮</option>
                <option value={2}>2 轮</option>
                <option value={3}>3 轮</option>
              </select>

              <select
                value={room.roundtable.moderator}
                onChange={(e) => onUpdateRoundtable({ moderator: e.target.value as AgentId })}
                className="rounded-md border border-line bg-bg px-2 py-1 text-[11px] text-fg-muted"
                aria-label="主持人"
                title="最终综合方案主持人"
              >
                <option value="claude">主持人：Claude</option>
                <option value="codex">主持人：Codex</option>
                <option value="gemini">主持人：Gemini</option>
              </select>
            </>
          )}

          {room.messages.some(
            (m) => m.sender !== 'user' && m.sender !== 'system' && m.status === 'done' && m.content.trim()
          ) && (
            <button
              type="button"
              onClick={() => void onSynthesize()}
              disabled={running}
              className="inline-flex items-center gap-1 rounded-md border border-fg-subtle bg-raised px-2.5 py-1 text-[11px] font-medium text-fg-muted transition hover:bg-line disabled:opacity-40"
              title="让当前主持人综合参考最新一轮所有模型的回复，输出一份统一方案"
            >
              <Sparkles className="h-3 w-3" />
              主持人综合方案
            </button>
          )}

          {room.messages.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              disabled={running}
              className="rounded-md border border-line p-1.5 text-fg-muted hover:border-err/40 hover:text-err disabled:opacity-40"
              title="清空对话记录"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Message Feed */}
      <div className="relative min-h-0 flex-1">
      <div ref={feedRef} onScroll={handleFeedScroll} className="h-full overflow-y-auto px-3 py-5 sm:px-5">
        {room.messages.length === 0 ? (
          <div className="mx-auto flex max-w-2xl flex-col items-center justify-center py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-md border border-line bg-raised">
              <Sparkles className="h-6 w-6 text-fg-muted" />
            </div>
            <h3 className="text-lg font-semibold text-fg">开始一场多模型圆桌讨论</h3>
            <p className="mt-2 max-w-lg text-xs leading-relaxed text-fg-muted">
              直接输入议题即可触发所有就绪模型进行
              <span className="text-fg">「独立表态 → 交叉互评 → 共识总结」</span>
              ；也可以用 <code className="rounded-md bg-raised px-1 text-fg">@claude</code>{' '}
              <code className="rounded-md bg-raised px-1 text-fg">@codex</code>{' '}
              <code className="rounded-md bg-raised px-1 text-fg">@gemini</code> 定向点名。
              讨论收敛后，可一键把结论转入「分工流水线」落地执行。
            </p>
            <div className="mt-6 grid w-full gap-2.5 sm:grid-cols-2">
              {[
                '帮我设计一个高并发本地任务队列架构，分析 SQLite WAL vs Redis 的取舍',
                '审查当前工作区的项目结构，提出最值得优先做的 3 项工程优化',
                '@claude @codex 对比一下 TypeScript 服务端选 Fastify 还是 Hono 的长期维护成本',
                '我要开发一个个人知识库同步工具，先做三轮架构方案辩论并产出实施计划',
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setDraft(sample)}
                  className="rounded-md border border-line bg-surface p-3 text-left text-xs leading-relaxed text-fg-muted transition hover:border-fg-subtle hover:bg-raised hover:text-fg"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-[800px] space-y-6">
            {room.messages.map((message) => {
              const { roundPhase, roundNumber, topicId } = message;
              const startsPhase = roundPhase && (
                previousPhaseMessage?.roundPhase !== roundPhase ||
                previousPhaseMessage.roundNumber !== roundNumber ||
                previousPhaseMessage.topicId !== topicId
              );
              if (message.sender !== 'system') previousPhaseMessage = message;
              const label = roundPhase === 'direct' && roundNumber !== undefined
                ? '并行直答'
                : roundPhase && PHASE_LABELS[roundPhase];

              return (
                <div key={message.id}>
                  {startsPhase && (
                    <h2 className="mb-4 flex items-center gap-3 text-xs font-medium text-fg-muted after:h-px after:flex-1 after:bg-line">
                      {roundNumber !== undefined && `第 ${roundNumber} 轮 · `}{label}
                    </h2>
                  )}
                  <MessageCard message={message} onPromoteToPipeline={onPromoteToPipeline} />
                </div>
              );
            })}
          </div>
        )}
      </div>
      {showJumpToBottom && (
        <button
          type="button"
          onClick={jumpToBottom}
          className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-md border border-line bg-raised px-2.5 py-1 text-[11px] text-fg-muted shadow-sm hover:text-fg"
        >
          <ArrowDown className="size-3.5" />
          回到底部
        </button>
      )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-line bg-surface px-3 py-2.5 sm:px-5">
        {draftNotice && (
          <div className="mx-auto mb-2 flex max-w-[800px] items-center justify-between gap-2 rounded-md border border-line bg-raised px-3 py-1.5 text-[11px] text-fg">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="size-3.5 shrink-0 text-fg-muted" />
              {draftNotice}
            </span>
            <button
              type="button"
              onClick={() => setDraftNotice(null)}
              className="shrink-0 text-fg-muted hover:text-fg"
            >
              收起
            </button>
          </div>
        )}
        <div
          className="relative mx-auto max-w-[800px] rounded-md border border-line bg-raised focus-within:border-fg-muted"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            if (e.dataTransfer.files.length === 0) return;
            e.preventDefault();
            void addFiles(e.dataTransfer.files);
          }}
        >
          {(attachments.length > 0 || uploading > 0) && (
            <div className="flex flex-wrap gap-1.5 px-2.5 pt-2">
              {attachments.map((a) => (
                <span key={a.path} className="inline-flex max-w-56 items-center gap-1 rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-fg-muted">
                  {a.kind === 'image' && <img src={a.url} alt="" className="size-4 rounded-sm object-cover" />}
                  <span className="truncate">{a.name}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${a.name}`}
                    onClick={() => setAttachments((list) => list.filter((x) => x.path !== a.path))}
                    className="hover:text-fg"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {uploading > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-fg-muted">
                  <Loader2 className="size-3 animate-spin" />上传中…
                </span>
              )}
            </div>
          )}
          <textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            aria-label="输入讨论议题"
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length === 0) return;
              e.preventDefault();
              void addFiles(e.clipboardData.files);
            }}
            onKeyDown={(e) => {
              if (showSuggestion && !e.shiftKey && (e.key === 'Tab' || e.key === 'ArrowRight')) {
                e.preventDefault();
                acceptSuggestion();
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={showSuggestion ? `${suggestion!.hint}` : '输入讨论议题，或用 @ 点名参与者…'}
            className="block w-full resize-none bg-transparent px-2.5 pt-2 pr-16 text-sm text-fg placeholder:text-fg-muted focus:outline-none"
          />
          {showSuggestion && (
            <button
              type="button"
              onClick={acceptSuggestion}
              title="接受建议的下一步（Tab / →）"
              className="absolute right-2 top-2 rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-fg-muted hover:border-fg-subtle hover:text-fg"
            >
              Tab ⇥
            </button>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 p-2">
            <div role="group" aria-label="快捷点名" className="flex flex-wrap items-center gap-1 text-[11px] text-fg-muted">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="添加附件（也可拖入或粘贴）：图片、视频、音频、3D 模型等"
                className="rounded-md p-1 hover:bg-line hover:text-fg"
              >
                <Paperclip className="size-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void addFiles(Array.from(e.target.files));
                  e.target.value = '';
                }}
              />
              <AtSign aria-hidden="true" className="size-3" />
              {(['claude', 'codex', 'gemini', 'all'] as const).map((token) => (
                <button
                  key={token}
                  type="button"
                  onClick={() => insertMention(token)}
                  title={token === 'all' ? '@all' : undefined}
                  className="rounded-md px-1.5 py-1 hover:bg-line hover:text-fg"
                >
                  {token === 'all' ? '全员圆桌' : `@${token}`}
                </button>
              ))}
            </div>

            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <span className="hidden text-[10px] text-fg-muted lg:inline">
                Enter 发送 · Shift+Enter 换行
              </span>
              <select
                aria-label="圆桌模式"
                value={room.roundtable.mode}
                onChange={(e) => onUpdateRoundtable({ mode: e.target.value as RoundtableSettings['mode'] })}
                className="rounded-md border border-line bg-bg px-1.5 py-1 text-[11px] text-fg-muted"
              >
                <option value="debate">多轮圆桌</option>
                <option value="parallel">并行直答</option>
              </select>
              <button
                type="button"
                onClick={() => void (running ? onAbort() : handleSubmit())}
                disabled={!running && ((!draft.trim() && attachments.length === 0) || uploading > 0 || sending)}
                className={`inline-flex min-w-17 items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  running ? 'bg-err/15 text-fg hover:bg-err/25' : 'bg-fg text-bg hover:bg-fg/90 disabled:opacity-40'
                }`}
              >
                {running
                  ? <Square className="size-3.5 fill-current text-err" />
                  : <Send className="size-3.5" />}
                {running ? '停止' : '发送'}
              </button>
            </div>

            {running && (
              <div role="status" className="flex basis-full items-center gap-1.5 text-xs text-fg-muted">
                <Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
                <span>{phaseLabel || '正在调度本地官方 CLI 协作中…'}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
