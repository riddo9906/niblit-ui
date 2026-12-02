import { apiUrl } from '../config/api';

/**
 * Workspace definitions come from Core, not from a component-local array.
 * Availability is a probed value, so the launcher can show a workspace as
 * degraded or unavailable with the observed reason.
 */
export type WorkspaceAvailability = 'available' | 'degraded' | 'unavailable';

export interface WorkspaceDefinition {
  id: string;
  name: string;
  category: string;
  icon: string;
  description: string;
  route: string;
  health: string;
  capabilities: string[];
  required_permissions: string[];
  availability: WorkspaceAvailability;
  detail: string;
  requires_desktop_host?: boolean;
}

export interface WorkspaceSnapshot {
  contract: string;
  generated_at: string;
  workspaces: WorkspaceDefinition[];
  counts: Record<string, number>;
  total: number;
}

export async function fetchWorkspaces(signal?: AbortSignal, refresh = false): Promise<WorkspaceSnapshot> {
  const response = await fetch(apiUrl(`/api/workspaces${refresh ? '?refresh=true' : ''}`), { signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.reason || payload?.error || `Core returned ${response.status}`);
  return payload as WorkspaceSnapshot;
}
