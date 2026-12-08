import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { AGENT_CATALOG, type AgentHealth, type AgentId, type CliSettings } from '@aioagent/shared';
import type { CliAdapter } from '../types.js';
import { buildCleanEnv } from './base.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { geminiAdapter } from './gemini.js';

const execFileAsync = promisify(execFile);

const ADAPTERS: Record<AgentId, CliAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  gemini: geminiAdapter,
};

export function getAdapter(id: AgentId): CliAdapter {
  return ADAPTERS[id];
}

async function resolveBinary(command: string, customPath?: string): Promise<string | null> {
  if (customPath?.trim()) {
    return existsSync(customPath.trim()) ? customPath.trim() : null;
  }
  try {
    const { stdout } = await execFileAsync('which', [command], {
      env: buildCleanEnv(),
      timeout: 3000,
    });
    const resolved = stdout.trim().split('\n')[0]?.trim();
    return resolved || null;
  } catch {
    return null;
  }
}

async function getVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      env: buildCleanEnv(),
      timeout: 4000,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    const firstLine = combined.split('\n').find((l) => l.trim().length > 0);
    return firstLine?.trim() ?? null;
  } catch {
    return null;
  }
}

export class CliRegistry {
  private healthCache = new Map<AgentId, AgentHealth>();

  async checkOne(id: AgentId, settings?: CliSettings): Promise<AgentHealth> {
    const descriptor = AGENT_CATALOG[id];
    const customPath = settings?.customPaths?.[id];
    let binaryPath = await resolveBinary(descriptor.cliCommand, customPath);
    // For the Gemini slot, prefer `agy` and gracefully fall back to `gemini` if installed
    if (!binaryPath && !customPath && id === 'gemini') {
      binaryPath = await resolveBinary('gemini');
    }
    const checkedAt = new Date().toISOString();

    if (!binaryPath) {
      const health: AgentHealth = {
        id,
        name: descriptor.name,
        vendor: descriptor.vendor,
        installed: false,
        binaryPath: null,
        version: null,
        status: 'missing',
        message: customPath
          ? `未在自定义路径找到可执行文件：${customPath}`
          : `未在 PATH 中检测到 ${descriptor.cliCommand}，安装并登录后即可自动启用`,
        installHint: descriptor.installHint,
        loginHint: descriptor.loginHint,
        checkedAt,
      };
      this.healthCache.set(id, health);
      return health;
    }

    const version = await getVersion(binaryPath);
    const health: AgentHealth = {
      id,
      name: descriptor.name,
      vendor: descriptor.vendor,
      installed: true,
      binaryPath,
      version,
      status: 'ready',
      message: `已就绪 · 直接复用官方 CLI 登录态`,
      installHint: descriptor.installHint,
      loginHint: descriptor.loginHint,
      checkedAt,
    };
    this.healthCache.set(id, health);
    return health;
  }

  async checkAll(settings?: CliSettings): Promise<AgentHealth[]> {
    const ids: AgentId[] = ['claude', 'codex', 'gemini'];
    return Promise.all(ids.map((id) => this.checkOne(id, settings)));
  }

  getCached(id: AgentId): AgentHealth | undefined {
    return this.healthCache.get(id);
  }

  getAllCached(): AgentHealth[] {
    return (['claude', 'codex', 'gemini'] as AgentId[])
      .map((id) => this.healthCache.get(id))
      .filter((item): item is AgentHealth => Boolean(item));
  }
}
