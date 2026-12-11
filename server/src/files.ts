import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileKindOf, type FileKind, type FileRef } from '@aioagent/shared';
import { buildCleanEnv } from './adapters/base.js';

/**
 * Per-room file area, served read-only at `/files/<roomId>/...`:
 *   <filesRoot>/<roomId>/uploads/            user attachments
 *   <filesRoot>/<roomId>/outputs/<messageId>/ files an agent produced in one turn
 */
export class RoomFiles {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  roomDir(roomId: string): string {
    return join(this.root, roomId);
  }

  uploadsDir(roomId: string): string {
    return join(this.roomDir(roomId), 'uploads');
  }

  outputDir(roomId: string, messageId: string): string {
    const dir = join(this.roomDir(roomId), 'outputs', messageId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** True only for real files inside this room's area (client-supplied paths are untrusted). */
  owns(roomId: string, path: string): boolean {
    const abs = resolve(path);
    return abs.startsWith(this.roomDir(roomId) + sep) && existsSync(abs) && statSync(abs).isFile();
  }

  ref(path: string): FileRef {
    const rel = relative(this.root, path).split(sep).map(encodeURIComponent).join('/');
    return { name: basename(path), path, url: `/files/${rel}`, size: statSync(path).size, kind: fileKindOf(path) };
  }
}

/** Strip directories and shell-hostile characters from an uploaded file name. */
export function safeFileName(raw: string): string {
  const name = basename(raw).replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^\.+/, '');
  return name.slice(-120) || 'file';
}

const KIND_ORDER: Record<FileKind, number> = { image: 0, video: 1, model: 2, audio: 3, other: 4 };

/** Files an agent left in its output dir (2 levels deep, hidden files skipped), media first. */
export function collectOutputs(files: RoomFiles, dir: string, limit = 20): FileRef[] {
  const found: string[] = [];
  const walk = (d: string, depth: number) => {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const p = join(d, entry.name);
      if (entry.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (entry.isFile()) found.push(p);
    }
  };
  walk(dir, 0);
  return found
    .map((p) => files.ref(p))
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export interface MediaTools {
  ffmpeg?: string;
  ffprobe?: string;
  blender?: string;
  python3?: string;
}

let mediaToolsCache: MediaTools | undefined;

/** Local media tools the agents may drive. Detected once per process. */
export function detectMediaTools(): MediaTools {
  if (mediaToolsCache) return mediaToolsCache;
  const which = (cmd: string): string | undefined => {
    try {
      return execFileSync('which', [cmd], { env: buildCleanEnv(), timeout: 3000 }).toString().trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const macBlender = '/Applications/Blender.app/Contents/MacOS/Blender';
  mediaToolsCache = {
    ffmpeg: which('ffmpeg'),
    ffprobe: which('ffprobe'),
    blender: which('blender') ?? (existsSync(macBlender) ? macBlender : undefined),
    python3: which('python3'),
  };
  return mediaToolsCache;
}

export interface SkillInfo {
  name: string;
  description: string;
  /** Absolute path of SKILL.md */
  path: string;
}

/**
 * Skills from the configured dirs. Each dir may itself be a skill (has SKILL.md) or a folder of skills
 * (e.g. ~/.claude/skills). Name/description come from the SKILL.md front matter.
 * ponytail: re-read every call (a few small files); cache by mtime if skill dirs get large.
 */
export function discoverSkills(dirs: string[] = [], limit = 40): SkillInfo[] {
  const read = (dir: string): SkillInfo | undefined => {
    const path = join(dir, 'SKILL.md');
    if (!existsSync(path)) return undefined;
    const head = readFileSync(path, 'utf8').slice(0, 4000);
    const field = (key: string) => head.match(new RegExp(`^${key}:\\s*["']?(.+?)["']?\\s*$`, 'm'))?.[1];
    return { name: field('name') ?? basename(dir), description: (field('description') ?? '').slice(0, 200), path };
  };
  const out: SkillInfo[] = [];
  for (const raw of dirs) {
    const dir = resolve(raw.replace(/^~(?=\/|$)/, homedir()));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const self = read(dir);
    if (self) out.push(self);
    else
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const s = e.isDirectory() || e.isSymbolicLink() ? read(join(dir, e.name)) : undefined;
        if (s) out.push(s);
      }
  }
  return out.slice(0, limit);
}
