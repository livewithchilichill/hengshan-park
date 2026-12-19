import {
  parseAdminIdentity, parseSetPerformanceModerationCommand, parseSetGlobalModerationCommand,
} from '@lwcc/contracts/v2';
import type { AdminCapability, AdminIdentity, Role } from '@lwcc/contracts/v2';
import {
  parseAdminOperationLookup, parseAdminPerformanceModerationPolicy, parseAdminGlobalModerationPolicy,
  parseModerationPolicyReceipt, parseE6OperationStatus,
} from '@lwcc/contracts/admin-control-v2';
import type { E6Action } from '@lwcc/contracts/admin-control-v2';
import { consoleHost } from '@lwcc/console-sdk';
import type { ControlDomain, ControlInput } from '@lwcc/console-sdk';
import type { ConsoleCommandContext } from '@lwcc/console-sdk';

type SiteAction = 'performance:manage' | 'moderation:configure';
const capabilities: Readonly<Record<SiteAction, AdminCapability>> = Object.freeze({
  'performance:manage': 'performance:manage',
  'moderation:configure': 'moderation:configure',
});

function siteAction(action: E6Action): SiteAction | null {
  return action === 'performance:manage' || action === 'moderation:configure' ? action : null;
}
function apiError(statusCode: number, code: string, message: string) {
  return new (consoleHost().AdminApiError)(statusCode, code, message);
}
function failure(kind: 'input' | 'response'): never {
  if (kind === 'input') throw apiError(400, 'validation_failed', 'Control input is invalid.');
  throw apiError(502, 'invalid_response', 'Control response is invalid.');
}
function conflict(): never {
  throw apiError(409, 'conflict', 'Control facts changed.');
}
function validated<T>(read: () => T | null, kind: 'input' | 'response'): T {
  try {
    const value = read();
    if (value !== null) return value;
  } catch { /* Parser exceptions must not expose response or input contents. */ }
  return failure(kind);
}

function commandFor(action: SiteAction, command: unknown) {
  return action === 'performance:manage' ? parseSetPerformanceModerationCommand(command)
    : parseSetGlobalModerationCommand(command);
}

export function canControlSite(identity: unknown, action: E6Action, targetId: string | null): boolean {
  try {
    const lookup = parseAdminOperationLookup({ action, targetId });
    const current = parseAdminIdentity(identity);
    const site = lookup && siteAction(lookup.action);
    if (!lookup || !site || !current || current.role !== 'admin') return false;
    const capability = capabilities[site];
    return current.capabilities.includes(capability) && current.grants.some(grant => grant.capability === capability
      && (grant.performanceIds === null || (site === 'performance:manage' && lookup.targetId !== null
        && grant.performanceIds.includes(lookup.targetId))));
  } catch { return false; }
}

export function parseSiteControlInput(input: ControlInput, identity: AdminIdentity, _targetRole?: Role) {
  const parsed = validated(() => {
    const lookup = parseAdminOperationLookup({ action: input.action, targetId: input.targetId });
    const site = lookup && siteAction(lookup.action);
    const command = site && commandFor(site, input.command);
    return lookup && site && command ? { ...lookup, command } : null;
  }, 'input');
  if (!canControlSite(identity, parsed.action, parsed.targetId)) throw apiError(403, 'forbidden', 'Control permission is required.');
  return parsed;
}

export function siteControlEndpoint(action: E6Action, targetId: string | null): { path: string; method: 'POST' | 'PUT' } {
  const lookup = validated(() => parseAdminOperationLookup({ action, targetId }), 'input');
  const site = siteAction(lookup.action);
  if (!site) return failure('input');
  if (site === 'performance:manage') return { path: `/api/admin/performances/${lookup.targetId}/policy`, method: 'PUT' };
  return { path: '/api/admin/policies/moderation', method: 'PUT' };
}

export function siteControlResource(action: E6Action, targetId: string | null) {
  const lookup = validated(() => parseAdminOperationLookup({ action, targetId }), 'input');
  const site = siteAction(lookup.action);
  if (!site) return failure('input');
  if (site === 'moderation:configure') return { kind: 'system' as const };
  return { kind: 'performance' as const, id: lookup.targetId! };
}

function receiptFor(value: unknown, input: ControlInput) {
  const lookup = parseAdminOperationLookup({ action: input.action, targetId: input.targetId });
  const site = lookup && siteAction(lookup.action);
  const command = site && commandFor(site, input.command);
  if (!lookup || !site || !command) return null;
  const receipt = parseModerationPolicyReceipt(value);
  if (!receipt || receipt.action !== lookup.action) return null;
  if (receipt.target.kind === 'performance' ? receipt.target.performanceId !== lookup.targetId : lookup.targetId !== null) return null;
  const revision = 'expectedPolicyRevision' in command ? command.expectedPolicyRevision : command.expectedRevision;
  if (receipt.revision !== revision && receipt.revision !== revision + 1) return null;
  return receipt;
}

export function confirmSiteControlReceipt(value: unknown, input: ControlInput) {
  return validated(() => receiptFor(value, input), 'response');
}

export function confirmSiteControlOperation(value: unknown, input: ControlInput, operationId?: string) {
  return validated(() => {
    const operation = parseE6OperationStatus(value, { action: input.action, targetId: input.targetId,
      ...(operationId === undefined ? {} : { operationId }) });
    return operation && receiptFor(operation.receipt, input) ? operation : null;
  }, 'response');
}

export function siteReadPath(parsed: ControlInput): string {
  const site = siteAction(parsed.action);
  if (!site) return failure('input');
  if (site === 'performance:manage') {
    if (!parsed.targetId) return failure('input');
    return `/api/admin/performances/${parsed.targetId}/policy`;
  }
  return '/api/admin/policies/moderation';
}

export function absorbSiteRead(input: ControlInput, identity: AdminIdentity, value: unknown, _context: ConsoleCommandContext) {
  const parsed = parseSiteControlInput(input, identity);
  if (parsed.action === 'performance:manage') {
    const detail = parseAdminPerformanceModerationPolicy(value, parsed.targetId!);
    if (!detail || !('expectedPolicyRevision' in parsed.command)) failure('response');
    if (parsed.command.expectedPolicyRevision !== detail.policy.revision
      || parsed.command.expectedGlobalModerationRevision !== detail.policy.globalModerationRevision) conflict();
    return parsed;
  }
  const detail = parseAdminGlobalModerationPolicy(value);
  if (!detail || !('expectedRevision' in parsed.command)) failure('response');
  if (parsed.command.expectedRevision !== detail.revision) conflict();
  return parsed;
}

export const siteControlDomain: ControlDomain = Object.freeze({
  parseControlInput: parseSiteControlInput,
  controlEndpoint: siteControlEndpoint,
  controlResource: siteControlResource,
  canControl: canControlSite,
  confirmControlReceipt: confirmSiteControlReceipt,
  confirmControlOperation: confirmSiteControlOperation,
  readPath: siteReadPath,
  absorbRead: absorbSiteRead,
});
