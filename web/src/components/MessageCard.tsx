import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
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
  Sparkle,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';
import { AGENT_CATALOG, type AgentId, type FileRef, type RoomMessage } from '@aioagent/shared';

// ponytail: 3D files get a download link only; the agent is told to render a preview.png alongside.
function Attachments({ files }: { files?: FileRef[] }) {
  if (!files?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map((f) =>
        f.kind === 'image' ? (
          <a key={f.url} href={f.url} target="_blank" rel="noreferrer" title={f.name}>
            <img src={f.url} alt={f.name} loading="lazy" className="max-h-64 max-w-full rounded border border-line" />
          </a>
        ) : f.kind === 'video' ? (
          <video key={f.url} src={f.url} controls preload="metadata" className="max-h-72 max-w-full rounded border border-line" />
        ) : f.kind === 'audio' ? (
          <audio key={f.url} src={f.url} controls className="max-w-full" />
        ) : (
          <a
            key={f.url}
            href={f.url}
            download={f.name}
            className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-fg-muted hover:text-fg"
          >
            {f.kind === 'model' ? '🧊' : '📄'} {f.name} · {(f.size / 1024).toFixed(0)} KB
          </a>
        )
      )}
    </div>
  );
}

interface MessageCardProps {
  message: RoomMessage;
  onPromoteToPipeline?: (text: string) => void;
}

const REMARK_PLUGINS = [remarkGfm];

/** Memoized so identical text is never re-parsed. Shared with PipelineView. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{text}</ReactMarkdown>;
});

/** While streaming, long answers render as plain text; Markdown kicks in once the message is done. */
const STREAM_MARKDOWN_MAX_CHARS = 6000;
const STREAM_RENDER_INTERVAL_MS = 300;

