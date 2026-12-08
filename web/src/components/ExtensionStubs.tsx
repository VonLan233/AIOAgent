import { ArrowRight, GitFork, Layers } from 'lucide-react';

interface CompareExtensionViewProps {
  onSwitchToParallelRoundtable: () => void;
}

export function CompareExtensionView({
  onSwitchToParallelRoundtable,
}: CompareExtensionViewProps) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-xl rounded-2xl border border-slate-800 bg-[#121622] p-6 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/10">
          <Layers className="h-6 w-6 text-amber-400" />
        </div>
        <h3 className="text-base font-semibold text-white">三栏并行对比 & Git Worktree 扩展槽</h3>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          当前 MVP 优先交付核心的「圆桌讨论」与「分工流水线」引擎。扩展模块（3. 三栏盲评对比视图、4. Git Worktree 自动隔离与 Diff 审阅）已在共享协议与工作区配置中预留接口，后续可直接接入。
        </p>

        <div className="mt-5 grid gap-3 text-left sm:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-[#0d1018] p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Layers className="h-3.5 w-3.5 text-amber-400" />
              扩展 3 · 并行三栏对比
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              同题三栏同步流式输出、耗时/Token 指标对比与一键采纳最佳方案。
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0d1018] p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <GitFork className="h-3.5 w-3.5 text-emerald-400" />
              扩展 4 · Git Worktree 隔离
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              为每个写入型 Agent 分配独立分支 worktree，避免并发改码冲突并可视化 Diff。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onSwitchToParallelRoundtable}
          className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
        >
          立即在圆桌中使用「并行直答」模式
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
