import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowRightCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';
import { AGENT_CATALOG, type AgentId, type RoomMessage } from '@aioagent/shared';

interface MessageCardProps {
  message: RoomMessage;
  onPromoteToPipeline?: (text: string) => void;
}

const AGENT_STYLES: Record<
  AgentId,
  { border: string; badgeBg: string; dot: string; nameColor: string }
> = {
  claude: {
    border: 'border-[#d97757]/30',
    badgeBg: 'bg-[#d97757]/15 text-[#f0a58b]',
    dot: 'bg-[#d97757]',
    nameColor: 'text-[#f3ad95]',
  },
  codex: {
    border: 'border-[#10a37f]/30',
    badgeBg: 'bg-[#10a37f]/15 text-[#5eead4]',
    dot: 'bg-[#10a37f]',
    nameColor: 'text-[#6ee7b7]',
  },
  gemini: {
    border: 'border-[#4285f4]/30',
    badgeBg: 'bg-[#4285f4]/15 text-[#93c5fd]',
    dot: 'bg-[#4285f4]',
    nameColor: 'text-[#93c5fd]',
  },
};

export function MessageCard({ message, onPromoteToPipeline }: MessageCardProps) {
  const [showReasoning, setShowReasoning] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  if (message.sender === 'system') {
    return (
      <div className="mx-auto my-2 flex max-w-3xl items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/8 px-4 py-2.5 text-xs text-amber-200/90">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <span className="leading-relaxed">{message.content}</span>
      </div>
    );
  }

  if (message.sender === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-3xl rounded-2xl rounded-tr-sm border border-indigo-500/30 bg-indigo-600/18 px-4 py-3 text-sm text-slate-100 shadow-sm">
          <div className="mb-1.5 flex items-center justify-end gap-1.5 text-[11px] font-medium text-indigo-300">
            <span>你</span>
            <User className="h-3.5 w-3.5" />
          </div>
          <div className="whitespace-pre-wrap leading-relaxed">{message.content}</div>
        </div>
      </div>
    );
  }

  const agentId = message.sender;
  const style = AGENT_STYLES[agentId];
  const descriptor = AGENT_CATALOG[agentId];
  const isSynthesis = message.roundPhase === 'synthesis';

  return (
    <div
      className={`group rounded-2xl border bg-[#121620] p-4 shadow-sm transition-colors ${
        isSynthesis
          ? 'border-indigo-400/50 bg-gradient-to-b from-[#161c2c] to-[#121620]'
          : style.border
      }`}
    >
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} />
          <span className={`text-sm font-semibold ${style.nameColor}`}>{descriptor.name}</span>
          {message.roleTag && (
            <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${style.badgeBg}`}>
              {message.roleTag}
            </span>
          )}
          {message.model && (
            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              {message.model}
            </span>
          )}
          {message.status === 'streaming' && (
            <span className="inline-flex items-center gap-1 text-xs text-indigo-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              思考与输出中…
            </span>
          )}
          {message.status === 'aborted' && (
            <span className="rounded bg-slate-700/70 px-1.5 py-0.5 text-[11px] text-slate-300">
              已中止
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {message.usage?.durationMs !== undefined && message.status === 'done' && (
            <span className="text-[11px] text-slate-500">
              {(message.usage.durationMs / 1000).toFixed(1)}s
              {message.usage.outputTokens ? ` · ${message.usage.outputTokens} tok` : ''}
            </span>
          )}
          {message.status === 'done' && message.content && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/70 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition hover:border-slate-500 hover:text-white"
                title="复制内容"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
              {onPromoteToPipeline && (
                <button
                  type="button"
                  onClick={() => onPromoteToPipeline(message.content)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25"
                  title="将此结论直接作为分工流水线的输入目标"
                >
                  <ArrowRightCircle className="h-3.5 w-3.5" />
                  <span>转入流水线</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Collapsible Reasoning */}
      {message.reasoning && message.reasoning.trim().length > 0 && (
        <div className="mb-3 rounded-xl border border-slate-800 bg-[#0d1018]">
          <button
            type="button"
            onClick={() => setShowReasoning((v) => !v)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-slate-400 hover:text-slate-200"
          >
            {showReasoning ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Brain className="h-3.5 w-3.5 text-purple-400" />
            <span>查看思考过程 ({message.reasoning.length} 字)</span>
          </button>
          {showReasoning && (
            <div className="border-t border-slate-800/80 px-3 py-2.5 font-mono text-xs whitespace-pre-wrap text-slate-400">
              {message.reasoning}
            </div>
          )}
        </div>
      )}

      {/* Tool Activities */}
      {message.tools.length > 0 && (
        <div className="mb-3 rounded-xl border border-slate-800 bg-[#0d1018]">
          <button
            type="button"
            onClick={() => setShowTools((v) => !v)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-slate-400 hover:text-slate-200"
          >
            {showTools ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Wrench className="h-3.5 w-3.5 text-cyan-400" />
            <span>CLI 工具调用记录 ({message.tools.length})</span>
          </button>
          {showTools && (
            <div className="space-y-1.5 border-t border-slate-800/80 p-2.5">
              {message.tools.map((tool) => (
                <div
                  key={tool.id}
                  className="rounded-lg border border-slate-800/90 bg-[#121622] px-2.5 py-2 font-mono text-[11px]"
                >
                  <div className="flex items-center justify-between text-slate-300">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <Terminal className="h-3 w-3 text-cyan-400" />
                      {tool.name}
                    </span>
                    <span
                      className={
                        tool.status === 'error'
                          ? 'text-rose-400'
                          : tool.status === 'running'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }
                    >
                      {tool.status}
                    </span>
                  </div>
                  {tool.input && <div className="mt-1 break-all text-slate-400">{tool.input}</div>}
                  {tool.output && (
                    <div className="mt-1 border-t border-slate-800 pt-1 break-all text-slate-500">
                      {tool.output}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      {message.content ? (
        <div className="markdown-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
        </div>
      ) : message.status === 'streaming' ? (
        <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
          正在调用本地官方 CLI（{descriptor.cliCommand}）等待首字输出…
        </div>
      ) : null}

      {/* Error Banner */}
      {message.errorMessage && (
        <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <div className="font-semibold text-rose-300">CLI 执行错误</div>
          <div className="mt-0.5 whitespace-pre-wrap font-mono text-[11px]">{message.errorMessage}</div>
        </div>
      )}
    </div>
  );
}
