import type {
  AgentHealth,
  CliSettings,
  ExtensionsConfig,
  FileRef,
  OrchestrationMode,
  PipelineApproval,
  PipelineRun,
  PipelineStepConfig,
  PipelineTemplate,
  Room,
  RoundtableSettings,
  ServerWsEvent,
  WorkspaceConfig,
} from '@aioagent/shared';

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error((errBody as { error?: string }).error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getHealth: () =>
    request<{ agents: AgentHealth[]; cliSettings: CliSettings }>('/api/agents/health'),

  getExtensions: () => request<{ extensions: ExtensionsConfig; skills: SkillInfo[] }>('/api/settings/extensions'),

  saveExtensions: (extensions: ExtensionsConfig) =>
    request<{ extensions: ExtensionsConfig; skills: SkillInfo[] }>('/api/settings/extensions', {
      method: 'PUT',
      body: JSON.stringify(extensions),
    }),

  saveCliSettings: (cliSettings: CliSettings) =>
    request<{ cliSettings: CliSettings; agents: AgentHealth[] }>('/api/settings/cli', {
      method: 'PUT',
      body: JSON.stringify(cliSettings),
    }),

  getTemplates: () => request<{ templates: PipelineTemplate[] }>('/api/templates'),

  /** Summaries only (`messages: []` + `messageCount`) */
  listRooms: () => request<{ rooms: Room[] }>('/api/rooms'),

  getRoom: (roomId: string) => request<{ room: Room; running: boolean }>(`/api/rooms/${roomId}`),

  createRoom: (body?: { title?: string; workspaceDir?: string }) =>
    request<{ room: Room }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  updateRoom: (
    roomId: string,
    patch: {
      title?: string;
      activeMode?: OrchestrationMode;
      workspace?: Partial<WorkspaceConfig>;
      roundtable?: Partial<RoundtableSettings>;
    }
  ) =>
    request<{ room: Room }>(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteRoom: (roomId: string) =>
    request<{ deleted: boolean }>(`/api/rooms/${roomId}`, { method: 'DELETE' }),

  clearRoom: (roomId: string) =>
    request<{ room: Room }>(`/api/rooms/${roomId}/clear`, { method: 'POST', body: '{}' }),

  sendRoundtable: (roomId: string, text: string, attachments: FileRef[] = [], modeOverride?: 'parallel' | 'debate') =>
    request<{ accepted: boolean }>(`/api/rooms/${roomId}/roundtable/send`, {
      method: 'POST',
      body: JSON.stringify({ text, modeOverride, attachments }),
    }),

  uploadFile: async (roomId: string, file: File): Promise<FileRef> => {
    const res = await fetch(`/api/rooms/${roomId}/files?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) throw new Error(`上传失败：${file.name}`);
    return ((await res.json()) as { file: FileRef }).file;
  },

  synthesizeRoundtable: (roomId: string) =>
    request<{ accepted: boolean }>(`/api/rooms/${roomId}/roundtable/synthesize`, {
      method: 'POST',
      body: '{}',
    }),

  abortRoom: (roomId: string) =>
    request<{ aborted: boolean }>(`/api/rooms/${roomId}/abort`, { method: 'POST', body: '{}' }),

  planPipeline: (roomId: string, goal: string) =>
    request<{
      title: string;
      steps: Array<Omit<PipelineStepConfig, 'id'>>;
      plannedBy: string;
    }>(`/api/rooms/${roomId}/pipeline/plan`, {
      method: 'POST',
      body: JSON.stringify({ goal }),
    }),

  startPipeline: (
    roomId: string,
    body: {
      title: string;
      goal: string;
      templateId?: string;
      steps: Array<Omit<PipelineStepConfig, 'id'> & { id?: string }>;
    }
  ) =>
    request<{ pipeline: PipelineRun }>(`/api/rooms/${roomId}/pipeline/start`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  approvePipelineStep: (roomId: string, approval: PipelineApproval) =>
    request<{ pipeline: PipelineRun }>(`/api/rooms/${roomId}/pipeline/approve`, {
      method: 'POST',
      body: JSON.stringify(approval),
    }),

  retryPipelineStep: (roomId: string, stepIndex: number, feedback?: string) =>
    request<{ pipeline: PipelineRun }>(`/api/rooms/${roomId}/pipeline/retry`, {
      method: 'POST',
      body: JSON.stringify({ stepIndex, feedback }),
    }),

  skipPipelineStep: (roomId: string, stepIndex: number) =>
    request<{ pipeline: PipelineRun }>(`/api/rooms/${roomId}/pipeline/skip`, {
      method: 'POST',
      body: JSON.stringify({ stepIndex }),
    }),
};

/**
 * Auto-reconnecting WS. `onStatusChange(true, isReconnect)` lets the caller resync state missed while offline.
 * Cleanup detaches every handler before closing so nothing fires after unmount.
 */
export function connectWs(
  onEvent: (event: ServerWsEvent) => void,
  onStatusChange?: (connected: boolean, isReconnect: boolean) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retryTimer: number | null = null;
  let attempts = 0;
  let everConnected = false;

  const connect = () => {
    if (closed) return;
    retryTimer = null;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(url);

    ws.onopen = () => {
      attempts = 0;
      onStatusChange?.(true, everConnected);
      everConnected = true;
    };

    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as ServerWsEvent;
        onEvent(parsed);
      } catch {
        // Ignore malformed messages
      }
    };

    ws.onclose = () => {
      onStatusChange?.(false, false);
      if (!closed && retryTimer === null) {
        // 1s, 2s, 4s … capped at 10s
        retryTimer = window.setTimeout(connect, Math.min(10000, 1000 * 2 ** attempts++));
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
      ws = null;
    }
  };
}
