import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AtSign,
  Loader2,
  Send,
  Sparkles,
  Square,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import {
  AGENT_CATALOG,
  type AgentHealth,
  type AgentId,
  type Room,
  type RoundtableSettings,
} from '@aioagent/shared';
import { MessageCard } from './MessageCard';

interface RoundtableViewProps {
  room: Room;
  agents: AgentHealth[];
  running: boolean;
  phaseLabel?: string;
  onUpdateRoundtable: (patch: Partial<RoundtableSettings>) => void;
  onSend: (text: string) => Promise<void>;
  onSynthesize: () => Promise<void>;
  onAbort: () => Promise<void>;
  onClear: () => Promise<void>;
  onOpenHealth: () => void;
  onPromoteToPipeline: (text: string) => void;
}

const ALL_AGENTS: AgentId[] = ['claude', 'codex', 'gemini'];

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
}: RoundtableViewProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const healthMap = new Map(agents.map((a) => [a.id, a]));

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [room.messages.length, room.messages.at(-1)?.content.length]);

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

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || running || sending) return;
    setSending(true);
    setDraft('');
    try {
      await onSend(text);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0f131c] px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-slate-400">圆桌席位：</span>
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
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  !installed
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    : active
                      ? 'border-indigo-500/50 bg-indigo-500/15 text-white'
                      : 'border-slate-800 bg-slate-900/70 text-slate-500 hover:text-slate-300'
                }`}
                title={
                  installed
                    ? `${desc.name}（${desc.defaultRole}）- 点击切换是否参与`
                    : `未检测到 ${desc.cliCommand}，点击查看安装引导`
                }
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: installed ? desc.accentColor : '#f59e0b' }}
                />
                <span>{desc.name}</span>
                {!installed && <AlertCircle className="h-3 w-3 text-amber-400" />}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Debate vs Parallel */}
          <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b0e15] p-0.5">
            <button
              type="button"
              onClick={() => onUpdateRoundtable({ mode: 'debate' })}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                room.roundtable.mode === 'debate'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Users className="h-3 w-3" />
              多轮圆桌
            </button>
            <button
              type="button"
              onClick={() => onUpdateRoundtable({ mode: 'parallel' })}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                room.roundtable.mode === 'parallel'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Zap className="h-3 w-3" />
              并行直答
            </button>
          </div>

          {room.roundtable.mode === 'debate' && (
            <>
              <select
                value={room.roundtable.rounds}
                onChange={(e) => onUpdateRoundtable({ rounds: Number(e.target.value) })}
                className="rounded-lg border border-slate-800 bg-[#0b0e15] px-2 py-1 text-[11px] text-slate-300 focus:border-indigo-500 focus:outline-none"
                title="圆桌轮次"
              >
                <option value={2}>2 轮（独立方案 → 主持人综合）</option>
                <option value={3}>3 轮（立场 → 互评 → 主持人综合）</option>
              </select>

              <select
                value={room.roundtable.moderator}
                onChange={(e) => onUpdateRoundtable({ moderator: e.target.value as AgentId })}
                className="rounded-lg border border-slate-800 bg-[#0b0e15] px-2 py-1 text-[11px] text-slate-300 focus:border-indigo-500 focus:outline-none"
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
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-40"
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
              className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-400 disabled:opacity-40"
              title="清空对话记录"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Message Feed */}
      <div className="flex-1 overflow-y-auto px-5 py-5">
        {room.messages.length === 0 ? (
          <div className="mx-auto flex max-w-2xl flex-col items-center justify-center py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-500/30 bg-indigo-500/10">
              <Sparkles className="h-6 w-6 text-indigo-400" />
            </div>
            <h3 className="text-lg font-semibold text-white">开始一场多模型圆桌讨论</h3>
            <p className="mt-2 max-w-lg text-xs leading-relaxed text-slate-400">
              直接输入议题即可触发所有就绪模型进行
              <span className="text-slate-200">「独立表态 → 交叉互评 → 共识总结」</span>
              ；也可以用 <code className="rounded bg-slate-800 px-1 text-indigo-300">@claude</code>{' '}
              <code className="rounded bg-slate-800 px-1 text-emerald-300">@codex</code>{' '}
              <code className="rounded bg-slate-800 px-1 text-blue-300">@gemini</code> 定向点名。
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
                  className="rounded-xl border border-slate-800 bg-[#121622] p-3 text-left text-xs leading-relaxed text-slate-300 transition hover:border-indigo-500/40 hover:bg-[#171c2b] hover:text-white"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-4">
            {room.messages.map((msg) => (
              <MessageCard
                key={msg.id}
                message={msg}
                onPromoteToPipeline={onPromoteToPipeline}
              />
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Live Status Banner */}
      {running && (
        <div className="flex items-center justify-between border-t border-indigo-500/25 bg-indigo-500/10 px-5 py-2 text-xs text-indigo-200">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
            <span>{phaseLabel || '正在调度本地官方 CLI 协作中…'}</span>
          </div>
          <button
            type="button"
            onClick={onAbort}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
          >
            <Square className="h-3 w-3 fill-current" />
            停止生成
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-slate-800/90 bg-[#0e1119] px-5 py-3.5">
        <div className="mx-auto max-w-4xl">
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-500">
              <AtSign className="h-3 w-3" />
              快捷点名：
            </span>
            {(['claude', 'codex', 'gemini', 'all'] as const).map((token) => (
              <button
                key={token}
                type="button"
                onClick={() => insertMention(token)}
                className="rounded-md border border-slate-800 bg-[#141926] px-2 py-0.5 font-mono text-slate-300 transition hover:border-indigo-500/40 hover:text-white"
              >
                @{token}
              </button>
            ))}
            <span className="ml-auto text-[10px] text-slate-500">
              Enter 发送 · Shift+Enter 换行
            </span>
          </div>

          <div className="flex items-end gap-2.5 rounded-2xl border border-slate-700/80 bg-[#131824] p-2.5 focus-within:border-indigo-500/70">
            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="输入讨论议题（直接发送触发全员圆桌，或输入 @claude / @codex / @gemini 定向提问）…"
              className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-1.5 py-1 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {running ? (
              <button
                type="button"
                onClick={onAbort}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-medium text-white hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                中止
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!draft.trim() || sending}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
