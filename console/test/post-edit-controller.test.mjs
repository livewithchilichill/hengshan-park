import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewController } from '@lwcc/console-sdk';
import { createPostEditController } from '../src/post-edit-controller.ts';

const input = {
  item: {
    postId: 'post-1',
    stateRevision: 7,
    current: { revision: 2, reviewState: 'pending_review' },
  },
  action: 'approve',
  reason: 'Reviewed evidence',
};
const receipt = Object.freeze({
  operationId: 'operation-1',
  postId: 'post-1',
  action: 'posts:approve',
  replayed: false,
});
const apiError = (statusCode, code, extra = {}) => Object.assign(
  new Error('raw transport detail must not escape'),
  { statusCode, code, requestId: 'request-1', ...extra },
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup() {
  let sequence = 0;
  const calls = [];
  const transport = {
    async prepare(value) {
      calls.push(['prepare', value]);
      return Object.freeze({
        handle: `handle-${++sequence}`,
        key: `key-${sequence}`,
        item: value.item,
        action: value.action,
        command: Object.freeze({
          targetContentRevision: value.item.current.revision,
          expectedStateRevision: value.item.stateRevision,
          reason: value.reason,
        }),
      });
    },
    async readiness(operation) {
      calls.push(['readiness', operation]);
      return { available: true, reason: null };
    },
    async challenge(operation) {
      calls.push(['challenge', operation]);
      return { expiresAt: 5_000, verified: false };
    },
    async verify(operation, password) {
      calls.push(['verify', operation, password]);
      return { expiresAt: 5_000, verified: true };
    },
    async final(operation, dispatch) {
      calls.push(['final', operation]);
      dispatch();
      return receipt;
    },
    clear() {
      calls.push(['clear']);
    },
  };
  const base = createReviewController(transport, { now: () => 1_000 });
  const controller = createPostEditController(base);
  return {
    base,
    controller,
    transport,
    calls,
    count(name) {
      return calls.filter(call => call[0] === name).length;
    },
    async verified(value = input) {
      await controller.begin(value);
      await controller.verifyPassword('  password-1234  ');
      return controller.getSnapshot().operation;
    },
  };
}

test('snapshot is stable, receipt is recorded before subscribers and a real lookup is always delegated', async () => {
  const s = setup();
  const initial = s.controller.getSnapshot();
  assert.equal(initial, s.controller.getSnapshot());
  assert.equal(initial.historicalReceipt, null);
  assert.deepEqual(initial.lookup, { phase: 'idle', error: null });

  const observed = [];
  s.controller.subscribe(() => observed.push(s.controller.getSnapshot()));
  const operation = await s.verified();
  assert.equal((await s.controller.execute(operation.handle)).operationId, 'operation-1');

  const success = s.controller.getSnapshot();
  assert.equal(success.historicalReceipt, receipt);
  assert.deepEqual(success.lookup, { phase: 'idle', error: null });
  assert.equal(success, s.controller.getSnapshot());
  assert.equal(Object.isFrozen(success), true);
  assert.ok(observed.some(snapshot => snapshot.stage === 'success'
    && snapshot.historicalReceipt === receipt));

  s.transport.final = async (current, dispatch) => {
    s.calls.push(['final', current]);
    dispatch();
    return { ...receipt, replayed: true };
  };
  const confirmed = await s.controller.execute(operation.handle);
  assert.equal(confirmed.replayed, true);
  assert.equal(s.controller.getSnapshot().historicalReceipt, confirmed);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'confirmed', error: null });
  assert.equal(s.count('final'), 2);
});

test('failed operation lookup preserves historical receipt, exposes an independent error and refuses replacement begin', async () => {
  const s = setup();
  const operation = await s.verified();
  await s.controller.execute(operation.handle);

  s.transport.final = async current => {
    s.calls.push(['final', current]);
    throw apiError(503, 'service_unavailable', { privateEpoch: 4 });
  };
  await assert.rejects(s.controller.execute(operation.handle), { code: 'service_unavailable' });

  const failed = s.controller.getSnapshot();
  assert.equal(failed.stage, 'unknown');
  assert.equal(failed.operation, operation);
  assert.equal(failed.historicalReceipt, receipt);
  assert.equal(failed.lookup.phase, 'failed');
  assert.equal(failed.lookup.error.code, 'service_unavailable');
  assert.equal(failed.lookup.error.requestId, 'request-1');
  assert.equal(JSON.stringify(failed.lookup).includes('raw transport detail'), false);

  await s.controller.begin({ ...input, reason: 'Must not replace unknown operation' });
  assert.equal(s.controller.getSnapshot(), failed);
  assert.equal(s.count('prepare'), 1);
  assert.equal(s.count('final'), 2);
});

test('actual begin clears history while base operation clear and trusted identity revocation clear all wrapper state', async () => {
  const s = setup();
  let operation = await s.verified();
  await s.controller.execute(operation.handle);
  assert.equal(s.controller.getSnapshot().historicalReceipt, receipt);

  operation = await s.verified({ ...input, reason: 'New reviewed command' });
  assert.equal(s.controller.getSnapshot().historicalReceipt, null);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'idle', error: null });
  assert.equal(s.count('prepare'), 2);

  await s.controller.execute(operation.handle);
  s.base.clear();
  assert.equal(s.controller.getSnapshot().historicalReceipt, null);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'idle', error: null });
  assert.equal(s.controller.getSnapshot().operation, null);

  operation = await s.verified({ ...input, reason: 'Identity-bound command' });
  await s.controller.execute(operation.handle);
  s.transport.final = async current => {
    s.calls.push(['final', current]);
    throw apiError(401, 'unauthenticated', { privateEpoch: 9 });
  };
  await assert.rejects(s.controller.execute(operation.handle), { code: 'unauthenticated' });
  assert.equal(s.controller.getSnapshot().operation, null);
  assert.equal(s.controller.getSnapshot().historicalReceipt, null);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'idle', error: null });
});

test('late operation lookup cannot overwrite a cleared and newly begun operation', async () => {
  const s = setup();
  const oldOperation = await s.verified();
  await s.controller.execute(oldOperation.handle);
  const waiting = deferred();
  s.transport.final = async current => {
    s.calls.push(['final', current]);
    return waiting.promise;
  };
  const oldLookup = s.controller.execute(oldOperation.handle);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'checking', error: null });

  s.controller.clear();
  const newOperation = await s.verified({ ...input, reason: 'New actor operation' });
  assert.notEqual(newOperation.handle, oldOperation.handle);
  const newer = s.controller.getSnapshot();
  waiting.resolve({ ...receipt, operationId: 'late-operation' });
  await assert.rejects(oldLookup, error => ['cancelled', 'session_changed'].includes(error.code));

  assert.equal(s.controller.getSnapshot(), newer);
  assert.equal(s.controller.getSnapshot().historicalReceipt, null);
  assert.deepEqual(s.controller.getSnapshot().lookup, { phase: 'idle', error: null });
});
