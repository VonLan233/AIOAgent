import { useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Check,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
  AlertCircle,
} from 'lucide-react';
import type { AgentHealth, AgentId, CliSettings } from '@aioagent/shared';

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

  if (!open) return null;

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-[#111520] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-white">官方 CLI 接入状态与诊断</h2>
              <p className="text-xs text-slate-400">
                零额外 OAuth / 零 API Key，直接调用本机官方 CLI 并复用你的官方登录态
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5">
          {agents.map((agent) => (
            <div
              key={agent.id}
              className={`rounded-xl border p-4 ${
                agent.installed
                  ? 'border-emerald-500/25 bg-emerald-500/5'
                  : 'border-amber-500/30 bg-amber-500/5'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {agent.installed ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-amber-400" />
                  )}
                  <span className="font-semibold text-white">{agent.name}</span>
                  <span className="text-xs text-slate-400">({agent.vendor})</span>
                  {agent.version && (
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {agent.version}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    agent.installed
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {agent.installed ? '已就绪' : '未检测到'}
                </span>
              </div>

              <p className="mt-1.5 text-xs text-slate-300">{agent.message}</p>

              {agent.binaryPath && (
                <div className="mt-2 font-mono text-[11px] text-slate-400">
                  路径：{agent.binaryPath}
                </div>
              )}

              {!agent.installed && (
                <div className="mt-3 space-y-2 rounded-lg border border-slate-800 bg-[#0b0e16] p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-slate-300">
                      <Terminal className="h-3.5 w-3.5 text-indigo-400" />
                      1. 安装官方 CLI：
                    </span>
                    <button
                      type="button"
                      onClick={() => copyCommand(agent.id, agent.installHint)}
                      className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
                    >
                      {copiedId === agent.id ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      复制
                    </button>
                  </div>
                  <code className="block rounded bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-indigo-300">
                    {agent.installHint}
                  </code>
                  <div className="text-slate-400">2. 登录官方账号：{agent.loginHint}</div>
                  <div className="text-slate-500">3. 完成后点击下方「重新检测」，工作台将自动点亮启用。</div>
                </div>
              )}

              <div className="mt-3">
                <label className="mb-1 block text-[11px] text-slate-400">
                  自定义可执行文件路径（留空则自动从系统 PATH 探测）
                </label>
                <input
                  type="text"
                  value={paths[agent.id] ?? ''}
                  onChange={(e) => setPaths((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                  placeholder={`例如 /opt/homebrew/bin/${agent.id}`}
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e16] px-3 py-1.5 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3.5">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            重新检测本机 CLI
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-white"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? '保存并检测中…' : '保存路径设置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
