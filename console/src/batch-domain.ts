import {
  ADMIN_COMMAND_LIMITS,
  COMMUNITY_IDENTIFIER_PATTERN,
  parseAdminIdentity,
  parseBatchModerationCommand,
  parseModerationItem,
  roleAllowsCapability,
} from '@lwcc/contracts/v2';
import type { AdminCapability, AdminIdentity, ModerationItem } from '@lwcc/contracts/v2';
import { AdminApiError } from './host-ports.ts';


export type BatchReviewAction = 'approve' | 'reject' | 'flag';

export interface BatchReviewInput {
  items: readonly ModerationItem[];
  action: BatchReviewAction;
  reason: string;
  authorFeedback?: string;
  reasonCode?: string;
}

export interface BatchTarget {
  itemId: string;
  postId: string;
  performanceId: string;
  action: 'posts:approve' | 'posts:reject' | 'posts:flag';
}

export interface FrozenBatchTargets {
  batchId: string;
  targets: readonly BatchTarget[];
}

export type BatchTargetIdFactory = () => string;

const reviewInputKeys = new Set(['items', 'action', 'reason', 'authorFeedback', 'reasonCode']);
const flagReasonCodes = new Set(['spam', 'harmful', 'other']);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function invalid(message = '批量审核输入未通过校验。'): never {
  throw new AdminApiError(400, 'validation_failed', message);
}

function cloneInput(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return invalid();
  }
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value === value.normalize('NFC')
    && !/[\uD800-\uDFFF]/u.test(value) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    && [...value].length <= limit && value.trim().length > 0;
}

function reviewAction(value: unknown): value is BatchReviewAction {
  return value === 'approve' || value === 'reject' || value === 'flag';
}

function commandAction(action: BatchReviewAction): BatchTarget['action'] {
  return action === 'approve' ? 'posts:approve'
    : action === 'reject' ? 'posts:reject' : 'posts:flag';
}

function capabilityFor(action: BatchTarget['action']): AdminCapability {
  return action === 'posts:flag' ? 'content:flag' : 'content:review';
}

function decodeItems(value: unknown): readonly ModerationItem[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ADMIN_COMMAND_LIMITS.batchItems) {
    invalid(`批量审核须选择 1 至 ${ADMIN_COMMAND_LIMITS.batchItems} 项。`);
  }
  const items: ModerationItem[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const item = parseModerationItem(candidate);
    if (!item || seen.has(item.id)) invalid('批量审核包含无效或重复的目标。');
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

export function validateBatchSelection(input: unknown): BatchReviewInput {
  const source = cloneInput(input);
  if (!object(source)
    || Reflect.ownKeys(source).some((key) => typeof key !== 'string' || !reviewInputKeys.has(key))) {
    invalid();
  }

  const items = decodeItems(source.items);
  if (!reviewAction(source.action)) invalid('批量审核仅支持 approve、reject 与 flag。');
  if (!text(source.reason, ADMIN_COMMAND_LIMITS.reasonCharacters)) invalid('批量审核理由不能为空且必须规范化。');

  const result: BatchReviewInput = { items, action: source.action, reason: source.reason };
  if (source.action === 'reject') {
    if (!text(source.authorFeedback, ADMIN_COMMAND_LIMITS.authorFeedbackCharacters)) {
      invalid('驳回操作须提供规范化作者反馈。');
    }
    result.authorFeedback = source.authorFeedback;
  } else if (source.action === 'flag') {
    if (typeof source.reasonCode !== 'string' || !flagReasonCodes.has(source.reasonCode)) {
      invalid('标记操作须提供有效的理由类别。');
    }
    result.reasonCode = source.reasonCode;
  }
  return deepFreeze(result);
}

function opaqueIdentifier(
  used: Set<string>,
  create: () => unknown,
): string {
  let value: unknown;
  try {
    value = create();
  } catch {
    return invalid('批量审核标识符生成失败。');
  }
  if (typeof value !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(value) || used.has(value)) {
    invalid('批量审核标识符无效或发生冲突。');
  }
  used.add(value);
  return value;
}

export function freezeBatchTargets(
  items: readonly ModerationItem[],
  action: BatchReviewAction,
  idFactory: BatchTargetIdFactory = () => globalThis.crypto.randomUUID(),
): FrozenBatchTargets {
  const source = cloneInput(items);
  const selected = decodeItems(source);
  if (!reviewAction(action)) invalid('批量审核仅支持 approve、reject 与 flag。');

  const used = new Set(selected.map((item) => item.id));
  const batchId = opaqueIdentifier(used, () => idFactory());
  const targets = selected.map((item): BatchTarget => Object.freeze({
    itemId: opaqueIdentifier(used, () => idFactory()),
    postId: item.id,
    performanceId: item.performanceId,
    action: commandAction(action),
  }));
  return Object.freeze({ batchId, targets: Object.freeze(targets) });
}

function validBatchTarget(value: unknown): value is BatchTarget {
  return object(value) && Reflect.ownKeys(value).length === 4
    && typeof value.itemId === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value.itemId)
    && typeof value.postId === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value.postId)
    && typeof value.performanceId === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value.performanceId)
    && (value.action === 'posts:approve' || value.action === 'posts:reject' || value.action === 'posts:flag');
}

function validBatchTargets(value: unknown): value is readonly BatchTarget[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ADMIN_COMMAND_LIMITS.batchItems) return false;
  const itemIds = new Set<string>();
  const postIds = new Set<string>();
  for (const target of value) {
    if (!validBatchTarget(target) || itemIds.has(target.itemId) || postIds.has(target.postId)) return false;
    itemIds.add(target.itemId);
    postIds.add(target.postId);
  }
  return true;
}

function allowsScopedCapability(
  identity: AdminIdentity,
  capability: AdminCapability,
  performanceId: string,
): boolean {
  return (identity.role === 'admin' || identity.role === 'volunteer')
    && roleAllowsCapability(identity.role, capability)
    && identity.capabilities.includes(capability)
    && identity.grants.some((grant) => grant.capability === capability
      && (grant.performanceIds === null || grant.performanceIds.includes(performanceId)));
}

export function canReadBatchHistory(identityValue: unknown, targets: readonly BatchTarget[]): boolean {
  const identity = parseAdminIdentity(identityValue);
  if (!identity || !validBatchTargets(targets)) return false;
  return targets.every((target) => allowsScopedCapability(identity,
    capabilityFor(target.action), target.performanceId));
}

export function canReadModerationFacts(
  identityValue: unknown,
  target: { postId: string; performanceId: string },
): boolean {
  const identity = parseAdminIdentity(identityValue);
  return identity !== null && object(target)
    && typeof target.postId === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(target.postId)
    && typeof target.performanceId === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(target.performanceId)
    && allowsScopedCapability(identity, 'content:review', target.performanceId);
}

export function compareBatchCommandTargets(commandValue: unknown, targets: readonly BatchTarget[]): boolean {
  const command = parseBatchModerationCommand(commandValue);
  if (!command || !validBatchTargets(targets) || command.items.length !== targets.length) return false;
  return command.items.every((item, index) => {
    const target = targets[index];
    return item.itemId === target.itemId && item.postId === target.postId && item.action === target.action;
  });
}
