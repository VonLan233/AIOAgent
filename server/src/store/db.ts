import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nanoid } from 'nanoid';
import type { AgentId, CliSettings, Room } from '@aioagent/shared';
import { pushTool } from '../orchestrator/roundtable.js';

interface PersistedData {
  rooms: Room[];
  cliSettings: CliSettings;
}

type StoredRoom = Omit<Room, 'activeMode'> & { activeMode: Room['activeMode'] | 'compare' };

export class LocalStore {
  private readonly filePath: string;
  private data: PersistedData;

  constructor(baseDir = process.cwd()) {
    this.filePath = join(baseDir, '.aioagent', 'data.json');
    this.data = this.load();
  }

  private load(): PersistedData {
    if (!existsSync(this.filePath)) {
      return { rooms: [], cliSettings: { customPaths: {} } };
    }
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<Omit<PersistedData, 'rooms'> & { rooms: StoredRoom[] }>;
      const rooms: Room[] = Array.isArray(parsed.rooms)
        ? parsed.rooms.map((room) => ({
            ...room,
            activeMode: room.activeMode === 'pipeline' ? 'pipeline' : 'roundtable',
          }))
        : [];
      for (const room of rooms) {
        if (room.activePipeline?.status === 'running') {
          room.activePipeline.status = 'aborted';
          for (const step of room.activePipeline.steps) {
            if (step.status === 'running') {
              step.status = 'error';
              step.errorMessage = '服务已重启，可点击「重做本步」从这里继续';
            }
          }
        }
        for (const msg of room.messages ?? []) {
          if (msg.status === 'streaming') {
            msg.status = 'aborted';
          }
          // One-time cleanup of oversized tool logs persisted before limits existed
          const tools = msg.tools ?? [];
          msg.tools = [];
          for (const tool of tools) pushTool(msg.tools, tool);
        }
      }
      return {
        rooms,
        cliSettings: parsed.cliSettings ?? { customPaths: {} },
      };
    } catch {
      return { rooms: [], cliSettings: { customPaths: {} } };
    }
  }

  private save(): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  getCliSettings(): CliSettings {
    return this.data.cliSettings;
  }

  updateCliSettings(next: CliSettings): CliSettings {
    this.data.cliSettings = {
      customPaths: { ...this.data.cliSettings.customPaths, ...next.customPaths },
      // Partial updates (e.g. the CLI-path modal) must not wipe extensions
      extensions: next.extensions ?? this.data.cliSettings.extensions,
    };
    this.save();
    return this.data.cliSettings;
  }

  listRooms(): Room[] {
    return [...this.data.rooms].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getRoom(roomId: string): Room | undefined {
    return this.data.rooms.find((r) => r.id === roomId);
  }

  createRoom(params: {
    title?: string;
    workspaceDir?: string;
    defaultParticipants?: AgentId[];
  }): Room {
    const now = new Date().toISOString();
    const participants: AgentId[] =
      params.defaultParticipants && params.defaultParticipants.length > 0
        ? params.defaultParticipants
        : ['claude', 'codex'];
    const moderator: AgentId = participants.includes('claude') ? 'claude' : participants[0];

    const room: Room = {
      id: nanoid(10),
      title: params.title?.trim() || '新建协作室',
      activeMode: 'roundtable',
      workspace: {
        directory: params.workspaceDir?.trim() || process.cwd(),
        accessMode: 'read-only',
        worktreeEnabled: false,
      },
      roundtable: {
        participants,
        mode: 'debate',
        rounds: 3,
        moderator,
        modelOverrides: {},
      },
      messages: [],
      createdAt: now,
      updatedAt: now,
    };

    this.data.rooms.unshift(room);
    this.save();
    return room;
  }

  saveRoom(room: Room): Room {
    room.updatedAt = new Date().toISOString();
    const idx = this.data.rooms.findIndex((r) => r.id === room.id);
    if (idx === -1) {
      this.data.rooms.unshift(room);
    } else {
      this.data.rooms[idx] = room;
    }
    this.save();
    return room;
  }

  deleteRoom(roomId: string): boolean {
    const before = this.data.rooms.length;
    this.data.rooms = this.data.rooms.filter((r) => r.id !== roomId);
    const changed = this.data.rooms.length !== before;
    if (changed) this.save();
    return changed;
  }
}
