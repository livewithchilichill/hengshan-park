import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import {
  MOTION_ENDPOINTS,
  MOTION_SCHEMA_VERSION,
  MOTION_VERSION_HEADER,
  parseMotionCreditGrantCommand,
  parseMotionCreditGrantReceipt,
  parseMotionCreditsResponse,
  parseMotionPolicyReceipt,
  parseMotionPolicyResponse,
  parseMotionPolicyUpdateCommand,
} from '@lwcc/contracts/motion-v2';
import type {
  MotionCreditGrantCommand,
  MotionCreditGrantReceipt,
  MotionPolicyReceipt,
  MotionPolicyUpdateCommand,
} from '@lwcc/contracts/motion-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import { MOTION_CREDIT_GRANT_ACTION, MOTION_POLICY_UPDATE_ACTION } from './motion-actions.ts';
import { createPrivateCommandTransport, privateHeaders } from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


// S5-QUOTA-01 policy update input. `nativeVideoEnabled` is permanently locked to false
// (contract §1.3: CHECK constraint + 422 NATIVE_VIDEO_DISABLED): the field is present so
// a UI caller can only ever send the locked value, and anything else is rejected here
// before a command can exist.
export type MotionQuotaCommandInput =
  | {
    channel: 'policy';
    expectedRevision: number;
    weeklyAttachmentLimit: number;
    maxActiveAttempts: number;
    reason: string;
    nativeVideoEnabled?: false;
  }
  | { channel: 'credit'; userDid: string; deltaCredits: number; reason: string; weekKey?: string | null };

export type PreparedMotionQuotaCommand =
  | {
    readonly handle: string;
    readonly key: string;
    readonly channel: 'policy';
    readonly expectedRevision: number;
    readonly command: MotionPolicyUpdateCommand;
  }
  | {
    readonly handle: string;
    readonly key: string;
    readonly channel: 'credit';
    readonly userDid: string;
    readonly weekKey: string | null;
    readonly command: MotionCreditGrantCommand;
  };

export type MotionQuotaReceipt = MotionPolicyReceipt | MotionCreditGrantReceipt;

export interface MotionCreditsQuery {
  userDid?: string | null;
  weekKey?: string | null;
}

const USER_DID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/;
const WEEK_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function fail(code: 'validation_failed' | 'forbidden', statusCode = 409): never {
  throw new AdminApiError(statusCode, code, 'Motion quota command rejected.');
}

