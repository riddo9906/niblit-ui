import { apiUrl } from '../config/api';
export interface DoctorDependency { order: number; dependency: string; kind: string; required: boolean; state: string; http: number | null; blocked_by: string[]; }
export interface DoctorManagedService { service: string; required: boolean; recorded_pid: number | null; listener_pid: number | null; identity_ok: boolean; identity_reason: string | null; port: number | null; health: boolean; health_url: string; }
export interface DoctorContainer { name: string; role: string; state: string; health: string; status: string; }
export interface RuntimeDoctorReport { schema: string; config_revision: string; status: string; dependency_order: string[]; dependencies: DoctorDependency[]; managed_services: DoctorManagedService[]; containers?: DoctorContainer[]; container_status?: string; warnings?: string[]; failures: string[]; observed_at: string; }
export async function fetchRuntimeDoctor(signal?: AbortSignal): Promise<RuntimeDoctorReport> {
  const response = await fetch(apiUrl('/control/doctor'), { signal: signal ?? AbortSignal.timeout(45000) });
  const text = await response.text();
  let payload: unknown = null;
  if (text) { try { payload = JSON.parse(text); } catch { payload = text; } }
  if (!response.ok) {
    const detail = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).detail : payload;
    const message = detail && typeof detail === 'object' ? JSON.stringify(detail) : typeof detail === 'string' ? detail : 'HTTP ' + response.status;
    throw new Error(message);
  }
  if (!payload || typeof payload !== 'object' || (payload as Record<string, unknown>).schema !== 'niblit.runtime-doctor/1') {
    throw new Error('Runtime doctor returned an unsupported or empty report.');
  }
  return payload as RuntimeDoctorReport;
}
