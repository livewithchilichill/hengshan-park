import { createReviewController } from '@lwcc/console-sdk';
import type { ReviewController } from '@lwcc/console-sdk';
import type {
  MotionQuotaCommandInput,
  MotionQuotaReceipt,
  MotionQuotaTransport,
  PreparedMotionQuotaCommand,
} from './motion-quota-transport.ts';

// Five-stage step-up lifecycle (prepare -> readiness -> challenge -> password verify ->
// final) shared with every other admin command vertical; no secret channel exists on this
// card, so the controller snapshot retains the input verbatim.
export type MotionQuotaController =
  ReviewController<MotionQuotaCommandInput, PreparedMotionQuotaCommand, MotionQuotaReceipt>;

export function createMotionQuotaController(
  transport: MotionQuotaTransport,
  options: { now?: () => number } = {},
): MotionQuotaController {
  return createReviewController<MotionQuotaCommandInput, PreparedMotionQuotaCommand, MotionQuotaReceipt>(
    transport,
    options,
  );
}
