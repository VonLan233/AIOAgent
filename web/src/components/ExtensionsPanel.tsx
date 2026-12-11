import { useEffect, useState } from 'react';
import type { ExtensionsConfig } from '@aioagent/shared';
import { api, type SkillInfo } from '../api';

const EXAMPLE: ExtensionsConfig = {
  mcpServers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } },
  skillDirs: ['~/.claude/skills/deep-research'],
  claudePluginDirs: [],
  keepUserExtensions: false,
};

/** Standard extension config (same JSON as GET/PUT /api/settings/extensions). */
export function ExtensionsPanel() {
  const [text, setText] = useState('');
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    void api.getExtensions().then((r) => {
      setText(JSON.stringify(Object.keys(r.extensions).length ? r.extensions : EXAMPLE, null, 2));
      setSkills(r.skills);
    });
  }, []);

  const save = async () => {
    try {
      const r = await api.saveExtensions(JSON.parse(text) as ExtensionsConfig);
      setText(JSON.stringify(r.extensions, null, 2));
      setSkills(r.skills);
      setStatus({ ok: true, msg: `已保存，识别到 ${r.skills.length} 个技能` });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="rounded-md border border-line p-4">
      <div className="mb-1 text-sm font-semibold text-fg">扩展配置（MCP / Skill / 插件）</div>
      <p className="mb-2 text-[11px] leading-relaxed text-fg-muted">
        一份配置同时作用于三家 CLI：<code>mcpServers</code> 会转成 Claude 的 <code>--mcp-config</code> 和 Codex 的{' '}
        <code>mcp_servers</code>（AGY 请用 <code>agy mcp add</code>）；<code>skillDirs</code> 填含 SKILL.md 的目录或其上级目录，三家都会按需读取；
        <code>claudePluginDirs</code> 对应 Claude 的 <code>--plugin-dir</code>；<code>keepUserExtensions</code> 为 true 时省流模式也保留你本机已装的插件与 MCP（会更费 token）。
        纯文本阶段（互评、综合）不加载任何扩展。
      </p>
      <textarea
        aria-label="扩展配置 JSON"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={10}
        spellCheck={false}
        className="w-full rounded-md border border-line bg-bg px-3 py-2 font-mono text-[11px] text-fg focus:border-fg-muted focus:outline-none"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className={`text-[11px] ${status?.ok === false ? 'text-err' : 'text-fg-muted'}`}>
          {status?.msg ?? (skills.length ? `已识别技能：${skills.map((s) => s.name).join('、')}` : '尚未配置技能')}
        </span>
        <button
          type="button"
          onClick={() => void save()}
          className="rounded-md border border-line bg-raised px-3 py-1.5 text-xs font-medium text-fg hover:bg-line"
        >
          保存扩展配置
        </button>
      </div>
    </div>
  );
}
