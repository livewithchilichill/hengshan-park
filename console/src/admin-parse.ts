import {
  parseApprovePostCommand,
  parseFlagPostCommand,
  parseFlagPostReceipt,
  parseHidePostCommand,
  parseModerationList as decodeModerationList,
  parsePerformancePolicy,
  parsePostModerationReceipt,
  parseRejectPostCommand,
  parseRestorePostCommand,
} from '@lwcc/contracts/v2';
import type {
  AdminList,
  ApprovePostCommand,
  FlagPostCommand,
  FlagPostReceipt,
  HidePostCommand,
  ModerationItem,
  ModerationQuery,
  PerformancePolicy,
  PostModerationReceipt,
  RejectPostCommand,
  RestorePostCommand,
} from '@lwcc/contracts/v2';
import type { SingleModerationAction } from '@lwcc/contracts/moderation-operation-v2';
import { AdminApiError } from './host-ports.ts';

export type ModerationAction = SingleModerationAction;
export type ModerationCommand = ApprovePostCommand | RejectPostCommand | FlagPostCommand | HidePostCommand | RestorePostCommand;

const CONTRACT_MISMATCH = '管理服务契约版本尚未切换到 v2，请等待服务升级后重新检查。';
const PROTOCOL_ERROR = '服务响应格式异常，请重试并联系维护人员。';
const VALIDATION_FAILED = '提交内容未通过校验，请检查输入后重试。';

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function protocolError(): never {
  throw new AdminApiError(502, 'invalid_response', PROTOCOL_ERROR);
}

function contractError(): never {
  throw new AdminApiError(503, 'contract_mismatch', CONTRACT_MISMATCH);
}

export function parseModerationList(value: unknown, queryOrSize: ModerationQuery | number = 50): AdminList<ModerationItem> {
  if (object(value) && Array.isArray(value.data)
    && value.data.some((item: unknown) => object(item) && !Object.hasOwn(item, 'stateRevision'))) contractError();
  const query: ModerationQuery = typeof queryOrSize === 'number'
    ? { page: 1, pageSize: queryOrSize, kind: null, status: null, reviewState: null, sort: 'submittedAt', order: 'desc' }
    : queryOrSize;
  const result = decodeModerationList(value, query);
  if (!result) protocolError();
  return result;
}

export function parsePolicy(value: unknown): PerformancePolicy {
  if (object(value) && !Object.hasOwn(value, 'moderationMode')) contractError();
  const policy = parsePerformancePolicy(value);
  if (!policy) protocolError();
  return policy;
}

function parseReceipt(value: unknown): PostModerationReceipt | FlagPostReceipt {
  if (object(value) && !Object.hasOwn(value, 'contractVersion')) contractError();
  const receipt = parsePostModerationReceipt(value) ?? parseFlagPostReceipt(value);
  if (!receipt) protocolError();
  return receipt;
}

export function parseModerationCommand(action: ModerationAction, payload: unknown): ModerationCommand {
  const input = action === 'posts:approve' ? parseApprovePostCommand(payload)
    : action === 'posts:reject' ? parseRejectPostCommand(payload)
      : action === 'posts:flag' ? parseFlagPostCommand(payload)
        : action === 'posts:hide' ? parseHidePostCommand(payload)
          : action === 'posts:restore' ? parseRestorePostCommand(payload) : null;
  if (!input) throw new AdminApiError(400, 'validation_failed', VALIDATION_FAILED);
  return input;
}

export function confirmModerationReceipt(value: unknown, postId: string, action: ModerationAction, command: ModerationCommand) {
  const input = parseModerationCommand(action, command);
  const receipt = parseReceipt(value);
  if (receipt.postId !== postId || receipt.action !== action || receipt.contentRevision !== input.targetContentRevision
    || receipt.stateRevision !== input.expectedStateRevision + 1) protocolError();
  return receipt;
}

export function abortable<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason); };
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      operation().then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
    } catch (error) { cleanup(); reject(error); }
  });
}