/** Returns `value` at most once per `ms` while `enabled`; passes through immediately otherwise. */
function useThrottled<T>(value: T, ms: number, enabled: boolean): T {
  const [shown, setShown] = useState(value);
  const lastRef = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const wait = lastRef.current + ms - Date.now();
    if (wait <= 0) {
      lastRef.current = Date.now();
      setShown(value);
      return;
    }
    const timer = window.setTimeout(() => {
      lastRef.current = Date.now();
      setShown(value);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [value, ms, enabled]);
  return enabled ? shown : value;
}

export function AgentIcon({ agentId, className }: { agentId: AgentId; className: string }) {
  const Icon = agentId === 'codex' ? Terminal : Sparkle;

  return (
    <span aria-hidden="true" className={`inline-flex size-4 items-center justify-center ${className}`}>
      {agentId === 'claude' ? '✳︎' : <Icon className="size-4" />}
    </span>
  );
}

function StreamingIndicator({ agentId }: { agentId: AgentId }) {
  if (agentId === 'claude') {
    return (
      <span
        aria-hidden="true"
        className="streaming-claude inline-flex size-3.5 items-center justify-center text-sm leading-none text-(--agent)"
      >
        ✳︎
      </span>
    );
  }

  if (agentId === 'codex') {
    return (
      <span
        aria-hidden="true"
        className="streaming-codex inline-flex size-3.5 items-center justify-center font-mono text-sm leading-none text-(--agent)"
      >
        ▍
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className="streaming-gemini inline-flex size-3.5 items-center justify-center"
    >
      <Sparkle className="size-3.5" />
    </span>
  );
}

export const MessageCard = memo(function MessageCard({ message, onPromoteToPipeline }: MessageCardProps) {
  const [showReasoning, setShowReasoning] = useState(false);
  const [copied, setCopied] = useState(false);
  const streaming = message.status === 'streaming';
  const shownContent = useThrottled(message.content, STREAM_RENDER_INTERVAL_MS, streaming);

  const handleCopy = () => {
    void navigator.clipboard.writeText(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  if (message.sender === 'system') {
    return (
      <div className="mx-auto my-2 flex max-w-3xl items-start gap-2.5 rounded-md border border-warn/25 bg-warn/10 px-4 py-2.5 text-xs text-warn">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
        <span className="leading-relaxed">{message.content}</span>
      </div>
    );
  }

  if (message.sender === 'user') {
    return (
      <div className="flex justify-end">
        <div className="min-w-0 max-w-3xl rounded-md bg-raised px-4 py-3 text-sm text-fg">
          <div className="mb-1.5 flex items-center justify-end gap-1.5 text-[11px] font-medium text-fg-muted">
            <span>你</span>
            <User className="h-3.5 w-3.5" />
          </div>
          <div className="wrap-anywhere whitespace-pre-wrap leading-relaxed">{message.content}</div>
          <Attachments files={message.attachments} />
        </div>
      </div>
    );
  }

  const agentId = message.sender;
  const descriptor = AGENT_CATALOG[agentId];
  const nameFont = agentId === 'claude' ? 'font-serif' : agentId === 'codex' ? 'font-mono' : 'font-sans';
  const nameColor =
    agentId === 'gemini'
      ? 'bg-linear-to-r from-gemini to-gemini-2 bg-clip-text text-transparent'
      : 'text-(--agent)';
  const isSynthesis = message.roundPhase === 'synthesis';
  const { usage, tools } = message;

  return (
    <div
      style={{ '--agent': descriptor.accentColor } as CSSProperties}
      className="border-l-2 border-l-(--agent) pl-3 sm:pl-4"
    >
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <AgentIcon agentId={agentId} className="text-(--agent)" />
          <span className={`text-sm font-semibold ${nameColor} ${nameFont}`}>{descriptor.name}</span>
          <span className="text-[11px] text-fg-muted">{descriptor.defaultRole}</span>
          {message.roleTag && (!message.roundPhase || message.roundPhase === 'pipeline') && (
            <span className="text-[11px] text-fg-muted">{message.roleTag}</span>
          )}
          {message.model && (
            <span className="rounded-md bg-raised px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
              {message.model}
            </span>
          )}
          {message.status === 'streaming' && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
              <StreamingIndicator agentId={agentId} />
              <span>思考与输出中…</span>
            </span>
          )}
          {message.status === 'aborted' && (
            <span className="rounded-md bg-raised px-1.5 py-0.5 text-[11px] text-fg-muted">
              已中止
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {message.status === 'done' && message.content && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-[11px] text-fg-muted transition hover:border-fg-subtle hover:text-fg"
                title="复制内容"
              >
                {copied ? <Check className="h-3 w-3 text-ok" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
              {isSynthesis && message.content.trim() && onPromoteToPipeline && (
                <button
                  type="button"
                  onClick={() => onPromoteToPipeline(message.content)}
                  className="inline-flex items-center gap-1 rounded-md border border-fg-subtle bg-raised px-2.5 py-1 text-[11px] font-medium text-fg-muted transition hover:bg-line"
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
        <div className="mb-3 rounded-md border border-line bg-bg">
          <button
            type="button"
            onClick={() => setShowReasoning((v) => !v)}
            aria-expanded={showReasoning}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-fg-muted hover:text-fg"
          >
            {showReasoning ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Brain className="h-3.5 w-3.5 text-fg-muted" />
            <span>查看思考过程 ({message.reasoning.length} 字)</span>
          </button>
          {showReasoning && (
            <div className="wrap-anywhere border-t border-line px-3 py-2.5 font-mono text-xs whitespace-pre-wrap text-fg-muted">
              {message.reasoning}
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      {shownContent ? (
        streaming && shownContent.length > STREAM_MARKDOWN_MAX_CHARS ? (
          <div className="wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed text-fg">{shownContent}</div>
        ) : (
          <div className="markdown-body overflow-x-auto wrap-anywhere">
            <Markdown text={shownContent} />
          </div>
        )
      ) : streaming ? (
        <div className="flex items-center gap-2 py-2 text-xs text-fg-muted">
          <StreamingIndicator agentId={agentId} />
          <span>正在调用本地官方 CLI（{descriptor.cliCommand}）等待首字输出…</span>
        </div>
      ) : null}
      <Attachments files={message.attachments} />

      {(tools.length > 0 || usage) && (
        <details className="group mt-2 text-xs text-fg-muted">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md py-1 hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3.5 group-open:rotate-90" />
            <Wrench className="size-3.5" />
            {tools.length > 0 ? `CLI 活动 (${tools.length})${usage ? ' / 用量' : ''}` : 'CLI 用量'}
          </summary>
          <div className="space-y-1.5 border-t border-line py-2.5">
            {usage && (
              <dl className="flex flex-wrap gap-x-3 gap-y-1 px-2 text-[11px]">
                {usage.durationMs !== undefined && (
                  <div className="flex gap-1"><dt>耗时</dt><dd>{(usage.durationMs / 1000).toFixed(1)}s</dd></div>
                )}
                {usage.inputTokens !== undefined && (
                  <div className="flex gap-1"><dt>输入</dt><dd>{usage.inputTokens} tok</dd></div>
                )}
                {usage.cachedInputTokens !== undefined && usage.inputTokens ? (
                  <div className="flex gap-1">
                    <dt>缓存命中</dt>
                    <dd>{Math.round((usage.cachedInputTokens / usage.inputTokens) * 100)}%</dd>
                  </div>
                ) : null}
                {usage.outputTokens !== undefined && (
                  <div className="flex gap-1"><dt>输出</dt><dd>{usage.outputTokens} tok</dd></div>
                )}
                {usage.costUsd !== undefined && (
                  <div className="flex gap-1"><dt>费用</dt><dd>{usage.costUsd} USD</dd></div>
                )}
              </dl>
            )}
            {tools.map((tool) => (
              <div
                key={tool.id}
                className="rounded-md border border-line bg-surface px-2.5 py-2 font-mono text-[11px]"
              >
                <div className="flex items-start justify-between gap-2 text-fg-muted">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
                    <Terminal className="size-3 shrink-0" />
                    <span className="wrap-anywhere">{tool.name}</span>
                  </span>
                  <span
                    className={
                      tool.status === 'error'
                        ? 'text-err'
                        : tool.status === 'running'
                          ? 'text-warn'
                          : 'text-ok'
                    }
                  >
                    {tool.status}
                  </span>
                </div>
                {tool.input && <div className="mt-1 break-all text-fg-muted">{tool.input}</div>}
                {tool.output && (
                  <div className="mt-1 border-t border-line pt-1 break-all text-fg-muted">
                    {tool.output}
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Error Banner */}
      {message.errorMessage && (
        <div className="mt-3 rounded-md border border-err/35 bg-surface px-3 py-2 text-xs text-fg">
          <div className="font-semibold text-err">CLI 执行错误</div>
          <div className="mt-0.5 whitespace-pre-wrap font-mono text-[11px]">{message.errorMessage}</div>
        </div>
      )}
    </div>
  );
});