function invalid(message = 'Invalid motion quota response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

// Mirror of the frozen motion-v2 weekKey validator: YYYY-MM-DD and a real Monday.
export function isValidMotionWeekKey(value: unknown): value is string {
  if (typeof value !== 'string' || !WEEK_KEY_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value) && parsed.getUTCDay() === 1;
}

export function motionPolicyPath(): string {
  return MOTION_ENDPOINTS.adminPolicy;
}

export function motionCreditsPath(query: MotionCreditsQuery): string {
  const params = new URLSearchParams();
  const userDid = query.userDid ?? null;
  if (userDid !== null) {
    if (typeof userDid !== 'string' || !USER_DID_PATTERN.test(userDid)) {
      throw new AdminApiError(400, 'validation_failed', 'Invalid userDid filter.');
    }
    params.set('userDid', userDid);
  }
  const weekKey = query.weekKey ?? null;
  if (weekKey !== null) {
    if (!isValidMotionWeekKey(weekKey)) {
      throw new AdminApiError(400, 'validation_failed', 'Invalid weekKey filter.');
    }
    params.set('weekKey', weekKey);
  }
  const queryString = params.toString();
  return `${MOTION_ENDPOINTS.adminCredits}${queryString ? `?${queryString}` : ''}`;
}

function motionHeaders(context: CommandSessionContext): Record<string, string> {
  return { ...privateHeaders(context), [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION };
}

function parseMotionReceipt(value: unknown, prepared: PreparedMotionQuotaCommand): MotionQuotaReceipt {
  if (prepared.channel === 'policy') {
    const parsed = parseMotionPolicyReceipt(value);
    // CAS semantics: an accepted update (fresh or replayed) lands on expectedRevision + 1.
    if (!parsed || parsed.action !== 'motion:policy:update'
      || parsed.policy.revision !== prepared.expectedRevision + 1) invalid();
    return parsed;
  }
  const parsed = parseMotionCreditGrantReceipt(value);
  if (!parsed || parsed.action !== 'motion:credit:grant'
    || parsed.credit.userDid !== prepared.command.userDid
    || parsed.credit.delta !== prepared.command.deltaCredits
    || (prepared.command.weekKey !== undefined && parsed.credit.weekKey !== prepared.command.weekKey)) invalid();
  return parsed;
}

export function createMotionQuotaTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  const base = createPrivateCommandTransport<MotionQuotaCommandInput, PreparedMotionQuotaCommand, MotionQuotaReceipt>(
    client,
    session,
    {
      async prepare(input, context) {
        if (input.channel === 'policy') {
          if (!canAccess(context.identity, 'motion-quota', MOTION_POLICY_UPDATE_ACTION)) fail('forbidden', 403);
          // Permanently locked cap (contract §1.3): enabling native video is refused at the
          // UI boundary and again here before any command or step-up intent exists.
          if (input.nativeVideoEnabled !== undefined && input.nativeVideoEnabled !== false) {
            fail('validation_failed', 400);
          }
          if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
            || !Number.isSafeInteger(input.weeklyAttachmentLimit) || input.weeklyAttachmentLimit < 1
            || input.weeklyAttachmentLimit > 100
            || !Number.isSafeInteger(input.maxActiveAttempts) || input.maxActiveAttempts < 1
            || input.maxActiveAttempts > 10) {
            fail('validation_failed', 400);
          }
          const command = parseMotionPolicyUpdateCommand({
            contractVersion: COMMUNITY_CONTRACT_VERSION,
            schemaVersion: MOTION_SCHEMA_VERSION,
            expectedRevision: input.expectedRevision,
            weeklyAttachmentLimit: input.weeklyAttachmentLimit,
            maxActiveAttempts: input.maxActiveAttempts,
            nativeVideoEnabled: false,
            reason: input.reason,
          });
          if (!command) fail('validation_failed', 400);
          const intent = parseStepUpChallengeInput({
            contractVersion: COMMUNITY_CONTRACT_VERSION,
            action: 'motion:policy:update',
            resource: { kind: 'motion_policy', id: 'global' },
            command,
          });
          if (!intent) fail('validation_failed', 400);
          return {
            data: {
              channel: 'policy', expectedRevision: input.expectedRevision, command,
            },
            intent,
          };
        }
        if (!canAccess(context.identity, 'motion-quota', MOTION_CREDIT_GRANT_ACTION)) fail('forbidden', 403);
        if (typeof input.userDid !== 'string' || !USER_DID_PATTERN.test(input.userDid)
          || !Number.isSafeInteger(input.deltaCredits) || input.deltaCredits < 1 || input.deltaCredits > 100) {
          fail('validation_failed', 400);
        }
        const weekKey = typeof input.weekKey === 'string' ? input.weekKey : null;
        if (weekKey !== null && !isValidMotionWeekKey(weekKey)) fail('validation_failed', 400);
        const command = parseMotionCreditGrantCommand({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          userDid: input.userDid,
          deltaCredits: input.deltaCredits,
          reason: input.reason,
          ...(weekKey !== null ? { weekKey } : {}),
        });
        if (!command) fail('validation_failed', 400);
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action: 'motion:credit:grant',
          resource: { kind: 'motion_credit', id: input.userDid },
          command,
        });
        if (!intent) fail('validation_failed', 400);
        return {
          data: { channel: 'credit', userDid: input.userDid, weekKey, command },
          intent,
        };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'motion-quota',
          prepared.channel === 'policy' ? MOTION_POLICY_UPDATE_ACTION : MOTION_CREDIT_GRANT_ACTION);
      },
      endpoint(prepared) {
        return prepared.channel === 'policy'
          ? { path: MOTION_ENDPOINTS.adminPolicy, method: 'PUT' }
          : { path: MOTION_ENDPOINTS.adminCredits, method: 'POST' };
      },
      finalHeaders: () => ({ [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION }),
      receipt(value, prepared) {
        return parseMotionReceipt(value, prepared);
      },
      finalResponse(status, value, prepared) {
        if (status !== 200) invalid();
        return parseMotionReceipt(value, prepared);
      },
    },
    options,
  );

  return {
    ...base,
    async readPolicy(context: CommandSessionContext) {
      if (!canAccess(context.identity, 'motion-quota', 'list')) {
        throw new AdminApiError(403, 'forbidden', 'Motion quota policy read denied.');
      }
      const response = await abortable(
        () => client.requestWithStatus(motionPolicyPath(), {
          headers: motionHeaders(context), signal: context.signal,
        }),
        context.signal,
      );
      context.assertCurrent();
      if (response.status !== 200) invalid('Invalid motion policy response status.');
      const parsed = parseMotionPolicyResponse(response.body);
      if (!parsed) invalid('Invalid motion policy response.');
      return parsed;
    },
    async readCredits(context: CommandSessionContext, query: MotionCreditsQuery) {
      if (!canAccess(context.identity, 'motion-quota', 'list')) {
        throw new AdminApiError(403, 'forbidden', 'Motion credits read denied.');
      }
      const path = motionCreditsPath(query);
      const response = await abortable(
        () => client.requestWithStatus(path, {
          headers: motionHeaders(context), signal: context.signal,
        }),
        context.signal,
      );
      context.assertCurrent();
      if (response.status !== 200) invalid('Invalid motion credits response status.');
      const parsed = parseMotionCreditsResponse(response.body);
      if (!parsed) invalid('Invalid motion credits response.');
      return parsed;
    },
  };
}

export type MotionQuotaTransport = ReturnType<typeof createMotionQuotaTransport>;
