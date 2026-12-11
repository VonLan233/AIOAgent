import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Copy,
  Check,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { AGENT_CATALOG, type AgentHealth, type AgentId, type CliSettings } from '@aioagent/shared';
import { ExtensionsPanel } from './ExtensionsPanel';

interface AgentHealthModalProps {
  open: boolean;
  onClose: () => void;
  agents: AgentHealth[];
  cliSettings: CliSettings;
  onRefresh: () => Promise<void>;
  onSaveSettings: (settings: CliSettings) => Promise<void>;
}

export function AgentHealthModal({
  open,
  onClose,
  agents,
  cliSettings,
  onRefresh,
  onSaveSettings,
}: AgentHealthModalProps) {
  const [paths, setPaths] = useState<Partial<Record<AgentId, string>>>(
    cliSettings.customPaths ?? {}
  );
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open && !dialogRef.current?.open) dialogRef.current?.showModal();
  }, [open]);

  if (!open) return null;

  const dismiss = () => {
    dialogRef.current?.close();
    onClose();
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSettings({ customPaths: paths });
    } finally {
      setSaving(false);
    }
  };

  const copyCommand = (id: string, cmd: string) => {
    void navigator.clipboard.writeText(cmd);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="agent-health-heading"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      className="fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-2xl rounded-md border border-line bg-surface text-fg backdrop:bg-bg/70 backdrop:backdrop-blur-sm"
    >
      <div>
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-fg-muted" />
            <div>
              <h2 id="agent-health-heading" className="text-base font-semibold text-fg">官方 CLI 接入状态与诊断</h2>
              <p className="text-xs text-fg-muted">
                零额外 OAuth / 零 API Key，直接调用本机官方 CLI 并复用你的官方登录态
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="关闭 CLI 诊断"
            className="rounded-md p-1.5 text-fg-muted hover:bg-raised hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5">
          {agents.map((agent) => (
            <div
              key={agent.id}
              className={`rounded-md border p-4 ${
                agent.installed
                  ? 'border-ok/25 bg-ok/5'
                  : 'border-warn/30 bg-warn/5'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full bg-(--agent)"
                    style={{ '--agent': AGENT_CATALOG[agent.id].accentColor } as CSSProperties}
                  />
                  <span className="font-semibold text-fg">{agent.name}</span>
                  <span className="text-xs text-fg-muted">({agent.vendor})</span>
                  {agent.version && (
                    <span className="rounded-md bg-raised px-2 py-0.5 font-mono text-[11px] text-fg-muted">
                      {agent.version}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium ${
                    agent.installed
                      ? 'bg-ok/15 text-ok'
                      : 'bg-warn/15 text-warn'
                  }`}
                >
                  {agent.installed ? '已就绪' : '未检测到'}
                </span>
              </div>

              <p className="mt-1.5 text-xs text-fg-muted">{agent.message}</p>

              {agent.binaryPath && (
                <div className="mt-2 font-mono text-[11px] text-fg-muted">
                  路径：{agent.binaryPath}
                </div>
              )}

              {!agent.installed && (
                <div className="mt-3 space-y-2 rounded-md border border-line bg-bg p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-fg-muted">
                      <Terminal className="h-3.5 w-3.5 text-fg-muted" />
                      1. 安装官方 CLI：
                    </span>
                    <button
                      type="button"
                      onClick={() => copyCommand(agent.id, agent.installHint)}
                      className="inline-flex items-center gap-1 rounded-md bg-raised px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg"
                    >
                      {copiedId === agent.id ? (
                        <Check className="h-3 w-3 text-ok" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      复制
                    </button>
                  </div>
                  <code className="block rounded-md bg-bg px-2.5 py-1.5 font-mono text-[11px] text-fg-muted">
                    {agent.installHint}
                  </code>
                  <div className="text-fg-muted">2. 登录官方账号：{agent.loginHint}</div>
                  <div className="text-fg-muted">3. 完成后点击下方「重新检测」，工作台将自动点亮启用。</div>
                </div>
              )}

              <div className="mt-3">
                <label className="mb-1 block text-[11px] text-fg-muted">
                  自定义可执行文件路径（留空则自动从系统 PATH 探测）
                </label>
                <input
                  type="text"
                  value={paths[agent.id] ?? ''}
                  onChange={(e) => setPaths((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                  placeholder={`例如 /opt/homebrew/bin/${agent.id}`}
                  className="w-full rounded-md border border-line bg-bg px-3 py-1.5 font-mono text-xs text-fg placeholder:text-fg-muted focus:border-fg-muted focus:outline-none"
                />
              </div>
            </div>
          ))}
          <ExtensionsPanel />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3.5">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-1.5 text-xs font-medium text-fg hover:bg-line disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            重新检测本机 CLI
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="rounded-md px-3 py-1.5 text-xs text-fg-muted hover:text-fg"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="rounded-md bg-fg px-4 py-1.5 text-xs font-medium text-bg hover:bg-fg/90 disabled:opacity-50"
            >
              {saving ? '保存并检测中…' : '保存路径设置'}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
