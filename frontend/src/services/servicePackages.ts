import httpClient from './httpClient';
import { patientDomainErrorCopy } from './patientErrors';

export const entitlementLabels = {
  follow_up: '随访服务',
  rehabilitation: '康复方案与训练',
  education: '患者宣教',
  monitoring: '健康数据监测',
  assessment: '康复评估与量表',
  ai_assistant: '智能康复助手',
  communication: '图文医患沟通',
  report: '阶段康复报告',
} as const;

export type Entitlement = keyof typeof entitlementLabels;
export type PackageStatus = 'active' | 'scheduled' | 'expired' | 'revoked' | 'unavailable';

export const servicePackageStatus: Record<PackageStatus, string> = {
  active: '可用', scheduled: '尚未生效', expired: '已到期', revoked: '已撤销', unavailable: '暂不可用',
};

export interface ServiceOrganization {
  id: string;
  name: string;
  active: boolean;
}

export interface ServicePackageDefinition {
  id: string;
  name: string;
  description: string;
  entitlements: Entitlement[];
  duration_days?: number | null;
  target_tags?: string[];
  service_notes?: string;
  approved_at: string;
}

export interface ServicePackageGrant {
  id: string;
  organization_name: string;
  name: string;
  description: string;
  status: PackageStatus;
  usable: boolean;
  entitlements: Entitlement[];
  starts_at: string;
  ends_at: string;
  granted_at: string;
}

export interface AdminServicePackageGrant extends ServicePackageGrant {
  request_id: string;
  package_id: string;
  revoked_at?: string | null;
  revoke_reason?: string | null;
  previous_grants: Array<{ request_id: string; granted_at: string; starts_at: string; ends_at: string;
    revoked_at?: string | null; revoke_reason?: string | null }>;
}

const adminRoot = '/admin/service-packages/organizations';
const institution = (id: string) => adminRoot + '/' + encodeURIComponent(id);

export const servicePackages = {
  organizations: (signal: AbortSignal) =>
    httpClient.get<{ items: ServiceOrganization[] }>(adminRoot, { signal }),
  definitions: (orgId: string, signal: AbortSignal) =>
    httpClient.get<{ items: ServicePackageDefinition[] }>(institution(orgId) + '/definitions', { signal }),
  approve: (orgId: string, body: {
    request_id: string;
    name: string;
    description: string;
    entitlements: Entitlement[];
    duration_days?: number | null;
    target_tags?: string[];
    service_notes?: string;
  }) =>
    httpClient.post(institution(orgId) + '/definitions', body),
  grants: (orgId: string, patientId: string, signal: AbortSignal) =>
    httpClient.get<{ items: AdminServicePackageGrant[]; patient_affiliated: boolean }>(institution(orgId) + '/grants', {
      signal, params: { patient_id: patientId },
    }),
  grant: (orgId: string, body: { request_id: string; patient_id: string; package_id: string; starts_at: string; ends_at: string }) =>
    httpClient.post(institution(orgId) + '/grants', body),
  revoke: (orgId: string, grant: AdminServicePackageGrant, reason: string) =>
    httpClient.post(`${institution(orgId)}/grants/${encodeURIComponent(grant.id)}/revoke`, {
      expected_request_id: grant.request_id, reason,
    }),
  mine: (signal: AbortSignal) => httpClient.get<{ items: ServicePackageGrant[]; usable_entitlements: Entitlement[] }>(
    '/patients/service-packages', { signal }),
};

export function servicePackageError(error: unknown, fallback: string): string {
  const copy = patientDomainErrorCopy(error);
  if (copy) return copy;
  const data = (error as { response?: { data?: { message?: unknown; detail?: unknown } } })?.response?.data;
  for (const value of [data?.message, data?.detail]) {
    if (typeof value === 'string' && value) return value;
  }
  return fallback;
}
