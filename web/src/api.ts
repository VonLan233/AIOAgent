import type {
  AgentHealth,
  CliSettings,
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

  saveCliSettings: (cliSettings: CliSettings) =>
    request<{ cliSettings: CliSettings; agents: AgentHealth[] }>('/api/settings/cli', {
      method: 'PUT',
      body: JSON.stringify(cliSettings),
    }),

  getTemplates: () => request<{ templates: PipelineTemplate[] }>('/api/templates'),

  listRooms: () => request<{ rooms: Room[] }>('/api/rooms'),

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

  sendRoundtable: (roomId: string, text: string, modeOverride?: 'parallel' | 'debate') =>
    request<{ accepted: boolean }>(`/api/rooms/${roomId}/roundtable/send`, {
      method: 'POST',
      body: JSON.stringify({ text, modeOverride }),
    }),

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

export function connectWs(
  onEvent: (event: ServerWsEvent) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retryTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(url);

    ws.onopen = () => {
      onStatusChange?.(true);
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
      onStatusChange?.(false);
      if (!closed) {
        retryTimer = window.setTimeout(connect, 1800);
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
    ws?.close();
  };
}
