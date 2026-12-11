import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileKindOf, wantsFileOutput, type FileRef } from '@aioagent/shared';
import { claudeAdapter } from '../adapters/claude.js';
import { codexAdapter } from '../adapters/codex.js';
import { validMcpServers } from '../adapters/base.js';
import { collectOutputs, discoverSkills, RoomFiles, safeFileName } from '../files.js';
import { buildCreativeCard, buildSkillsCard, withAttachments } from '../orchestrator/context.js';
import type { CliRunOptions } from '../types.js';

const opts = (o: Partial<CliRunOptions> = {}): CliRunOptions => ({
  prompt: 'p',
  cwd: '/tmp',
  accessMode: 'workspace-write',
  binaryPath: '/usr/local/bin/x',
  onEvent: () => {},
  ...o,
});

describe('file intent + kinds', () => {
  it('detects requests that should produce files', () => {
    for (const t of ['帮我生成一张赛博朋克风的海报', '用 Blender 建一个低多边形的树', '画一个 logo', '导出 out.mp4']) {
      expect(wantsFileOutput(t), t).toBe(true);
    }
    for (const t of ['图片懒加载怎么实现', 'Redis 还是 LRU？']) expect(wantsFileOutput(t), t).toBe(false);
    const video = { kind: 'video' } as FileRef;
    expect(wantsFileOutput('前 10 秒', [video])).toBe(true);
  });

  it('classifies by extension', () => {
    expect(fileKindOf('a.PNG')).toBe('image');
    expect(fileKindOf('clip.mov')).toBe('video');
    expect(fileKindOf('tree.glb')).toBe('model');
    expect(fileKindOf('notes.txt')).toBe('other');
  });
});

describe('RoomFiles', () => {
  const root = mkdtempSync(join(tmpdir(), 'aio-files-'));
  const files = new RoomFiles(root);

  it('only owns real files inside the room area', () => {
    mkdirSync(files.uploadsDir('r1'), { recursive: true });
    const p = join(files.uploadsDir('r1'), 'a.png');
    writeFileSync(p, 'x');
    expect(files.owns('r1', p)).toBe(true);
    expect(files.owns('r2', p)).toBe(false);
    expect(files.owns('r1', join(files.uploadsDir('r1'), '..', '..', '..', 'etc', 'passwd'))).toBe(false);
    expect(files.owns('r1', '/etc/passwd')).toBe(false);
    expect(files.ref(p).url).toBe('/files/r1/uploads/a.png');
  });

  it('sanitizes upload names', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('my clip (1).mp4')).toBe('my_clip_1_.mp4');
    expect(safeFileName('.hidden')).toBe('hidden');
  });

  it('collects outputs media-first, skipping hidden files', () => {
    const dir = files.outputDir('r1', 'm1');
    for (const n of ['readme.txt', 'b.mp4', 'a.png', '.cache']) writeFileSync(join(dir, n), 'x');
    expect(collectOutputs(files, dir).map((f) => f.name)).toEqual(['a.png', 'b.mp4', 'readme.txt']);
  });
});

describe('file-aware prompts + CLI args', () => {
  it('lists attachment paths and creative output dir', () => {
    const ref: FileRef = { name: 'a.png', path: '/x/a.png', url: '', size: 1, kind: 'image' };
    expect(withAttachments('看图', [ref])).toContain('/x/a.png');
    expect(withAttachments('看图')).toBe('看图');
    const card = buildCreativeCard('claude', '/out', '/proj', false, { ffmpeg: '/bin/ffmpeg' });
    expect(card).toContain('/out');
    expect(card).toContain('ffmpeg');
    expect(card).not.toContain('Blender');
    expect(card).toContain('不要修改');
  });

  it('claude gets extra dirs and pre-approved media commands', () => {
    const args = claudeAdapter.buildInvocation(opts({ extraDirs: ['/up'], allowCommands: ['ffmpeg'] })).args;
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', '/up']);
    expect(args).toContain('Bash(ffmpeg:*)');
  });

  it('codex attaches images before other flags (never right before the stdin dash)', () => {
    const args = codexAdapter.buildInvocation(opts({ images: ['/a.png'], extraDirs: ['/up'] })).args;
    const i = args.indexOf('-i');
    expect(args[i + 1]).toBe('/a.png');
    expect(args[i + 2].startsWith('-')).toBe(true);
    expect(args[i + 2]).not.toBe('-');
    expect(args).toContain('--add-dir');
  });
});

describe('standard extensions config', () => {
  const ext = {
    mcpServers: {
      fetch: { command: 'uvx', args: ['mcp-server-fetch'], env: { TOKEN: 'a b' } },
      web: { url: 'https://example.com/mcp' },
      'bad name; rm': { command: 'x' },
      nocmd: {},
    },
    claudePluginDirs: ['/plugins/p1'],
  };

  it('drops unsafe / incomplete MCP entries', () => {
    expect(validMcpServers(ext).map(([n]) => n)).toEqual(['fetch', 'web']);
  });

  it('maps MCP + plugins to Claude flags and pre-approves the MCP tools', () => {
    const args = claudeAdapter.buildInvocation(opts({ extensions: ext })).args;
    const cfg = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
    expect(Object.keys(cfg.mcpServers)).toEqual(['fetch', 'web']);
    expect(cfg.mcpServers.web).toEqual({ type: 'http', url: 'https://example.com/mcp' });
    expect(args.slice(args.indexOf('--plugin-dir'), args.indexOf('--plugin-dir') + 2)).toEqual(['--plugin-dir', '/plugins/p1']);
    expect(args).toContain('mcp__fetch');
    expect(args.filter((a) => a === '--allowedTools')).toHaveLength(1);
  });

  it('maps MCP to Codex -c overrides', () => {
    const args = codexAdapter.buildInvocation(opts({ extensions: ext })).args;
    expect(args).toContain('mcp_servers.fetch.command="uvx"');
    expect(args).toContain('mcp_servers.fetch.args=["mcp-server-fetch"]');
    expect(args).toContain('mcp_servers.fetch.env={"TOKEN"="a b"}');
    expect(args).toContain('mcp_servers.web.url="https://example.com/mcp"');
    expect(args.join(' ')).not.toContain('rm');
  });

  it('discovers skills from a skill dir or a folder of skills', () => {
    const root = mkdtempSync(join(tmpdir(), 'aio-skills-'));
    mkdirSync(join(root, 'cut'));
    writeFileSync(join(root, 'cut', 'SKILL.md'), '---\nname: video-cut\ndescription: "剪辑视频"\n---\n步骤…');
    mkdirSync(join(root, 'empty'));
    const viaParent = discoverSkills([root]);
    expect(viaParent).toEqual([{ name: 'video-cut', description: '剪辑视频', path: join(root, 'cut', 'SKILL.md') }]);
    expect(discoverSkills([join(root, 'cut'), '/nope'])).toHaveLength(1);
    expect(buildSkillsCard(viaParent)).toContain('video-cut：剪辑视频');
    expect(buildSkillsCard([])).toBe('');
  });
});
