-- Phase D-2 clean community baseline migration for D1.
-- Source of truth: others/edge-gateway/migrations/0001..0040 final state.
-- Ownership manifest: others/docs/publication/d1-domain-split-manifest.json.
-- Target database: COMMUNITY_DB (hengshan-park).
-- Clean baseline only: no superseded historical objects, no cross-domain tables/FKs/triggers/views.

-- Tables
CREATE TABLE admin_audit_logs (
  audit_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(audit_id) BETWEEN 1 AND 128
      AND substr(audit_id,1,1) GLOB '[A-Za-z0-9]'
      AND audit_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('admin')),
  action TEXT NOT NULL CHECK(action IN ('media:retry','media:reconcile')),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('media_task','system')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0)
);
CREATE TABLE community_admin_audit (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES community_admin_operations(operation_id),
  actor_id TEXT NOT NULL, action TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason)>0),
  authz_revision INTEGER NOT NULL CHECK(typeof(authz_revision)='integer' AND authz_revision BETWEEN 1 AND 9007199254740991),
  applied_at_ms INTEGER NOT NULL CHECK(typeof(applied_at_ms)='integer' AND applied_at_ms>=0)
);
CREATE TABLE community_admin_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL, idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  action TEXT NOT NULL CHECK(action IN ('users:ban','users:unban','grants:manage','grants:replace','performance:manage','moderation:configure')),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('user','performance','system')), target_id TEXT NOT NULL,
  command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  accepted_at_ms INTEGER NOT NULL CHECK(typeof(accepted_at_ms)='integer' AND accepted_at_ms>=0),
  UNIQUE(actor_id,idempotency_key),
  CHECK((action IN ('users:ban','users:unban','grants:manage','grants:replace') AND target_kind='user')
    OR (action='performance:manage' AND target_kind='performance') OR (action='moderation:configure' AND target_kind='system'))
);
CREATE TABLE community_appeal_admin_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL CHECK(typeof(iam_revision)='integer' AND iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(typeof(authz_revision)='integer' AND authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  action TEXT NOT NULL CHECK(action IN ('appeals:triage','appeals:review','appeals:resolve')),
  appeal_id TEXT NOT NULL REFERENCES community_appeals(appeal_id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK(decision IN ('start_review','uphold','dismiss')),
  expected_content_revision INTEGER NOT NULL CHECK(typeof(expected_content_revision)='integer' AND expected_content_revision>=1),
  expected_state_revision INTEGER NOT NULL CHECK(typeof(expected_state_revision)='integer' AND expected_state_revision>=expected_content_revision),
  target_expected_content_revision INTEGER CHECK(target_expected_content_revision IS NULL OR (typeof(target_expected_content_revision)='integer' AND target_expected_content_revision>=1)),
  target_expected_state_revision INTEGER CHECK(target_expected_state_revision IS NULL OR (typeof(target_expected_state_revision)='integer' AND target_expected_state_revision>=target_expected_content_revision)),
  expected_policy_revision INTEGER CHECK(expected_policy_revision IS NULL OR (typeof(expected_policy_revision)='integer' AND expected_policy_revision>=1)),
  expected_global_revision INTEGER CHECK(expected_global_revision IS NULL OR (typeof(expected_global_revision)='integer' AND expected_global_revision>=1)),
  note TEXT CHECK(note IS NULL OR (typeof(note)='text' AND length(note) BETWEEN 1 AND 500 AND instr(note,char(0))=0)),
  reason TEXT CHECK(reason IS NULL OR (typeof(reason)='text' AND length(reason) BETWEEN 1 AND 500 AND instr(reason,char(0))=0)),
  created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  UNIQUE(actor_id,idempotency_key),
  CHECK(applied<>0 OR receipt_json IS NULL),
  CHECK((action='appeals:triage' AND decision='start_review' AND reason IS NULL
      AND target_expected_content_revision IS NULL AND target_expected_state_revision IS NULL
      AND expected_policy_revision IS NULL AND expected_global_revision IS NULL)
    OR (action='appeals:review' AND decision='dismiss' AND note IS NULL AND reason IS NOT NULL
      AND target_expected_content_revision IS NULL AND target_expected_state_revision IS NULL
      AND expected_policy_revision IS NULL AND expected_global_revision IS NULL)
    OR (action='appeals:review' AND decision='uphold' AND note IS NULL AND reason IS NOT NULL
      AND target_expected_content_revision IS NOT NULL AND target_expected_state_revision IS NOT NULL
      AND expected_policy_revision IS NOT NULL AND expected_global_revision IS NOT NULL)
    OR (action='appeals:resolve' AND decision='dismiss' AND note IS NULL AND reason IS NOT NULL
      AND target_expected_content_revision IS NULL AND target_expected_state_revision IS NULL
      AND expected_policy_revision IS NULL AND expected_global_revision IS NULL)
    OR (action='appeals:resolve' AND decision='uphold' AND note IS NULL AND reason IS NOT NULL
      AND target_expected_content_revision IS NOT NULL AND target_expected_state_revision IS NOT NULL
      AND expected_policy_revision IS NULL AND expected_global_revision IS NULL))
);
CREATE TABLE community_appeal_audit (
  operation_id TEXT PRIMARY KEY NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('appeal_admin','post_restore','post_edit_restore','comment_restore')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('appeals:triage','appeals:review','appeals:resolve','posts:restore','comments:restore')),
  appeal_id TEXT NOT NULL REFERENCES community_appeals(appeal_id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK(decision IN ('start_review','uphold','dismiss')),
  state TEXT NOT NULL CHECK(state IN ('under_review','upheld','dismissed')),
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  state_revision INTEGER NOT NULL CHECK(state_revision>=content_revision),
  note TEXT,
  reason TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0)
);
CREATE TABLE community_appeal_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_display_name TEXT NOT NULL CHECK(length(actor_display_name) BETWEEN 1 AND 128),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL CHECK(typeof(iam_revision)='integer' AND iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(typeof(authz_revision)='integer' AND authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  appeal_id TEXT NOT NULL
    CHECK(length(appeal_id) BETWEEN 8 AND 128
      AND substr(appeal_id,1,1) GLOB '[A-Za-z0-9]'
      AND appeal_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('post','comment')),
  target_id TEXT NOT NULL
    CHECK(length(target_id) BETWEEN 1 AND 128
      AND substr(target_id,1,1) GLOB '[A-Za-z0-9]'
      AND target_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  decision_kind TEXT NOT NULL CHECK(decision_kind IN ('rejected','hidden')),
  decision_content_revision INTEGER NOT NULL
    CHECK(typeof(decision_content_revision)='integer' AND decision_content_revision>=1),
  decision_state_revision INTEGER NOT NULL
    CHECK(typeof(decision_state_revision)='integer' AND decision_state_revision>=decision_content_revision),
  decision_at_ms INTEGER NOT NULL
    CHECK(typeof(decision_at_ms)='integer' AND decision_at_ms>=0),
  reason TEXT NOT NULL
    CHECK(reason IN ('misapplied_policy','context_misunderstood','factual_error','technical_issue','other')),
  explanation TEXT NOT NULL
    CHECK(typeof(explanation)='text' AND length(explanation) BETWEEN 1 AND 500 AND instr(explanation,char(0))=0),
  expected_rate_policy_revision INTEGER NOT NULL
    CHECK(typeof(expected_rate_policy_revision)='integer' AND expected_rate_policy_revision>=1),
  rate_policy_revision INTEGER NOT NULL
    CHECK(typeof(rate_policy_revision)='integer' AND rate_policy_revision>=1),
  rate_limit INTEGER NOT NULL CHECK(typeof(rate_limit)='integer' AND rate_limit BETWEEN 1 AND 1000),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  UNIQUE(actor_id,idempotency_key),
  CHECK(applied<>0 OR receipt_json IS NULL)
);
CREATE TABLE community_appeal_rate_policies (
  revision INTEGER PRIMARY KEY NOT NULL
    CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  window_seconds INTEGER NOT NULL CHECK(window_seconds=60),
  submit_limit INTEGER NOT NULL
    CHECK(typeof(submit_limit)='integer' AND submit_limit BETWEEN 1 AND 1000),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999)
);
CREATE TABLE community_appeal_rate_windows (
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  window_start_ms INTEGER NOT NULL
    CHECK(typeof(window_start_ms)='integer'
      AND window_start_ms BETWEEN 0 AND 253402300799999
      AND window_start_ms%60000=0),
  used_count INTEGER NOT NULL
    CHECK(typeof(used_count)='integer' AND used_count BETWEEN 1 AND 1000),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN window_start_ms AND 253402300799999)
);
CREATE TABLE community_appeal_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.appeals.v1')
);
CREATE TABLE community_appeals (
  appeal_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(appeal_id) BETWEEN 8 AND 128
      AND substr(appeal_id,1,1) GLOB '[A-Za-z0-9]'
      AND appeal_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('post','comment')),
  target_id TEXT NOT NULL
    CHECK(length(target_id) BETWEEN 1 AND 128
      AND substr(target_id,1,1) GLOB '[A-Za-z0-9]'
      AND target_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  appellant_id TEXT NOT NULL
    CHECK(length(appellant_id) BETWEEN 1 AND 128
      AND substr(appellant_id,1,1) GLOB '[A-Za-z0-9]'
      AND appellant_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  decision_kind TEXT NOT NULL CHECK(decision_kind IN ('rejected','hidden')),
  decision_content_revision INTEGER NOT NULL
    CHECK(typeof(decision_content_revision)='integer' AND decision_content_revision BETWEEN 1 AND 9007199254740991),
  decision_state_revision INTEGER NOT NULL
    CHECK(typeof(decision_state_revision)='integer'
      AND decision_state_revision BETWEEN decision_content_revision AND 9007199254740991),
  decision_at_ms INTEGER NOT NULL
    CHECK(typeof(decision_at_ms)='integer' AND decision_at_ms BETWEEN 0 AND 253402300799999),
  reason TEXT NOT NULL
    CHECK(reason IN ('misapplied_policy','context_misunderstood','factual_error','technical_issue','other')),
  explanation TEXT NOT NULL
    CHECK(typeof(explanation)='text' AND length(explanation) BETWEEN 1 AND 500 AND instr(explanation,char(0))=0),
  state TEXT NOT NULL CHECK(state IN ('submitted','under_review','upheld','dismissed')),
  decision TEXT CHECK(
    (state IN ('submitted','under_review') AND decision IS NULL)
    OR (state='upheld' AND decision='uphold')
    OR (state='dismissed' AND decision='dismiss')
  ),
  content_revision INTEGER NOT NULL
    CHECK(typeof(content_revision)='integer' AND content_revision BETWEEN 1 AND 9007199254740991),
  state_revision INTEGER NOT NULL
    CHECK(typeof(state_revision)='integer' AND state_revision BETWEEN content_revision AND 9007199254740991),
  resolution_note TEXT
    CHECK(resolution_note IS NULL OR (typeof(resolution_note)='text'
      AND length(resolution_note) BETWEEN 1 AND 500 AND instr(resolution_note,char(0))=0)),
  disposition_ref TEXT
    CHECK(disposition_ref IS NULL OR (length(disposition_ref) BETWEEN 8 AND 128
      AND substr(disposition_ref,1,1) GLOB '[A-Za-z0-9]'
      AND disposition_ref NOT GLOB '*[^A-Za-z0-9:_-]*')),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms BETWEEN created_at_ms AND 253402300799999),
  decided_at_ms INTEGER
    CHECK((state IN ('submitted','under_review') AND decided_at_ms IS NULL)
      OR (state IN ('upheld','dismissed') AND typeof(decided_at_ms)='integer'
        AND decided_at_ms BETWEEN created_at_ms AND updated_at_ms)),
  deadline_at_ms INTEGER NOT NULL
    CHECK(typeof(deadline_at_ms)='integer' AND deadline_at_ms>=created_at_ms),
  CHECK((target_kind='post' AND target_id=post_id) OR target_kind='comment')
);
CREATE TABLE community_batch_child_evidence (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES community_moderation_operations(operation_id) DEFERRABLE INITIALLY DEFERRED,
  parent_id TEXT NOT NULL, ordinal INTEGER NOT NULL, fence INTEGER NOT NULL, token TEXT NOT NULL,
  reference TEXT NOT NULL REFERENCES site_step_up_consumptions(reference),
  parent_digest TEXT NOT NULL, child_digest TEXT NOT NULL, child_manifest TEXT NOT NULL CHECK(json_valid(child_manifest)),
  created_at_ms INTEGER NOT NULL,
  UNIQUE(parent_id,ordinal),
  FOREIGN KEY(parent_id,ordinal) REFERENCES community_batch_results(parent_id,ordinal) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE community_batch_execution (
  parent_id TEXT PRIMARY KEY NOT NULL REFERENCES community_moderation_batches(operation_id),
  fence INTEGER NOT NULL CHECK(fence>=0), token TEXT,
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>=0), updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>=0),
  CHECK((token IS NULL AND expires_at_ms=0) OR (length(token)>=16 AND expires_at_ms>updated_at_ms))
);
CREATE TABLE community_batch_execution_schema (
  version INTEGER PRIMARY KEY CHECK(version=1), name TEXT NOT NULL CHECK(name='lwcc.moderation.batch.execution.v1')
);
CREATE TABLE community_batch_final (
  parent_id TEXT PRIMARY KEY NOT NULL REFERENCES community_moderation_batches(operation_id),
  fence INTEGER NOT NULL, token TEXT NOT NULL, receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  completed_at_ms INTEGER NOT NULL CHECK(completed_at_ms>=0)
);
CREATE TABLE community_batch_items (
  parent_id TEXT NOT NULL, actor_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 19), item_id TEXT NOT NULL,
  post_id TEXT NOT NULL REFERENCES posts(id), action TEXT NOT NULL CHECK(action IN ('posts:approve','posts:reject','posts:flag')),
  input_json TEXT NOT NULL CHECK(json_valid(input_json)),
  child_key TEXT NOT NULL CHECK(length(child_key) BETWEEN 8 AND 128),
  PRIMARY KEY(parent_id,ordinal), UNIQUE(parent_id,item_id), UNIQUE(parent_id,post_id), UNIQUE(actor_id,child_key),
  FOREIGN KEY(parent_id,actor_id) REFERENCES community_moderation_batches(operation_id,actor_id)
);
CREATE TABLE community_batch_lease_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.moderation.batch.lease-clock.v1')
);
CREATE TABLE community_batch_results (
  parent_id TEXT NOT NULL, ordinal INTEGER NOT NULL, fence INTEGER NOT NULL, token TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  child_operation_id TEXT UNIQUE REFERENCES community_moderation_operations(operation_id),
  recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>=0),
  PRIMARY KEY(parent_id,ordinal), FOREIGN KEY(parent_id,ordinal) REFERENCES community_batch_items(parent_id,ordinal)
);
CREATE TABLE community_batch_schema (
  version INTEGER PRIMARY KEY CHECK(version=1), name TEXT NOT NULL CHECK(name='lwcc.moderation.batch.foundation.v1')
);
CREATE TABLE community_comment_flags (
  flag_id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT NOT NULL UNIQUE REFERENCES community_comment_moderation_operations(operation_id),
  comment_id TEXT NOT NULL REFERENCES community_comments(id),
  post_id TEXT NOT NULL REFERENCES posts(id),
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0)
);
CREATE TABLE "community_comment_holds" (
  comment_id TEXT PRIMARY KEY NOT NULL REFERENCES community_comments(id) ON DELETE RESTRICT,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  hold_kind TEXT NOT NULL CHECK(hold_kind IN ('hidden_root_suppression','staff_hide_hold')),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999)
, held_public_revision INTEGER
  CHECK(held_public_revision IS NULL OR (typeof(held_public_revision)='integer'
    AND held_public_revision>=1)));
CREATE TABLE community_comment_moderation_audit (
  operation_id TEXT PRIMARY KEY REFERENCES community_comment_moderation_operations(operation_id),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('comments:approve','comments:reject','comments:flag','comments:hide','comments:restore')),
  comment_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  state_revision INTEGER NOT NULL CHECK(state_revision>=1),
  reason TEXT,
  feedback TEXT,
  disposition_ref TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0)
);
CREATE TABLE community_comment_moderation_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL CHECK(typeof(iam_revision)='integer' AND iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(typeof(authz_revision)='integer' AND authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  action TEXT NOT NULL CHECK(action IN ('comments:approve','comments:reject','comments:flag','comments:hide','comments:restore')),
  comment_id TEXT NOT NULL REFERENCES community_comments(id)
    CHECK(length(comment_id) BETWEEN 8 AND 128
      AND substr(comment_id,1,1) GLOB '[A-Za-z0-9]'
      AND comment_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  post_id TEXT NOT NULL REFERENCES posts(id),
  thread_root_id TEXT,
  expected_content_revision INTEGER NOT NULL
    CHECK(typeof(expected_content_revision)='integer' AND expected_content_revision>=1),
  expected_state_revision INTEGER NOT NULL
    CHECK(typeof(expected_state_revision)='integer' AND expected_state_revision>=1),
  feedback TEXT CHECK(feedback IS NULL OR (typeof(feedback)='text' AND length(feedback) BETWEEN 1 AND 500
    AND instr(feedback,char(0))=0)),
  reason TEXT CHECK(reason IS NULL OR (typeof(reason)='text' AND length(reason) BETWEEN 1 AND 500
    AND instr(reason,char(0))=0)),
  disposition_ref TEXT
    CHECK(disposition_ref IS NULL OR (length(disposition_ref) BETWEEN 8 AND 128
      AND substr(disposition_ref,1,1) GLOB '[A-Za-z0-9]'
      AND disposition_ref NOT GLOB '*[^A-Za-z0-9:_-]*')),
  created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>=0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  UNIQUE(actor_id,idempotency_key),
  CHECK(applied<>0 OR receipt_json IS NULL)
);
CREATE TABLE community_comment_moderation_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.comments.moderation.v1')
);
CREATE TABLE community_comment_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_display_name TEXT NOT NULL CHECK(length(actor_display_name) BETWEEN 1 AND 120),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL
    CHECK(typeof(iam_revision)='integer' AND iam_revision BETWEEN 1 AND 9007199254740991),
  authz_revision INTEGER NOT NULL
    CHECK(typeof(authz_revision)='integer' AND authz_revision BETWEEN 1 AND 9007199254740991),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL
    CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  action TEXT NOT NULL CHECK(action IN ('create_root','reply','edit','delete')),
  path_target_id TEXT NOT NULL
    CHECK(length(path_target_id) BETWEEN 1 AND 128
      AND substr(path_target_id,1,1) GLOB '[A-Za-z0-9]'
      AND path_target_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  comment_id TEXT NOT NULL
    CHECK(length(comment_id) BETWEEN 1 AND 128
      AND substr(comment_id,1,1) GLOB '[A-Za-z0-9]'
      AND comment_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  post_id TEXT NOT NULL
    CHECK(length(post_id) BETWEEN 1 AND 128
      AND substr(post_id,1,1) GLOB '[A-Za-z0-9]'
      AND post_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  thread_root_id TEXT
    CHECK(thread_root_id IS NULL OR (length(thread_root_id) BETWEEN 1 AND 128
      AND substr(thread_root_id,1,1) GLOB '[A-Za-z0-9]'
      AND thread_root_id NOT GLOB '*[^A-Za-z0-9:_-]*')),
  reply_target_id TEXT
    CHECK(reply_target_id IS NULL OR (length(reply_target_id) BETWEEN 1 AND 128
      AND substr(reply_target_id,1,1) GLOB '[A-Za-z0-9]'
      AND reply_target_id NOT GLOB '*[^A-Za-z0-9:_-]*')),
  body TEXT
    CHECK(body IS NULL OR (typeof(body)='text' AND length(body) BETWEEN 1 AND 2000
      AND length(trim(body))>0 AND instr(body,char(0))=0)),
  expected_content_revision INTEGER
    CHECK(expected_content_revision IS NULL
      OR (typeof(expected_content_revision)='integer'
        AND expected_content_revision BETWEEN 1 AND 9007199254740990)),
  expected_state_revision INTEGER
    CHECK(expected_state_revision IS NULL
      OR (typeof(expected_state_revision)='integer'
        AND expected_state_revision BETWEEN 1 AND 9007199254740990)),
  expected_policy_revision INTEGER
    CHECK(expected_policy_revision IS NULL
      OR (typeof(expected_policy_revision)='integer' AND expected_policy_revision BETWEEN 1 AND 9007199254740991)),
  expected_global_moderation_revision INTEGER
    CHECK(expected_global_moderation_revision IS NULL
      OR (typeof(expected_global_moderation_revision)='integer'
        AND expected_global_moderation_revision BETWEEN 1 AND 9007199254740991)),
  expected_rate_policy_revision INTEGER
    CHECK(expected_rate_policy_revision IS NULL
      OR (typeof(expected_rate_policy_revision)='integer'
        AND expected_rate_policy_revision BETWEEN 1 AND 9007199254740991)),
  submitted_policy_mode TEXT
    CHECK(submitted_policy_mode IS NULL OR submitted_policy_mode IN ('pre_moderation','post_moderation')),
  submitted_policy_source TEXT
    CHECK(submitted_policy_source IS NULL OR submitted_policy_source IN ('global','performance')),
  submitted_policy_performance_revision INTEGER
    CHECK(submitted_policy_performance_revision IS NULL
      OR (typeof(submitted_policy_performance_revision)='integer'
        AND submitted_policy_performance_revision BETWEEN 1 AND 9007199254740991)),
  submitted_policy_global_revision INTEGER
    CHECK(submitted_policy_global_revision IS NULL
      OR (typeof(submitted_policy_global_revision)='integer'
        AND submitted_policy_global_revision BETWEEN 1 AND 9007199254740991)),
  rate_policy_revision INTEGER
    CHECK(rate_policy_revision IS NULL
      OR (typeof(rate_policy_revision)='integer' AND rate_policy_revision BETWEEN 1 AND 9007199254740991)),
  rate_limit INTEGER
    CHECK(rate_limit IS NULL OR (typeof(rate_limit)='integer' AND rate_limit BETWEEN 1 AND 1000)),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer'
      AND created_at_ms BETWEEN 0 AND 253402300799999),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  CHECK((action='create_root' AND path_target_id=post_id
      AND thread_root_id IS NULL AND reply_target_id IS NULL AND body IS NOT NULL
      AND expected_content_revision IS NULL AND expected_state_revision IS NULL)
    OR (action='reply' AND thread_root_id=path_target_id AND body IS NOT NULL
      AND reply_target_id IS NOT comment_id AND reply_target_id IS NOT thread_root_id
      AND expected_content_revision IS NULL AND expected_state_revision IS NULL)
    OR (action='edit' AND comment_id=path_target_id AND body IS NOT NULL
      AND expected_content_revision IS NOT NULL AND expected_state_revision IS NOT NULL
      AND expected_state_revision>=expected_content_revision)
    OR (action='delete' AND comment_id=path_target_id AND body IS NULL
      AND expected_content_revision IS NOT NULL AND expected_state_revision IS NOT NULL
      AND expected_state_revision>=expected_content_revision)),
  CHECK((action='delete' AND expected_policy_revision IS NULL
      AND expected_global_moderation_revision IS NULL
      AND expected_rate_policy_revision IS NULL
      AND submitted_policy_mode IS NULL AND submitted_policy_source IS NULL
      AND submitted_policy_performance_revision IS NULL
      AND submitted_policy_global_revision IS NULL
      AND rate_policy_revision IS NULL AND rate_limit IS NULL)
    OR (action<>'delete' AND expected_policy_revision IS NOT NULL
      AND expected_global_moderation_revision IS NOT NULL
      AND expected_rate_policy_revision IS NOT NULL
      AND submitted_policy_mode IS NOT NULL AND submitted_policy_source IS NOT NULL
      AND submitted_policy_performance_revision=expected_policy_revision
      AND submitted_policy_global_revision=expected_global_moderation_revision
      AND rate_policy_revision=expected_rate_policy_revision
      AND rate_limit IS NOT NULL)),
  CHECK(applied<>0 OR receipt_json IS NULL)
);
CREATE TABLE community_comment_rate_policies (
  revision INTEGER PRIMARY KEY NOT NULL
    CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  window_seconds INTEGER NOT NULL CHECK(window_seconds=60),
  create_root_limit INTEGER NOT NULL
    CHECK(typeof(create_root_limit)='integer' AND create_root_limit BETWEEN 1 AND 1000),
  reply_limit INTEGER NOT NULL
    CHECK(typeof(reply_limit)='integer' AND reply_limit BETWEEN 1 AND 1000),
  edit_limit INTEGER NOT NULL
    CHECK(typeof(edit_limit)='integer' AND edit_limit BETWEEN 1 AND 1000),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999)
);
CREATE TABLE community_comment_rate_windows (
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  action TEXT NOT NULL CHECK(action IN ('create_root','reply','edit')),
  window_start_ms INTEGER NOT NULL
    CHECK(typeof(window_start_ms)='integer'
      AND window_start_ms BETWEEN 0 AND 253402300799999
      AND window_start_ms%60000=0),
  used_count INTEGER NOT NULL
    CHECK(typeof(used_count)='integer' AND used_count BETWEEN 1 AND 1000),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN window_start_ms AND 253402300799999)
);
CREATE TABLE community_comment_revision_reviews (
  comment_id TEXT NOT NULL REFERENCES community_comments(id) ON DELETE RESTRICT,
  content_revision INTEGER NOT NULL
    CHECK(typeof(content_revision)='integer' AND content_revision BETWEEN 1 AND 9007199254740991),
  review_state TEXT NOT NULL CHECK(review_state IN ('pending_review','approved','rejected')),
  submitted_at_ms INTEGER NOT NULL
    CHECK(typeof(submitted_at_ms)='integer'
      AND submitted_at_ms BETWEEN 0 AND 253402300799999),
  reviewed_at_ms INTEGER
    CHECK(reviewed_at_ms IS NULL OR (typeof(reviewed_at_ms)='integer'
      AND reviewed_at_ms BETWEEN submitted_at_ms AND 253402300799999)),
  author_feedback TEXT
    CHECK(author_feedback IS NULL OR (typeof(author_feedback)='text'
      AND length(author_feedback) BETWEEN 1 AND 1000)),
  submitted_policy_mode TEXT NOT NULL
    CHECK(submitted_policy_mode IN ('pre_moderation','post_moderation')),
  submitted_policy_source TEXT NOT NULL
    CHECK(submitted_policy_source IN ('global','performance')),
  submitted_policy_performance_revision INTEGER NOT NULL
    CHECK(submitted_policy_performance_revision BETWEEN 1 AND 9007199254740991),
  submitted_policy_global_revision INTEGER NOT NULL
    CHECK(submitted_policy_global_revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY(comment_id,content_revision),
  FOREIGN KEY(comment_id,content_revision)
    REFERENCES community_comment_revisions(comment_id,revision) ON DELETE RESTRICT,
  CHECK((review_state='pending_review' AND reviewed_at_ms IS NULL AND author_feedback IS NULL)
    OR (review_state='approved' AND reviewed_at_ms IS NOT NULL AND author_feedback IS NULL)
    OR (review_state='rejected' AND reviewed_at_ms IS NOT NULL))
);
CREATE TABLE community_comment_revisions (
  comment_id TEXT NOT NULL REFERENCES community_comments(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL
    CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  body TEXT NOT NULL
    CHECK(typeof(body)='text' AND length(body) BETWEEN 1 AND 2000 AND length(trim(body))>0),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer'
      AND created_at_ms BETWEEN 0 AND 253402300799999),
  PRIMARY KEY(comment_id,revision)
);
CREATE TABLE community_comment_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.comments.read.v1')
);
CREATE TABLE community_comment_states (
  comment_id TEXT PRIMARY KEY NOT NULL REFERENCES community_comments(id) ON DELETE RESTRICT,
  content_revision INTEGER NOT NULL,
  state_revision INTEGER NOT NULL
    CHECK(typeof(state_revision)='integer' AND state_revision BETWEEN 1 AND 9007199254740991),
  status TEXT NOT NULL
    CHECK(status IN ('pending_review','published','hidden','deleted')),
  public_revision INTEGER,
  first_published_at_ms INTEGER,
  deleted_at_ms INTEGER,
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN 0 AND 253402300799999),
  FOREIGN KEY(comment_id,content_revision)
    REFERENCES community_comment_revisions(comment_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(comment_id,public_revision)
    REFERENCES community_comment_revisions(comment_id,revision) ON DELETE RESTRICT,
  CHECK((status='pending_review' AND public_revision IS NULL AND first_published_at_ms IS NULL AND deleted_at_ms IS NULL)
    OR (status='published' AND public_revision IS NOT NULL AND first_published_at_ms IS NOT NULL AND deleted_at_ms IS NULL)
    OR (status='hidden' AND public_revision IS NULL AND deleted_at_ms IS NULL)
    OR (status='deleted' AND public_revision IS NULL AND first_published_at_ms IS NOT NULL AND deleted_at_ms IS NOT NULL)),
  CHECK(first_published_at_ms IS NULL OR (typeof(first_published_at_ms)='integer'
    AND first_published_at_ms BETWEEN 0 AND 253402300799999)),
  CHECK(deleted_at_ms IS NULL OR (typeof(deleted_at_ms)='integer'
    AND deleted_at_ms BETWEEN 0 AND 253402300799999)),
  CHECK(first_published_at_ms IS NULL OR first_published_at_ms<=updated_at_ms),
  CHECK(deleted_at_ms IS NULL OR (first_published_at_ms IS NOT NULL AND deleted_at_ms>=first_published_at_ms AND deleted_at_ms<=updated_at_ms)),
  CHECK(public_revision IS NULL OR public_revision<=content_revision)
);
CREATE TABLE community_comment_write_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.comments.write.v1')
);
CREATE TABLE community_comment_write_states (
  comment_id TEXT PRIMARY KEY NOT NULL REFERENCES community_comments(id) ON DELETE RESTRICT,
  author_id TEXT NOT NULL REFERENCES public_authors(id) ON DELETE RESTRICT,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  content_revision INTEGER NOT NULL
    CHECK(typeof(content_revision)='integer' AND content_revision BETWEEN 1 AND 9007199254740991),
  state_revision INTEGER NOT NULL
    CHECK(typeof(state_revision)='integer' AND state_revision BETWEEN 1 AND 9007199254740991),
  status TEXT NOT NULL CHECK(status IN ('unpublished','published','hidden','deleted')),
  review_state TEXT NOT NULL CHECK(review_state IN ('pending_review','approved','rejected')),
  public_revision INTEGER,
  publication_basis TEXT CHECK(publication_basis IN ('human_approved','post_moderation_policy')),
  first_published_at_ms INTEGER,
  deleted_at_ms INTEGER,
  submitted_at_ms INTEGER NOT NULL,
  reviewed_at_ms INTEGER,
  author_feedback TEXT,
  submitted_policy_mode TEXT NOT NULL
    CHECK(submitted_policy_mode IN ('pre_moderation','post_moderation')),
  submitted_policy_source TEXT NOT NULL
    CHECK(submitted_policy_source IN ('global','performance')),
  submitted_policy_performance_revision INTEGER NOT NULL
    CHECK(submitted_policy_performance_revision BETWEEN 1 AND 9007199254740991),
  submitted_policy_global_revision INTEGER NOT NULL
    CHECK(submitted_policy_global_revision BETWEEN 1 AND 9007199254740991),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN 0 AND 253402300799999),
  FOREIGN KEY(comment_id,content_revision)
    REFERENCES community_comment_revisions(comment_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(comment_id,public_revision)
    REFERENCES community_comment_revisions(comment_id,revision) ON DELETE RESTRICT,
  CHECK(state_revision>=content_revision),
  CHECK(public_revision IS NULL OR public_revision<=content_revision),
  CHECK(first_published_at_ms IS NULL OR (typeof(first_published_at_ms)='integer'
    AND first_published_at_ms BETWEEN 0 AND 253402300799999)),
  CHECK(deleted_at_ms IS NULL OR (typeof(deleted_at_ms)='integer'
    AND deleted_at_ms BETWEEN 0 AND 253402300799999)),
  CHECK(submitted_at_ms>=0 AND submitted_at_ms<=updated_at_ms),
  CHECK(reviewed_at_ms IS NULL OR reviewed_at_ms>=submitted_at_ms AND reviewed_at_ms<=updated_at_ms),
  CHECK(first_published_at_ms IS NULL OR first_published_at_ms<=updated_at_ms),
  CHECK(author_feedback IS NULL OR (length(author_feedback) BETWEEN 1 AND 1000)),
  CHECK((review_state='pending_review' AND reviewed_at_ms IS NULL AND author_feedback IS NULL)
    OR (review_state='approved' AND reviewed_at_ms IS NOT NULL AND author_feedback IS NULL)
    OR review_state='rejected'),
  CHECK((status='unpublished' AND public_revision IS NULL AND publication_basis IS NULL
      AND first_published_at_ms IS NULL AND deleted_at_ms IS NULL
      AND submitted_policy_mode='pre_moderation' AND review_state<>'approved')
    OR (status='published' AND public_revision IS NOT NULL AND publication_basis IS NOT NULL
      AND first_published_at_ms IS NOT NULL AND deleted_at_ms IS NULL)
    OR (status='hidden' AND public_revision IS NULL AND publication_basis IS NULL
      AND deleted_at_ms IS NULL
      AND (first_published_at_ms IS NOT NULL
        OR (submitted_policy_mode='pre_moderation' AND review_state<>'approved')))
    OR (status='deleted' AND public_revision IS NULL AND publication_basis IS NULL
      AND deleted_at_ms IS NOT NULL
      AND (first_published_at_ms IS NULL OR first_published_at_ms<=deleted_at_ms)
      AND (first_published_at_ms IS NOT NULL
        OR (submitted_policy_mode='pre_moderation' AND review_state<>'approved')))),
  CHECK(status<>'deleted' OR state_revision>content_revision),
  CHECK(status<>'published' OR public_revision<>content_revision
    OR (review_state='approved' AND publication_basis='human_approved')
    OR (review_state='pending_review' AND publication_basis='post_moderation_policy'
      AND submitted_policy_mode='post_moderation')),
  CHECK(status<>'published' OR public_revision=content_revision
    OR (submitted_policy_mode='pre_moderation' AND review_state<>'approved'))
);
CREATE TABLE community_comments (
  id TEXT PRIMARY KEY NOT NULL
    CHECK(length(id) BETWEEN 1 AND 128
      AND substr(id,1,1) GLOB '[A-Za-z0-9]'
      AND id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  author_id TEXT NOT NULL REFERENCES public_authors(id) ON DELETE RESTRICT,
  thread_root_id TEXT REFERENCES community_comments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  reply_target_id TEXT REFERENCES community_comments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer'
      AND created_at_ms BETWEEN 0 AND 253402300799999),
  CHECK((thread_root_id IS NULL AND reply_target_id IS NULL) OR thread_root_id IS NOT NULL)
);
CREATE TABLE community_content_outbox (
  operation_id TEXT PRIMARY KEY,
  event_json TEXT NOT NULL CHECK(json_valid(event_json)),
  created_at_ms INTEGER NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'pending' CHECK(delivery_state='pending')
);
CREATE TABLE community_media_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.media.v1')
);
CREATE TABLE community_moderation_audit (
  operation_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  post_id TEXT NOT NULL,
  content_revision INTEGER NOT NULL,
  state_revision INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE TABLE community_moderation_batches (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL, session_public_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  iam_revision INTEGER NOT NULL CHECK(iam_revision>=1), authz_revision INTEGER NOT NULL CHECK(authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  batch_id TEXT NOT NULL, command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), item_count INTEGER NOT NULL CHECK(item_count BETWEEN 1 AND 20),
  reference TEXT NOT NULL UNIQUE REFERENCES site_step_up_consumptions(reference),
  accepted_at_ms INTEGER NOT NULL CHECK(accepted_at_ms>=0),
  UNIQUE(actor_id,idempotency_key), UNIQUE(actor_id,batch_id), UNIQUE(operation_id,actor_id)
);
CREATE TABLE community_moderation_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  session_public_id TEXT NOT NULL,
  iam_revision INTEGER NOT NULL CHECK(iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  action TEXT NOT NULL CHECK(action IN ('posts:approve','posts:reject','posts:flag','posts:hide','posts:restore')),
  post_id TEXT NOT NULL REFERENCES posts(id),
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  expected_state_revision INTEGER NOT NULL CHECK(expected_state_revision>=1),
  expected_policy_revision INTEGER,
  expected_global_revision INTEGER,
  reason TEXT NOT NULL CHECK(length(reason)>0),
  author_feedback TEXT,
  reason_code TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT,
  disposition_ref TEXT CHECK(disposition_ref IS NULL OR (length(disposition_ref) BETWEEN 8 AND 128
    AND substr(disposition_ref,1,1) GLOB '[A-Za-z0-9]' AND disposition_ref NOT GLOB '*[^A-Za-z0-9:_-]*')),
  CHECK((action='posts:approve' AND expected_policy_revision>=1 AND expected_global_revision>=1)
    OR (action<>'posts:approve' AND expected_policy_revision IS NULL AND expected_global_revision IS NULL)),
  CHECK((action='posts:reject' AND author_feedback IS NOT NULL AND length(author_feedback)>0)
    OR (action<>'posts:reject' AND author_feedback IS NULL)),
  CHECK((action='posts:flag' AND reason_code IN ('spam','harmful','other') AND reason_code IS NOT NULL)
    OR (action<>'posts:flag' AND reason_code IS NULL)),
  CHECK(action='posts:restore' OR disposition_ref IS NULL),
  UNIQUE(actor_id,idempotency_key)
);
CREATE TABLE community_moderation_policy (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  mode TEXT NOT NULL CHECK(mode IN ('pre_moderation','post_moderation')),
  revision INTEGER NOT NULL CHECK(revision>=1)
);
CREATE TABLE community_moderation_schema(version INTEGER PRIMARY KEY CHECK(version=1),name TEXT NOT NULL CHECK(name='lwcc.community.moderation.v2'));
CREATE TABLE community_motion_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.motion.v1')
);
CREATE TABLE community_post_edit_admin_keys (
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  operation_id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK(action IN ('posts:approve','posts:reject','posts:flag','posts:hide','posts:restore')),
  target_id TEXT NOT NULL,
  command_digest TEXT NOT NULL
    CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  accepted_at_ms INTEGER NOT NULL,
  PRIMARY KEY(actor_id,idempotency_key)
);
CREATE TABLE community_post_edit_moderation_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  session_public_id TEXT NOT NULL,
  iam_revision INTEGER NOT NULL CHECK(iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  command_digest TEXT NOT NULL
    CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  action TEXT NOT NULL CHECK(action IN ('posts:approve','posts:reject','posts:flag','posts:hide','posts:restore')),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  expected_state_revision INTEGER NOT NULL CHECK(expected_state_revision>=1),
  expected_policy_revision INTEGER CHECK(expected_policy_revision>=1),
  expected_global_revision INTEGER CHECK(expected_global_revision>=1),
  reason TEXT NOT NULL,
  author_feedback TEXT,
  reason_code TEXT,
  previous_json TEXT NOT NULL CHECK(json_valid(previous_json)),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
  disposition_ref TEXT CHECK(disposition_ref IS NULL OR (length(disposition_ref) BETWEEN 8 AND 128
    AND substr(disposition_ref,1,1) GLOB '[A-Za-z0-9]' AND disposition_ref NOT GLOB '*[^A-Za-z0-9:_-]*')),
  UNIQUE(actor_id,idempotency_key),
  CHECK((action='posts:approve' AND expected_policy_revision IS NOT NULL
      AND expected_global_revision IS NOT NULL)
    OR (action<>'posts:approve' AND expected_policy_revision IS NULL
      AND expected_global_revision IS NULL)),
  CHECK((action='posts:flag' AND reason_code IN ('spam','harmful','other'))
    OR (action<>'posts:flag' AND reason_code IS NULL)),
  CHECK((action='posts:reject' AND author_feedback IS NOT NULL)
    OR (action<>'posts:reject' AND author_feedback IS NULL)),
  CHECK(action='posts:restore' OR disposition_ref IS NULL)
);
CREATE TABLE community_post_edit_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  actor_display_name TEXT NOT NULL,
  session_public_id TEXT NOT NULL,
  iam_revision INTEGER NOT NULL CHECK(iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL
    CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  action TEXT NOT NULL CHECK(action='posts:revise'),
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000),
  cover_spec_json TEXT CHECK(cover_spec_json IS NULL OR json_valid(cover_spec_json)),
  expected_revision INTEGER NOT NULL CHECK(expected_revision>=1),
  expected_state_revision INTEGER NOT NULL CHECK(expected_state_revision>=expected_revision),
  expected_policy_revision INTEGER NOT NULL CHECK(expected_policy_revision>=1),
  expected_global_moderation_revision INTEGER NOT NULL
    CHECK(expected_global_moderation_revision>=1),
  intent TEXT NOT NULL CHECK(intent IN ('save_draft','submit_for_review')),
  previous_json TEXT NOT NULL CHECK(json_valid(previous_json)),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
  UNIQUE(actor_id,idempotency_key)
);
CREATE TABLE community_post_edit_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.posts.edit.v1')
);
CREATE TABLE community_post_flags (
  flag_id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  post_id TEXT NOT NULL REFERENCES posts(id),
  content_revision INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  reason_code TEXT NOT NULL CHECK(reason_code IN ('spam','harmful','other')),
  reason TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE TABLE community_post_holds (
  post_id TEXT PRIMARY KEY NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  hold_kind TEXT NOT NULL CHECK(hold_kind IN ('author_delete_hold','staff_hide_hold')),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  held_public_revision INTEGER
    CHECK(held_public_revision IS NULL OR (typeof(held_public_revision)='integer' AND held_public_revision>=1))
);
CREATE TABLE community_post_operations (
  operation_id TEXT PRIMARY KEY NOT NULL CHECK (length(operation_id) BETWEEN 8 AND 128 AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128 AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_display_name TEXT NOT NULL CHECK (length(actor_display_name) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'update')),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  post_id TEXT NOT NULL CHECK (length(post_id) BETWEEN 1 AND 128 AND post_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  body TEXT NOT NULL CHECK (length(body) > 0 AND length(body) <= 5000),
  cover_spec_json TEXT CHECK (cover_spec_json IS NULL OR (json_valid(cover_spec_json) AND json_type(cover_spec_json) = 'object')),
  attachments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments_json) AND json(attachments_json) = '[]'),
  expected_policy_revision INTEGER NOT NULL CHECK (expected_policy_revision >= 1),
  expected_revision INTEGER CHECK (expected_revision IS NULL OR expected_revision >= 1),
  intent TEXT NOT NULL CHECK (intent IN ('save_draft', 'submit_for_review')),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
  response_status TEXT CHECK (response_status IS NULL OR response_status IN ('draft', 'pending_review')),
  response_revision INTEGER CHECK (response_revision IS NULL OR response_revision >= 1),
  response_updated_at_ms INTEGER CHECK (response_updated_at_ms IS NULL OR response_updated_at_ms >= 0),
  UNIQUE (actor_id, idempotency_key)
);
CREATE TABLE community_post_revision_rules (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  content_revision INTEGER NOT NULL,
  publication_rule TEXT NOT NULL CHECK(publication_rule='reviewed_replacement'),
  operation_id TEXT NOT NULL UNIQUE,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
  PRIMARY KEY(post_id,content_revision),
  FOREIGN KEY(post_id,content_revision)
    REFERENCES post_revisions(post_id,revision) ON DELETE RESTRICT
);
CREATE TABLE community_post_state_history (
  post_id TEXT NOT NULL, state_revision INTEGER NOT NULL, state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  PRIMARY KEY(post_id,state_revision), FOREIGN KEY(post_id) REFERENCES posts(id)
);
CREATE TABLE community_post_states (
  post_id TEXT PRIMARY KEY NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  author_id TEXT NOT NULL REFERENCES public_authors(id) ON DELETE RESTRICT,
  content_revision INTEGER CHECK(content_revision>=1),
  state_revision INTEGER NOT NULL CHECK(state_revision>=1),
  status TEXT NOT NULL CHECK(status IN ('draft','pending_review','rejected','published','hidden','deleted')),
  review_state TEXT NOT NULL CHECK(review_state IN ('not_submitted','pending_review','approved','rejected')),
  publication_rule TEXT CHECK(publication_rule IS NULL OR publication_rule='reviewed_replacement'),
  public_revision INTEGER,
  publication_basis TEXT CHECK(publication_basis IN ('human_approved','post_moderation_policy')),
  published_at_ms INTEGER,
  submitted_at_ms INTEGER,
  reviewed_at_ms INTEGER,
  author_feedback TEXT,
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>=0),
  origin TEXT NOT NULL CHECK(origin IN ('legacy','v2')),
  legacy_incomplete INTEGER NOT NULL CHECK(legacy_incomplete IN (0,1)),
  legacy_source TEXT,
  FOREIGN KEY(post_id,content_revision) REFERENCES post_revisions(post_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(post_id,public_revision) REFERENCES post_revisions(post_id,revision) ON DELETE RESTRICT,
  CHECK((origin='v2' AND legacy_incomplete=0 AND legacy_source IS NULL) OR origin='legacy'),
  CHECK(
    (publication_rule IS NULL AND (
      (status='published' AND public_revision=content_revision
        AND publication_basis IS NOT NULL AND published_at_ms IS NOT NULL)
      OR (status<>'published' AND public_revision IS NULL AND publication_basis IS NULL)
    ))
    OR
    (publication_rule='reviewed_replacement' AND (
      (status='published' AND public_revision IS NOT NULL
        AND publication_basis IS NOT NULL AND published_at_ms IS NOT NULL)
      OR (status IN ('hidden','deleted') AND public_revision IS NULL
        AND publication_basis IS NULL AND published_at_ms IS NOT NULL)
    ))
  ),
  CHECK(legacy_incomplete=1 OR status<>'draft'
    OR (review_state='not_submitted' AND submitted_at_ms IS NULL
      AND reviewed_at_ms IS NULL AND author_feedback IS NULL)),
  CHECK(status<>'pending_review' OR review_state='pending_review'),
  CHECK(status<>'rejected' OR review_state='rejected'),
  CHECK(review_state<>'pending_review' OR (reviewed_at_ms IS NULL AND author_feedback IS NULL)),
  CHECK(author_feedback IS NULL OR (length(author_feedback) BETWEEN 1 AND 1000))
);
CREATE TABLE community_publication_schema(version INTEGER PRIMARY KEY CHECK(version=2),name TEXT NOT NULL CHECK(name='lwcc.community.publication.v2'));
CREATE TABLE community_report_audit (
  operation_id TEXT PRIMARY KEY REFERENCES community_report_triage_operations(operation_id),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action='reports:triage'),
  triage_action TEXT NOT NULL CHECK(triage_action IN ('start_triage','resolve','dismiss')),
  report_id TEXT NOT NULL,
  content_revision INTEGER NOT NULL CHECK(content_revision>=1),
  state_revision INTEGER NOT NULL CHECK(state_revision>=1),
  note TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0)
);
CREATE TABLE community_report_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL
    CHECK(typeof(iam_revision)='integer' AND iam_revision BETWEEN 1 AND 9007199254740991),
  authz_revision INTEGER NOT NULL
    CHECK(typeof(authz_revision)='integer' AND authz_revision BETWEEN 1 AND 9007199254740991),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL
    CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('post','comment')),
  target_id TEXT NOT NULL
    CHECK(length(target_id) BETWEEN 1 AND 128
      AND substr(target_id,1,1) GLOB '[A-Za-z0-9]'
      AND target_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  report_id TEXT NOT NULL
    CHECK(length(report_id) BETWEEN 8 AND 128
      AND substr(report_id,1,1) GLOB '[A-Za-z0-9]'
      AND report_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  reason TEXT NOT NULL
    CHECK(reason IN ('spam','harassment','hate','violence','sexual','misinformation','other')),
  evidence_note TEXT
    CHECK(evidence_note IS NULL OR (typeof(evidence_note)='text'
      AND length(evidence_note) BETWEEN 1 AND 500 AND instr(evidence_note,char(0))=0)),
  expected_rate_policy_revision INTEGER NOT NULL
    CHECK(typeof(expected_rate_policy_revision)='integer'
      AND expected_rate_policy_revision BETWEEN 1 AND 9007199254740991),
  rate_policy_revision INTEGER NOT NULL
    CHECK(typeof(rate_policy_revision)='integer' AND rate_policy_revision BETWEEN 1 AND 9007199254740991),
  rate_limit INTEGER NOT NULL
    CHECK(typeof(rate_limit)='integer' AND rate_limit BETWEEN 1 AND 1000),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  CHECK(rate_policy_revision=expected_rate_policy_revision),
  CHECK((reason='other' AND evidence_note IS NOT NULL) OR reason<>'other'),
  CHECK(applied<>0 OR receipt_json IS NULL)
);
CREATE TABLE community_report_rate_policies (
  revision INTEGER PRIMARY KEY NOT NULL
    CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  window_seconds INTEGER NOT NULL CHECK(window_seconds=60),
  submit_limit INTEGER NOT NULL
    CHECK(typeof(submit_limit)='integer' AND submit_limit BETWEEN 1 AND 1000),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999)
);
CREATE TABLE community_report_rate_windows (
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  window_start_ms INTEGER NOT NULL
    CHECK(typeof(window_start_ms)='integer'
      AND window_start_ms BETWEEN 0 AND 253402300799999
      AND window_start_ms%60000=0),
  used_count INTEGER NOT NULL
    CHECK(typeof(used_count)='integer' AND used_count BETWEEN 1 AND 1000),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN window_start_ms AND 253402300799999)
);
CREATE TABLE community_report_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.reports.v1')
);
CREATE TABLE community_report_triage_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(operation_id) BETWEEN 8 AND 128
      AND substr(operation_id,1,1) GLOB '[A-Za-z0-9]'
      AND operation_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL
    CHECK(length(actor_id) BETWEEN 1 AND 128
      AND substr(actor_id,1,1) GLOB '[A-Za-z0-9]'
      AND actor_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_role TEXT NOT NULL CHECK(actor_role IN ('volunteer','admin')),
  session_public_id TEXT NOT NULL CHECK(length(session_public_id) BETWEEN 1 AND 128),
  iam_revision INTEGER NOT NULL CHECK(typeof(iam_revision)='integer' AND iam_revision>=1),
  authz_revision INTEGER NOT NULL CHECK(typeof(authz_revision)='integer' AND authz_revision>=1),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  command_digest TEXT NOT NULL CHECK(length(command_digest)=64 AND command_digest NOT GLOB '*[^0-9a-f]*'),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  action TEXT NOT NULL CHECK(action='reports:triage'),
  report_id TEXT NOT NULL REFERENCES community_reports(report_id)
    CHECK(length(report_id) BETWEEN 8 AND 128
      AND substr(report_id,1,1) GLOB '[A-Za-z0-9]'
      AND report_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  triage_action TEXT NOT NULL CHECK(triage_action IN ('start_triage','resolve','dismiss')),
  expected_content_revision INTEGER NOT NULL
    CHECK(typeof(expected_content_revision)='integer' AND expected_content_revision>=0),
  expected_state_revision INTEGER NOT NULL
    CHECK(typeof(expected_state_revision)='integer' AND expected_state_revision>=0),
  note TEXT CHECK(note IS NULL OR (typeof(note)='text' AND length(note) BETWEEN 1 AND 500
    AND instr(note,char(0))=0)),
  created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>=0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
  receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
  UNIQUE(actor_id,idempotency_key),
  CHECK(applied<>0 OR receipt_json IS NULL)
);
CREATE TABLE community_report_triage_schema (
  version INTEGER PRIMARY KEY CHECK(version=1),
  name TEXT NOT NULL CHECK(name='lwcc.reports.triage.v1')
);
CREATE TABLE community_reports (
  report_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(report_id) BETWEEN 8 AND 128
      AND substr(report_id,1,1) GLOB '[A-Za-z0-9]'
      AND report_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('post','comment')),
  target_id TEXT NOT NULL
    CHECK(length(target_id) BETWEEN 1 AND 128
      AND substr(target_id,1,1) GLOB '[A-Za-z0-9]'
      AND target_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  reporter_id TEXT NOT NULL
    CHECK(length(reporter_id) BETWEEN 1 AND 128
      AND substr(reporter_id,1,1) GLOB '[A-Za-z0-9]'
      AND reporter_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  reason TEXT NOT NULL
    CHECK(reason IN ('spam','harassment','hate','violence','sexual','misinformation','other')),
  evidence_note TEXT
    CHECK(evidence_note IS NULL OR (typeof(evidence_note)='text'
      AND length(evidence_note) BETWEEN 1 AND 500 AND instr(evidence_note,char(0))=0)),
  state TEXT NOT NULL CHECK(state IN ('received','triaging','resolved','dismissed')),
  content_revision INTEGER NOT NULL
    CHECK(typeof(content_revision)='integer' AND content_revision BETWEEN 1 AND 9007199254740991),
  state_revision INTEGER NOT NULL
    CHECK(typeof(state_revision)='integer' AND state_revision BETWEEN 1 AND 9007199254740991),
  created_at_ms INTEGER NOT NULL
    CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 0 AND 253402300799999),
  updated_at_ms INTEGER NOT NULL
    CHECK(typeof(updated_at_ms)='integer'
      AND updated_at_ms BETWEEN created_at_ms AND 253402300799999),
  disposition_ref TEXT
    CHECK(disposition_ref IS NULL OR (length(disposition_ref) BETWEEN 1 AND 128
      AND substr(disposition_ref,1,1) GLOB '[A-Za-z0-9]'
      AND disposition_ref NOT GLOB '*[^A-Za-z0-9:_-]*')),
  CHECK(state_revision>=content_revision),
  CHECK((reason='other' AND evidence_note IS NOT NULL) OR reason<>'other'),
  CHECK(state<>'received' OR (content_revision=1 AND state_revision=1 AND disposition_ref IS NULL))
);
CREATE TABLE community_schema (
  version INTEGER PRIMARY KEY CHECK (version = 1),
  name TEXT NOT NULL CHECK (name = 'lwcc.community.public-read.v1')
);
CREATE TABLE community_submission_policies (
  post_id TEXT NOT NULL, content_revision INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('pre_moderation','post_moderation')),
  source TEXT NOT NULL CHECK(source IN ('global','performance')),
  performance_policy_revision INTEGER NOT NULL CHECK(performance_policy_revision>=1),
  global_moderation_revision INTEGER NOT NULL CHECK(global_moderation_revision>=1),
  submitted_at_ms INTEGER NOT NULL CHECK(submitted_at_ms>=0),
  PRIMARY KEY(post_id,content_revision),
  FOREIGN KEY(post_id,content_revision) REFERENCES post_revisions(post_id,revision) ON DELETE RESTRICT
);
CREATE TABLE community_v2_post_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL, actor_display_name TEXT NOT NULL,
  session_public_id TEXT NOT NULL, iam_revision INTEGER NOT NULL CHECK(iam_revision>=1), authz_revision INTEGER NOT NULL CHECK(authz_revision>=1),
  idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  kind TEXT NOT NULL CHECK(kind IN ('create','update')), post_id TEXT NOT NULL, performance_id TEXT NOT NULL REFERENCES performances(id),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000), cover_spec_json TEXT CHECK(cover_spec_json IS NULL OR json_valid(cover_spec_json)),
  expected_policy_revision INTEGER NOT NULL CHECK(expected_policy_revision>=1),
  expected_global_revision INTEGER NOT NULL CHECK(expected_global_revision>=1),
  expected_content_revision INTEGER, expected_state_revision INTEGER,
  intent TEXT NOT NULL CHECK(intent IN ('save_draft','submit_for_review')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)), receipt_json TEXT,
  UNIQUE(actor_id,idempotency_key),
  CHECK((kind='create' AND expected_content_revision IS NULL AND expected_state_revision IS NULL)
    OR (kind='update' AND expected_content_revision>=1 AND expected_state_revision>=1))
);
CREATE TABLE community_write_schema (
  version INTEGER PRIMARY KEY CHECK (version = 1),
  name TEXT NOT NULL CHECK (name = 'lwcc.community.text-write.v1')
);
CREATE TABLE content_safety_assessments (
  id TEXT PRIMARY KEY NOT NULL,
  scene TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_revision INTEGER,
  content_sha256 TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'review', 'block')),
  risk_score INTEGER NOT NULL DEFAULT 0,
  labels_json TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  policy_version TEXT NOT NULL DEFAULT 'v1',
  created_at TEXT NOT NULL
);
CREATE TABLE content_safety_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  scene TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_revision INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE content_safety_policies (
  scene TEXT PRIMARY KEY NOT NULL CHECK (scene IN ('post', 'post_edit', 'comment', 'media', 'profile', 'avatar', 'report_appeal')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  block_threshold INTEGER NOT NULL DEFAULT 90 CHECK (block_threshold BETWEEN 1 AND 100),
  review_threshold INTEGER NOT NULL DEFAULT 50 CHECK (review_threshold BETWEEN 1 AND 100),
  fallback_mode TEXT NOT NULL DEFAULT 'force_review' CHECK (fallback_mode IN ('force_review', 'fail_closed', 'fail_open')),
  provider_mode TEXT NOT NULL DEFAULT 'local_baseline' CHECK (provider_mode IN ('local_baseline', 'external_unconfigured')),
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT
);
CREATE TABLE content_safety_review_holds (
  target_kind TEXT NOT NULL CHECK (target_kind IN ('media', 'post_operation', 'post_edit_operation', 'comment_operation')),
  target_id TEXT NOT NULL,
  PRIMARY KEY (target_kind, target_id)
);
CREATE TABLE content_safety_rules (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('keyword', 'regex', 'media_sha256')),
  pattern TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('block', 'review')),
  scene_scope TEXT NOT NULL DEFAULT '*',
  label TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE external_video_refs (
  ref_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(ref_id) BETWEEN 1 AND 128
      AND substr(ref_id,1,1) GLOB '[A-Za-z0-9]'
      AND ref_id NOT GLOB '*[^A-Za-z0-9:_-]*'
      AND substr(ref_id,1,5)='extv_'),
  owner_id TEXT NOT NULL
    CHECK(length(owner_id) BETWEEN 1 AND 128
      AND substr(owner_id,1,1) GLOB '[A-Za-z0-9]'
      AND owner_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  provider TEXT NOT NULL CHECK(provider IN ('youtube','bilibili')),
  video_id TEXT NOT NULL CHECK(length(video_id) BETWEEN 1 AND 32),
  canonical_url TEXT NOT NULL CHECK(substr(canonical_url,1,8)='https://'),
  embed_url TEXT NOT NULL CHECK(
    embed_url = 'https://www.youtube-nocookie.com/embed/' || video_id || '?autoplay=1&rel=0'
    OR embed_url = 'https://player.bilibili.com/player.html?bvid=' || video_id || '&page=1&autoplay=1&danmaku=0'
    OR (substr(video_id,1,2)='av'
      AND embed_url = 'https://player.bilibili.com/player.html?aid=' || substr(video_id,3) || '&page=1&autoplay=1&danmaku=0')
  ),
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0)
);
CREATE TABLE live_photo_assets (
  asset_id TEXT PRIMARY KEY REFERENCES media_assets(asset_id) ON DELETE RESTRICT,
  motion_state TEXT NOT NULL CHECK(motion_state IN (
    'staged_upload','verifying','verified_private','frozen_private',
    'frozen_public','quarantined','expired','deleted'
  )),
  declared_motion_mime TEXT NOT NULL CHECK(declared_motion_mime IN ('video/mp4','video/quicktime')),
  sniffed_motion_mime TEXT CHECK(sniffed_motion_mime IS NULL OR sniffed_motion_mime IN ('video/mp4','video/quicktime')),
  declared_motion_bytes INTEGER NOT NULL CHECK(typeof(declared_motion_bytes)='integer' AND declared_motion_bytes BETWEEN 1 AND 8000000),
  actual_motion_bytes INTEGER CHECK(actual_motion_bytes IS NULL OR (typeof(actual_motion_bytes)='integer' AND actual_motion_bytes BETWEEN 1 AND 8000000)),
  duration_ms INTEGER CHECK(duration_ms IS NULL OR (typeof(duration_ms)='integer' AND duration_ms BETWEEN 1 AND 3050)),
  motion_width INTEGER CHECK(motion_width IS NULL OR (typeof(motion_width)='integer' AND motion_width BETWEEN 1 AND 1920)),
  motion_height INTEGER CHECK(motion_height IS NULL OR (typeof(motion_height)='integer' AND motion_height BETWEEN 1 AND 1920)),
  motion_codec TEXT CHECK(motion_codec IS NULL OR motion_codec IN ('avc1','avc3','hvc1','hev1')),
  motion_sha256_hex TEXT CHECK(motion_sha256_hex IS NULL OR (length(motion_sha256_hex)=64 AND motion_sha256_hex NOT GLOB '*[^a-f0-9]*')),
  metadata_stripped INTEGER NOT NULL DEFAULT 0 CHECK(metadata_stripped IN (0,1)),
  motion_staging_key TEXT,
  motion_frozen_key TEXT,
  motion_upload_token_hash TEXT NOT NULL,
  upload_expires_at INTEGER NOT NULL CHECK(typeof(upload_expires_at)='integer' AND upload_expires_at>=0),
  failure_code TEXT,
  failure_detail TEXT,
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=created_at),
  frozen_at INTEGER CHECK(frozen_at IS NULL OR (typeof(frozen_at)='integer' AND frozen_at>=created_at)),
  CHECK((motion_width IS NULL AND motion_height IS NULL) OR (motion_width IS NOT NULL AND motion_height IS NOT NULL))
);
CREATE TABLE media_assets (
  asset_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(asset_id) BETWEEN 1 AND 128
      AND substr(asset_id,1,1) GLOB '[A-Za-z0-9]'
      AND asset_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  owner_id TEXT NOT NULL
    CHECK(length(owner_id) BETWEEN 1 AND 128
      AND substr(owner_id,1,1) GLOB '[A-Za-z0-9]'
      AND owner_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  kind TEXT NOT NULL DEFAULT 'image' CHECK(kind IN ('image')),
  state TEXT NOT NULL CHECK(state IN (
    'staged_upload','verifying','verified_private','frozen_private',
    'frozen_public','quarantined','expired','deleted'
  )),
  declared_mime TEXT NOT NULL CHECK(declared_mime IN ('image/jpeg','image/png','image/webp','image/avif')),
  sniffed_mime TEXT CHECK(sniffed_mime IS NULL OR sniffed_mime IN ('image/jpeg','image/png','image/webp','image/avif')),
  declared_bytes INTEGER NOT NULL CHECK(typeof(declared_bytes)='integer' AND declared_bytes BETWEEN 1 AND 15000000),
  actual_bytes INTEGER CHECK(actual_bytes IS NULL OR (typeof(actual_bytes)='integer' AND actual_bytes BETWEEN 1 AND 15000000)),
  width INTEGER CHECK(width IS NULL OR (typeof(width)='integer' AND width BETWEEN 1 AND 32768)),
  height INTEGER CHECK(height IS NULL OR (typeof(height)='integer' AND height BETWEEN 1 AND 32768)),
  sha256_hex TEXT CHECK(sha256_hex IS NULL OR (length(sha256_hex)=64 AND sha256_hex NOT GLOB '*[^a-f0-9]*')),
  exif_stripped INTEGER NOT NULL DEFAULT 0 CHECK(exif_stripped IN (0,1)),
  dominant_color TEXT CHECK(dominant_color IS NULL OR (length(dominant_color)=7 AND substr(dominant_color,1,1)='#' AND substr(dominant_color,2) NOT GLOB '*[^0-9a-fA-F]*')),
  alt_text TEXT NOT NULL DEFAULT '',
  delivery_epoch INTEGER NOT NULL DEFAULT 1 CHECK(typeof(delivery_epoch)='integer' AND delivery_epoch>=1),
  staging_key TEXT,
  frozen_master_key TEXT,
  variants_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(variants_json)),
  upload_token_hash TEXT NOT NULL,
  upload_expires_at INTEGER NOT NULL CHECK(typeof(upload_expires_at)='integer' AND upload_expires_at>=0),
  failure_code TEXT,
  failure_detail TEXT,
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=created_at),
  frozen_at INTEGER CHECK(frozen_at IS NULL OR (typeof(frozen_at)='integer' AND frozen_at>=created_at)),
  CHECK((width IS NULL AND height IS NULL) OR (width IS NOT NULL AND height IS NOT NULL AND width * height <= 40000000))
);
CREATE TABLE media_dlq_events (
  dlq_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(dlq_id) BETWEEN 1 AND 128
      AND substr(dlq_id,1,1) GLOB '[A-Za-z0-9]'
      AND dlq_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  task_id TEXT NOT NULL REFERENCES media_outbox_events(task_id) ON DELETE RESTRICT,
  asset_id TEXT NOT NULL REFERENCES media_assets(asset_id) ON DELETE RESTRICT,
  task_type TEXT NOT NULL CHECK(task_type IN ('media.derive_variants','media.stage_cleanup','media.gc_reconcile')),
  attempts INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts BETWEEN 1 AND 5),
  failure_code TEXT NOT NULL,
  failure_detail TEXT NOT NULL DEFAULT '',
  failed_at INTEGER NOT NULL CHECK(typeof(failed_at)='integer' AND failed_at>=0),
  replayed_at INTEGER CHECK(replayed_at IS NULL OR (typeof(replayed_at)='integer' AND replayed_at>=failed_at)),
  replayed_by TEXT
);
CREATE TABLE media_outbox_events (
  task_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(task_id) BETWEEN 1 AND 128
      AND substr(task_id,1,1) GLOB '[A-Za-z0-9]'
      AND task_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  asset_id TEXT NOT NULL REFERENCES media_assets(asset_id) ON DELETE RESTRICT,
  task_type TEXT NOT NULL CHECK(task_type IN ('media.derive_variants','media.stage_cleanup','media.gc_reconcile')),
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
  state TEXT NOT NULL CHECK(state IN ('pending','queued','processing','succeeded','failed_retryable','dlq')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(typeof(attempts)='integer' AND attempts BETWEEN 0 AND 5),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK(max_attempts=5),
  next_run_at INTEGER CHECK(next_run_at IS NULL OR typeof(next_run_at)='integer'),
  lease_owner TEXT,
  lease_expires_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=created_at)
);
CREATE TABLE motion_admin_audit_logs (
  audit_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(audit_id) BETWEEN 1 AND 128
      AND substr(audit_id,1,1) GLOB '[A-Za-z0-9]'
      AND audit_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('admin')),
  action TEXT NOT NULL CHECK(action IN ('motion:policy:update','motion:credit:grant')),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('motion_policy','motion_credit')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  CHECK((action='motion:policy:update') = (target_kind='motion_policy'))
);
CREATE TABLE motion_attempts (
  attempt_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(attempt_id) BETWEEN 1 AND 128
      AND substr(attempt_id,1,1) GLOB '[A-Za-z0-9]'
      AND attempt_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  user_did TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES media_assets(asset_id) ON DELETE RESTRICT,
  week_key TEXT NOT NULL CHECK(week_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL CHECK(status IN ('initiated','uploading','finalizing','completed','failed','expired')),
  expires_at INTEGER NOT NULL CHECK(typeof(expires_at)='integer' AND expires_at>=0),
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=created_at)
);
CREATE TABLE motion_policy_versions (
  revision INTEGER PRIMARY KEY CHECK(typeof(revision)='integer' AND revision>=1),
  weekly_attachment_limit INTEGER NOT NULL CHECK(weekly_attachment_limit BETWEEN 1 AND 100),
  max_active_attempts INTEGER NOT NULL CHECK(max_active_attempts BETWEEN 1 AND 10),
  max_duration_ms INTEGER NOT NULL CHECK(max_duration_ms=3000),
  duration_tolerance_ms INTEGER NOT NULL CHECK(duration_tolerance_ms=50),
  max_still_input_bytes INTEGER NOT NULL CHECK(max_still_input_bytes=15000000),
  max_motion_input_bytes INTEGER NOT NULL CHECK(max_motion_input_bytes=8000000),
  max_dimension INTEGER NOT NULL CHECK(max_dimension=1920),
  max_live_photos_per_post INTEGER NOT NULL CHECK(max_live_photos_per_post=1),
  native_video_enabled INTEGER NOT NULL CHECK(native_video_enabled=0),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=0)
);
CREATE TABLE motion_quota_ledger (
  entry_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(entry_id) BETWEEN 1 AND 128
      AND substr(entry_id,1,1) GLOB '[A-Za-z0-9]'
      AND entry_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  user_did TEXT NOT NULL,
  week_key TEXT NOT NULL CHECK(week_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  entry_kind TEXT NOT NULL CHECK(entry_kind IN ('grant','consume')),
  delta INTEGER NOT NULL CHECK(
    (entry_kind='grant' AND typeof(delta)='integer' AND delta>=1 AND delta<=1000)
    OR (entry_kind='consume' AND delta=-1)
  ),
  asset_id TEXT CHECK(entry_kind<>'consume' OR asset_id IS NOT NULL),
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  expires_at_ms INTEGER CHECK(entry_kind<>'consume' OR expires_at_ms IS NULL),
  created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>=0)
);
CREATE TABLE performance_ugc_policies (
  performance_id TEXT PRIMARY KEY NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  eligibility TEXT NOT NULL CHECK (eligibility IN ('held_confirmed', 'announced_confirmed', 'needs_verification', 'cancelled')),
  new_posts_mode TEXT NOT NULL CHECK (new_posts_mode IN ('open', 'frozen')),
  comments_mode TEXT NOT NULL CHECK (comments_mode IN ('open', 'frozen')),
  allowed_attachment_kinds_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(allowed_attachment_kinds_json) AND json_type(allowed_attachment_kinds_json) = 'array'),
  text_posts_enabled INTEGER NOT NULL CHECK (text_posts_enabled IN (0, 1)),
  source_managed INTEGER NOT NULL DEFAULT 1 CHECK (source_managed IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  public_note TEXT NOT NULL DEFAULT '', moderation_mode_override TEXT
  CHECK (moderation_mode_override IS NULL OR moderation_mode_override IN ('pre_moderation','post_moderation')),
  CHECK (eligibility IN ('held_confirmed', 'announced_confirmed') OR new_posts_mode = 'frozen')
);
CREATE TABLE performances (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 1 AND 128 AND id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  city_id TEXT NOT NULL CHECK (length(city_id) BETWEEN 1 AND 128 AND city_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  title TEXT NOT NULL,
  starts_on TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  source_checksum TEXT NOT NULL,
  source_version TEXT NOT NULL,
  source_included INTEGER NOT NULL CHECK (source_included IN (0, 1)),
  source_occurrence TEXT NOT NULL,
  source_confidence TEXT NOT NULL,
  fact_revision INTEGER NOT NULL DEFAULT 1 CHECK (fact_revision >= 1),
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0)
);
CREATE TABLE post_revision_attachments (
  post_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
  ordinal INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal BETWEEN 0 AND 19),
  asset_id TEXT NOT NULL REFERENCES media_assets(asset_id) ON DELETE RESTRICT,
  alt_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  PRIMARY KEY (post_id, revision, ordinal),
  UNIQUE (post_id, revision, asset_id),
  FOREIGN KEY (post_id, revision) REFERENCES post_revisions(post_id, revision) ON DELETE RESTRICT
);
CREATE TABLE post_revision_external_videos (
  post_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
  ordinal INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal BETWEEN 0 AND 19),
  ref_id TEXT NOT NULL REFERENCES external_video_refs(ref_id),
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
  PRIMARY KEY (post_id, revision, ordinal),
  UNIQUE (post_id, revision, ref_id),
  FOREIGN KEY (post_id, revision) REFERENCES post_revisions(post_id, revision) ON DELETE RESTRICT
);
CREATE TABLE post_revision_reviews (
  post_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending_review', 'approved', 'rejected', 'revoked')),
  reviewed_at_ms INTEGER,
  PRIMARY KEY (post_id, revision),
  FOREIGN KEY (post_id, revision) REFERENCES post_revisions(post_id, revision) ON DELETE RESTRICT,
  CHECK (state = 'pending_review' OR reviewed_at_ms IS NOT NULL)
);
CREATE VIRTUAL TABLE post_revision_search USING fts5(body, cover_text, tokenize='trigram');
CREATE TABLE post_revisions (
  search_id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  body TEXT NOT NULL CHECK (length(body) <= 5000),
  cover_spec_json TEXT CHECK (cover_spec_json IS NULL OR (json_valid(cover_spec_json) AND json_type(cover_spec_json) = 'object')),
  cover_text TEXT GENERATED ALWAYS AS (coalesce(json_extract(cover_spec_json, '$.text'), '')) STORED,
  -- S1a only accepts text/cover revisions. Media requires a later reviewed manifest migration.
  attachments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments_json) AND json(attachments_json) = '[]'),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0), cover_search_text TEXT GENERATED ALWAYS AS (
  coalesce(json_extract(cover_spec_json, '$.title'), json_extract(cover_spec_json, '$.text'), '') ||
  CASE WHEN coalesce(json_extract(cover_spec_json, '$.subtitle'), '') = '' THEN ''
    ELSE ' ' || json_extract(cover_spec_json, '$.subtitle') END
) VIRTUAL,
  UNIQUE (post_id, revision),
  CHECK (length(body) > 0 OR length(cover_text) > 0)
);
CREATE TABLE posts (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 1 AND 128 AND id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  author_id TEXT NOT NULL REFERENCES public_authors(id) ON DELETE RESTRICT,
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'published', 'hidden', 'deleted')),
  current_revision INTEGER,
  approved_revision INTEGER,
  published_at_ms INTEGER CHECK (published_at_ms IS NULL OR published_at_ms >= 0),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= created_at_ms),
  deleted_at_ms INTEGER,
  comment_count INTEGER NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
  FOREIGN KEY (id, current_revision) REFERENCES post_revisions(post_id, revision) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (id, approved_revision) REFERENCES post_revisions(post_id, revision) DEFERRABLE INITIALLY DEFERRED,
  CHECK (status != 'published' OR (approved_revision IS NOT NULL AND published_at_ms IS NOT NULL AND deleted_at_ms IS NULL)),
  CHECK (status = 'deleted' OR deleted_at_ms IS NULL)
);
CREATE TABLE public_authors (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 1 AND 128 AND id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  profile_revision INTEGER NOT NULL CHECK (profile_revision >= 1),
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0)
);
CREATE TABLE schedule_source (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checksum TEXT NOT NULL CHECK (length(checksum) = 64 AND checksum NOT GLOB '*[^0-9a-f]*'),
  version TEXT NOT NULL,
  imported_at_ms INTEGER NOT NULL CHECK (imported_at_ms >= 0)
);
CREATE TABLE site_admin_key_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  family TEXT NOT NULL CHECK(family IN ('moderation','control')),
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  command_digest TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  accepted_at_ms INTEGER NOT NULL,
  PRIMARY KEY (site_key, actor_id, idempotency_key),
  UNIQUE (site_key, operation_id)
);
CREATE TABLE site_authz_grant_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  user_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  global_scope INTEGER NOT NULL CHECK(global_scope IN (0,1)),
  resource_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_key, user_id, capability, resource_id)
);
CREATE TABLE site_authz_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('epoch','user')),
  user_id TEXT NOT NULL DEFAULT '',
  authz_revision INTEGER NOT NULL CHECK(authz_revision >= 1),
  denied INTEGER NOT NULL DEFAULT 0 CHECK(denied IN (0,1)),
  sync_state TEXT NOT NULL DEFAULT 'completed' CHECK(sync_state IN ('pending','completed')),
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','volunteer','admin')),
  PRIMARY KEY (site_key, subject_kind, user_id)
);
CREATE TABLE IF NOT EXISTS site_content_safety_audit (
  audit_id TEXT PRIMARY KEY NOT NULL
    CHECK(length(audit_id) BETWEEN 1 AND 128
      AND substr(audit_id,1,1) GLOB '[A-Za-z0-9]'
      AND audit_id NOT GLOB '*[^A-Za-z0-9:_-]*'),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('admin')),
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0)
);
CREATE TABLE site_phase_c4_schema (
  version INTEGER PRIMARY KEY CHECK(version = 1),
  name TEXT NOT NULL CHECK(name = 'lwcc.site.phase-c4.v1')
);
CREATE TABLE site_step_up_consumptions (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  reference TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  session_public_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  iam_revision INTEGER NOT NULL,
  authz_revision INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  command_digest TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  verified_at_ms INTEGER NOT NULL,
  proof_expires_at_ms INTEGER NOT NULL,
  consumed_at_ms INTEGER NOT NULL,
  binding_expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY (site_key, reference),
  UNIQUE (reference),
  UNIQUE (site_key, operation_id)
);

-- Seed, marker and default policy rows
INSERT INTO "community_appeal_rate_policies" ("revision", "window_seconds", "submit_limit", "created_at_ms") VALUES (1, 60, 5, 0);
INSERT INTO "community_appeal_schema" ("version", "name") VALUES (1, 'lwcc.appeals.v1');
INSERT INTO "community_batch_execution_schema" ("version", "name") VALUES (1, 'lwcc.moderation.batch.execution.v1');
INSERT INTO "community_batch_lease_schema" ("version", "name") VALUES (1, 'lwcc.moderation.batch.lease-clock.v1');
INSERT INTO "community_batch_schema" ("version", "name") VALUES (1, 'lwcc.moderation.batch.foundation.v1');
INSERT INTO "community_comment_moderation_schema" ("version", "name") VALUES (1, 'lwcc.comments.moderation.v1');
INSERT INTO "community_comment_rate_policies" ("revision", "window_seconds", "create_root_limit", "reply_limit", "edit_limit", "created_at_ms") VALUES (1, 60, 6, 12, 6, 0);
INSERT INTO "community_comment_schema" ("version", "name") VALUES (1, 'lwcc.comments.read.v1');
INSERT INTO "community_comment_write_schema" ("version", "name") VALUES (1, 'lwcc.comments.write.v1');
INSERT INTO "community_media_schema" ("version", "name") VALUES (1, 'lwcc.media.v1');
INSERT INTO "community_moderation_policy" ("singleton", "mode", "revision") VALUES (1, 'pre_moderation', 1);
INSERT INTO "community_moderation_schema" ("version", "name") VALUES (1, 'lwcc.community.moderation.v2');
INSERT INTO "community_motion_schema" ("version", "name") VALUES (1, 'lwcc.motion.v1');
INSERT INTO "community_post_edit_schema" ("version", "name") VALUES (1, 'lwcc.posts.edit.v1');
INSERT INTO "community_publication_schema" ("version", "name") VALUES (2, 'lwcc.community.publication.v2');
INSERT INTO "community_report_rate_policies" ("revision", "window_seconds", "submit_limit", "created_at_ms") VALUES (1, 60, 5, 0);
INSERT INTO "community_report_schema" ("version", "name") VALUES (1, 'lwcc.reports.v1');
INSERT INTO "community_report_triage_schema" ("version", "name") VALUES (1, 'lwcc.reports.triage.v1');
INSERT INTO "community_schema" ("version", "name") VALUES (1, 'lwcc.community.public-read.v1');
INSERT INTO "community_write_schema" ("version", "name") VALUES (1, 'lwcc.community.text-write.v1');
INSERT INTO "content_safety_policies" ("scene", "enabled", "block_threshold", "review_threshold", "fallback_mode", "provider_mode", "updated_at", "updated_by") VALUES ('post', 1, 90, 50, 'force_review', 'local_baseline', '', NULL);
INSERT INTO "content_safety_policies" ("scene", "enabled", "block_threshold", "review_threshold", "fallback_mode", "provider_mode", "updated_at", "updated_by") VALUES ('post_edit', 1, 90, 50, 'force_review', 'local_baseline', '', NULL);
INSERT INTO "content_safety_policies" ("scene", "enabled", "block_threshold", "review_threshold", "fallback_mode", "provider_mode", "updated_at", "updated_by") VALUES ('comment', 1, 90, 50, 'force_review', 'local_baseline', '', NULL);
INSERT INTO "content_safety_policies" ("scene", "enabled", "block_threshold", "review_threshold", "fallback_mode", "provider_mode", "updated_at", "updated_by") VALUES ('media', 1, 90, 50, 'force_review', 'local_baseline', '', NULL);
INSERT INTO "content_safety_policies" ("scene", "enabled", "block_threshold", "review_threshold", "fallback_mode", "provider_mode", "updated_at", "updated_by") VALUES ('report_appeal', 1, 90, 50, 'force_review', 'local_baseline', '', NULL);
INSERT INTO "motion_policy_versions" ("revision", "weekly_attachment_limit", "max_active_attempts", "max_duration_ms", "duration_tolerance_ms", "max_still_input_bytes", "max_motion_input_bytes", "max_dimension", "max_live_photos_per_post", "native_video_enabled", "updated_at") VALUES (1, 5, 2, 3000, 50, 15000000, 8000000, 1920, 1, 0, 0);
INSERT INTO "site_authz_projection" ("site_key", "subject_kind", "user_id", "authz_revision", "denied", "sync_state", "role") VALUES ('hengshan-park', 'epoch', '', 1, 0, 'completed', 'user');
INSERT INTO "site_phase_c4_schema" ("version", "name") VALUES (1, 'lwcc.site.phase-c4.v1');

-- Explicit indexes
CREATE INDEX community_admin_audit_action ON community_admin_audit(action,applied_at_ms,operation_id);
CREATE INDEX community_admin_audit_actor ON community_admin_audit(actor_id,applied_at_ms,operation_id);
CREATE INDEX community_admin_audit_applied ON community_admin_audit(applied_at_ms,operation_id);
CREATE INDEX community_admin_audit_target ON community_admin_audit(target_kind,target_id,applied_at_ms,operation_id);
CREATE INDEX community_admin_operations_actor ON community_admin_operations(actor_id,accepted_at_ms,operation_id);
CREATE INDEX community_admin_operations_target ON community_admin_operations(target_kind,target_id,accepted_at_ms,operation_id);
CREATE INDEX community_appeal_admin_operations_appeal
  ON community_appeal_admin_operations(appeal_id,created_at_ms DESC,operation_id DESC);
CREATE INDEX community_appeal_audit_actor ON community_appeal_audit(actor_id,created_at_ms,operation_id);
CREATE INDEX community_appeal_audit_appeal ON community_appeal_audit(appeal_id,created_at_ms,operation_id);
CREATE UNIQUE INDEX community_appeal_rate_window_key
  ON community_appeal_rate_windows(actor_id,window_start_ms);
CREATE INDEX community_appeals_admin_order
  ON community_appeals(updated_at_ms DESC,appeal_id DESC);
CREATE INDEX community_appeals_appellant_order
  ON community_appeals(appellant_id,updated_at_ms DESC,appeal_id DESC);
CREATE UNIQUE INDEX community_appeals_open_target
  ON community_appeals(target_kind,target_id) WHERE state IN ('submitted','under_review');
CREATE UNIQUE INDEX community_appeals_per_decision
  ON community_appeals(target_kind,target_id,decision_kind,decision_content_revision,decision_state_revision);
CREATE INDEX community_batch_items_post ON community_batch_items(post_id,parent_id);
CREATE INDEX community_batch_running ON community_batch_execution(expires_at_ms,parent_id);
CREATE INDEX community_comment_moderation_audit_actor
  ON community_comment_moderation_audit(actor_id,created_at_ms,operation_id);
CREATE INDEX community_comment_moderation_audit_comment
  ON community_comment_moderation_audit(comment_id,created_at_ms,operation_id);
CREATE INDEX community_comment_moderation_ops_actor
  ON community_comment_moderation_operations(actor_id,created_at_ms,operation_id);
CREATE INDEX community_comment_moderation_ops_comment
  ON community_comment_moderation_operations(comment_id,created_at_ms,operation_id);
CREATE UNIQUE INDEX community_comment_operations_actor_key
  ON community_comment_operations(actor_id,idempotency_key);
CREATE INDEX community_comment_operations_comment_applied_order
  ON community_comment_operations(comment_id,applied,created_at_ms DESC,operation_id DESC);
CREATE UNIQUE INDEX community_comment_rate_window_key
  ON community_comment_rate_windows(actor_id,action,window_start_ms);
CREATE INDEX community_comment_states_public
  ON community_comment_states(comment_id,first_published_at_ms)
  WHERE status='published';
CREATE INDEX community_comments_own_order
  ON community_comments(author_id,post_id,created_at_ms DESC,id DESC);
CREATE INDEX community_comments_replies_order
  ON community_comments(thread_root_id,created_at_ms ASC,id ASC)
  WHERE thread_root_id IS NOT NULL;
CREATE INDEX community_comments_roots_order
  ON community_comments(post_id,created_at_ms DESC,id DESC)
  WHERE thread_root_id IS NULL;
CREATE INDEX community_moderation_audit_action
  ON community_moderation_audit(action,created_at_ms,operation_id);
CREATE INDEX community_moderation_audit_actor
  ON community_moderation_audit(actor_id,created_at_ms,operation_id);
CREATE INDEX community_moderation_audit_applied
  ON community_moderation_audit(created_at_ms,operation_id);
CREATE INDEX community_moderation_audit_target
  ON community_moderation_audit(post_id,created_at_ms,operation_id);
CREATE INDEX community_moderation_filter
  ON community_post_states(status,review_state,legacy_incomplete,post_id);
CREATE INDEX community_moderation_submitted
  ON community_post_states(submitted_at_ms,post_id) WHERE status NOT IN ('draft','deleted');
CREATE INDEX community_post_edit_moderation_target_order
  ON community_post_edit_moderation_operations(post_id,created_at_ms DESC,operation_id DESC);
CREATE INDEX community_post_edit_operations_post_order
  ON community_post_edit_operations(post_id,created_at_ms DESC,operation_id DESC);
CREATE INDEX community_post_operations_actor ON community_post_operations(actor_id, created_at_ms DESC, operation_id DESC);
CREATE INDEX community_post_states_author_complete
  ON community_post_states(author_id,legacy_incomplete,status);
CREATE INDEX community_post_states_author_newest
  ON community_post_states(author_id,updated_at_ms DESC,post_id DESC);
CREATE INDEX community_post_states_public_newest
  ON community_post_states(published_at_ms DESC,post_id DESC) WHERE status='published';
CREATE INDEX community_report_audit_actor ON community_report_audit(actor_id,created_at_ms,operation_id);
CREATE INDEX community_report_audit_report ON community_report_audit(report_id,created_at_ms,operation_id);
CREATE UNIQUE INDEX community_report_operations_actor_key
  ON community_report_operations(actor_id,idempotency_key);
CREATE UNIQUE INDEX community_report_rate_window_key
  ON community_report_rate_windows(actor_id,window_start_ms);
CREATE UNIQUE INDEX community_reports_open_target
  ON community_reports(reporter_id,target_kind,target_id) WHERE state IN ('received','triaging');
CREATE INDEX community_reports_reporter ON community_reports(reporter_id,created_at_ms DESC,report_id DESC);
CREATE INDEX community_reports_state ON community_reports(state,created_at_ms DESC,report_id DESC);
CREATE INDEX community_reports_target ON community_reports(target_kind,target_id,created_at_ms DESC,report_id DESC);
CREATE INDEX content_safety_assessments_created_idx ON content_safety_assessments (created_at DESC, id DESC);
CREATE INDEX content_safety_assessments_target_idx
  ON content_safety_assessments (target_kind, target_id, created_at DESC);
CREATE INDEX content_safety_jobs_status_idx ON content_safety_jobs (status, created_at);
CREATE INDEX idx_admin_audit_logs_created ON admin_audit_logs(created_at DESC, audit_id DESC);
CREATE INDEX idx_external_video_refs_owner ON external_video_refs(owner_id, created_at DESC);
CREATE INDEX idx_live_photo_assets_state ON live_photo_assets(motion_state, upload_expires_at);
CREATE INDEX idx_media_assets_owner_created ON media_assets(owner_id, created_at DESC, asset_id DESC);
CREATE INDEX idx_media_assets_state_expires ON media_assets(state, upload_expires_at);
CREATE INDEX idx_media_dlq_failed_at ON media_dlq_events(failed_at DESC, dlq_id DESC);
CREATE INDEX idx_media_dlq_task ON media_dlq_events(task_id, failed_at DESC);
CREATE INDEX idx_media_outbox_asset ON media_outbox_events(asset_id, created_at DESC);
CREATE INDEX idx_media_outbox_state_next_run ON media_outbox_events(state, next_run_at, created_at);
CREATE INDEX idx_motion_admin_audit_logs_actor_action ON motion_admin_audit_logs(actor_id, action, created_at DESC);
CREATE INDEX idx_motion_admin_audit_logs_created ON motion_admin_audit_logs(created_at DESC, audit_id DESC);
CREATE INDEX idx_motion_attempts_asset ON motion_attempts(asset_id, status);
CREATE INDEX idx_motion_attempts_user_week ON motion_attempts(user_did, week_key, status);
CREATE UNIQUE INDEX idx_motion_quota_consume_asset ON motion_quota_ledger(asset_id)
WHERE entry_kind='consume' AND asset_id IS NOT NULL;
CREATE INDEX idx_motion_quota_ledger_user_week ON motion_quota_ledger(user_did, week_key, entry_kind);
CREATE INDEX idx_post_revision_attachments_asset_post ON post_revision_attachments(asset_id, post_id);
CREATE INDEX idx_post_revision_external_videos_ref_post ON post_revision_external_videos(ref_id, post_id);
CREATE INDEX performances_city ON performances(city_id, id);
CREATE INDEX posts_moderation_performance ON posts(performance_id,id);
CREATE INDEX posts_performance_public_newest ON posts(performance_id, published_at_ms DESC, id DESC) WHERE status = 'published';
CREATE INDEX posts_public_newest ON posts(published_at_ms DESC, id DESC) WHERE status = 'published';
CREATE INDEX site_admin_key_projection_actor_idx ON site_admin_key_projection(site_key, actor_id, accepted_at_ms);
CREATE INDEX site_authz_grant_projection_user_idx ON site_authz_grant_projection(site_key, user_id, capability);
CREATE INDEX site_authz_projection_user_idx ON site_authz_projection(site_key, user_id);
CREATE INDEX IF NOT EXISTS idx_site_content_safety_audit_created ON site_content_safety_audit(created_at DESC, audit_id DESC);
CREATE INDEX IF NOT EXISTS idx_site_content_safety_audit_target ON site_content_safety_audit(target_kind, target_id, created_at DESC, audit_id DESC);
CREATE INDEX site_step_up_consumptions_actor_idx ON site_step_up_consumptions(site_key, actor_id, idempotency_key);

-- Views
CREATE VIEW community_legacy_draft_candidates AS
SELECT p.id FROM posts p JOIN post_revisions r ON r.post_id=p.id AND r.revision=p.current_revision
JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=p.current_revision
WHERE p.status='draft' AND p.deleted_at_ms IS NULL AND p.published_at_ms IS NULL AND p.approved_revision IS NULL
  AND rr.state='pending_review' AND rr.reviewed_at_ms IS NULL
  AND r.created_at_ms>=p.created_at_ms AND r.created_at_ms<=p.updated_at_ms
  AND r.attachments_json='[]' AND length(r.body)<=5000
  AND (r.cover_spec_json IS NULL OR (json_extract(r.cover_spec_json,'$.schemaVersion')=1
    AND json_extract(r.cover_spec_json,'$.templateVersion')=1 AND json_extract(r.cover_spec_json,'$.fontVersion')=1
    AND (SELECT count(*) FROM json_each(r.cover_spec_json))=10))
  AND NOT EXISTS(SELECT 1 FROM community_post_operations o WHERE o.post_id=p.id
    AND o.response_revision=p.current_revision AND o.intent='submit_for_review');
CREATE VIEW community_moderation_execution_proofs AS
  SELECT c.operation_id,c.actor_id,c.actor_role,c.session_public_id,c.iam_revision,c.authz_revision,
    c.idempotency_key,c.command_digest,c.manifest_json,c.consumed_at_ms,c.verified_at_ms,c.proof_expires_at_ms
  FROM site_step_up_consumptions c
  WHERE c.site_key='hengshan-park'
  UNION ALL
  SELECT x.operation_id,p.actor_id,p.actor_role,p.session_public_id,p.iam_revision,p.authz_revision,
    i.child_key,x.child_digest,x.child_manifest,x.created_at_ms,c.verified_at_ms,c.proof_expires_at_ms
  FROM community_batch_child_evidence x JOIN community_moderation_batches p ON p.operation_id=x.parent_id
    JOIN community_batch_items i ON i.parent_id=x.parent_id AND i.ordinal=x.ordinal
    JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.reference=x.reference AND c.operation_id=p.operation_id;
CREATE VIEW community_post_invalid_state AS
SELECT s.post_id
FROM community_post_states s
JOIN posts p ON p.id=s.post_id
LEFT JOIN community_submission_policies sp
  ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision
LEFT JOIN post_revision_reviews rr
  ON rr.post_id=s.post_id AND rr.revision=s.content_revision
WHERE s.author_id<>p.author_id
  OR (s.legacy_incomplete=0 AND (
    s.content_revision IS NULL
    OR s.updated_at_ms<p.created_at_ms
    OR (s.submitted_at_ms IS NOT NULL AND (
      s.submitted_at_ms<p.created_at_ms
      OR s.submitted_at_ms>s.updated_at_ms))
    OR (s.reviewed_at_ms IS NOT NULL AND (
      s.submitted_at_ms IS NULL
      OR s.reviewed_at_ms<s.submitted_at_ms
      OR s.reviewed_at_ms>s.updated_at_ms))
    OR (s.published_at_ms IS NOT NULL AND (
      s.published_at_ms<p.created_at_ms
      OR s.published_at_ms>s.updated_at_ms))
    OR (s.review_state='not_submitted' AND (
      s.submitted_at_ms IS NOT NULL OR s.reviewed_at_ms IS NOT NULL
      OR s.author_feedback IS NOT NULL OR sp.post_id IS NOT NULL))
    OR (s.review_state<>'not_submitted' AND (
      sp.post_id IS NULL OR s.submitted_at_ms IS NULL
      OR sp.submitted_at_ms<>s.submitted_at_ms))
    OR (s.review_state IN ('approved','rejected') AND (
      s.reviewed_at_ms IS NULL OR rr.state<>s.review_state
      OR rr.reviewed_at_ms<>s.reviewed_at_ms))
    OR (s.review_state='rejected' AND (
      s.author_feedback IS NULL OR length(s.author_feedback)<1))
    OR (s.publication_rule IS NULL AND (
      (s.status='published' AND (
        s.public_revision<>s.content_revision
        OR s.public_revision IS NULL OR s.publication_basis IS NULL
        OR s.published_at_ms IS NULL))
      OR (s.status<>'published' AND s.public_revision IS NOT NULL)))
    OR (s.publication_rule='reviewed_replacement' AND (
      s.published_at_ms IS NULL
      OR (s.status='published' AND (
        s.public_revision IS NULL OR s.publication_basis IS NULL
        OR (s.review_state='approved'
          AND (s.public_revision<>s.content_revision
            OR s.publication_basis<>'human_approved'))
        OR (s.review_state<>'approved'
          AND s.public_revision>=s.content_revision)))
      OR (s.status='hidden' AND (
        s.public_revision IS NOT NULL OR s.publication_basis IS NOT NULL))))
  ));

-- Triggers
CREATE TRIGGER community_appeal_admin_apply AFTER INSERT ON community_appeal_admin_operations
BEGIN
  -- 1a. appeals:review (uphold) on post: rejected -> approved/published.
  UPDATE post_revision_reviews
    SET state='approved', reviewed_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND post_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND revision=NEW.target_expected_content_revision
      AND state='rejected';
  SELECT CASE WHEN NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal review post transition incomplete') END;

  UPDATE posts
    SET approved_revision=NEW.target_expected_content_revision,
      status='published',
      published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id);

  UPDATE community_post_states
    SET state_revision=state_revision+1,
      status='published',
      review_state='approved',
      public_revision=content_revision,
      publication_basis=CASE
        WHEN publication_rule='reviewed_replacement' THEN 'human_approved'
        WHEN (SELECT sp.mode FROM community_submission_policies sp
          WHERE sp.post_id=community_post_states.post_id AND sp.content_revision=community_post_states.content_revision)='post_moderation'
        THEN 'post_moderation_policy'
        ELSE 'human_approved' END,
      published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
      reviewed_at_ms=NEW.created_at_ms,
      author_feedback=NULL,
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND post_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND content_revision=NEW.target_expected_content_revision
      AND state_revision=NEW.target_expected_state_revision;
  SELECT CASE WHEN NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal review post state incomplete') END;

  -- 1b. appeals:review (uphold) on comment: rejected -> approved (via updated 0016 review_apply trigger).
  UPDATE community_comment_revision_reviews
    SET review_state='approved', reviewed_at_ms=NEW.created_at_ms, author_feedback=NULL
    WHERE NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND comment_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND content_revision=NEW.target_expected_content_revision
      AND review_state='rejected';
  SELECT CASE WHEN NEW.action='appeals:review' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal review comment transition incomplete') END;

  -- 2a. appeals:resolve (uphold) on post: restore held_public_revision & lift staff_hide_hold.
  UPDATE posts
    SET approved_revision=CASE
        WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=posts.id AND h.hold_kind='staff_hide_hold')='approved'
        THEN (SELECT held_public_revision FROM community_post_holds WHERE post_id=posts.id AND hold_kind='staff_hide_hold')
        ELSE approved_revision END,
      status=CASE
        WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=posts.id AND h.hold_kind='staff_hide_hold')='approved'
        THEN 'published' ELSE 'pending_review' END,
      published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id);

  UPDATE community_post_states
    SET state_revision=state_revision+1,
      status='published',
      public_revision=(SELECT held_public_revision FROM community_post_holds WHERE post_id=community_post_states.post_id AND hold_kind='staff_hide_hold'),
      publication_basis=CASE
        WHEN EXISTS(SELECT 1 FROM community_post_holds h JOIN community_post_revision_rules prr ON prr.post_id=h.post_id AND prr.content_revision=h.held_public_revision WHERE h.post_id=community_post_states.post_id AND h.hold_kind='staff_hide_hold')
        THEN 'human_approved'
        WHEN (SELECT sp.mode FROM community_post_holds h JOIN community_submission_policies sp ON sp.post_id=h.post_id AND sp.content_revision=h.held_public_revision WHERE h.post_id=community_post_states.post_id AND h.hold_kind='staff_hide_hold')='post_moderation'
        THEN 'post_moderation_policy'
        ELSE 'human_approved' END,
      published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND post_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND content_revision=NEW.target_expected_content_revision
      AND state_revision=NEW.target_expected_state_revision
      AND status='hidden';
  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal resolve post state incomplete') END;

  DELETE FROM community_post_holds
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND post_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND hold_kind='staff_hide_hold';
  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='post'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal resolve post hold lift incomplete') END;

  -- 2b. appeals:resolve (uphold) on comment: exact 0021 E5 restore sequence.
  UPDATE community_comment_states
    SET state_revision=state_revision+1, status='published',
      public_revision=coalesce(
        (SELECT held_public_revision FROM community_comment_holds
          WHERE comment_id=community_comment_states.comment_id AND hold_kind='staff_hide_hold'),
        (SELECT content_revision FROM community_comment_write_states
          WHERE comment_id=community_comment_states.comment_id)),
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND comment_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id);
  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal resolve comment projection incomplete') END;

  DELETE FROM community_comment_holds
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND comment_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND hold_kind='staff_hide_hold';
  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal resolve comment hold lift incomplete') END;

  UPDATE community_comment_write_states
    SET state_revision=state_revision+1, status='published',
      public_revision=(SELECT public_revision FROM community_comment_states WHERE comment_id=community_comment_write_states.comment_id),
      publication_basis=CASE
        WHEN (SELECT public_revision FROM community_comment_states WHERE comment_id=community_comment_write_states.comment_id) IS NOT NULL
          AND (SELECT public_revision FROM community_comment_states WHERE comment_id=community_comment_write_states.comment_id) <> content_revision
        THEN CASE WHEN (SELECT review_state FROM community_comment_revision_reviews
              WHERE comment_id=community_comment_write_states.comment_id
                AND content_revision=(SELECT public_revision FROM community_comment_states
                  WHERE comment_id=community_comment_write_states.comment_id))='approved'
          THEN 'human_approved' ELSE 'post_moderation_policy' END
        WHEN review_state='approved' THEN 'human_approved'
        ELSE 'post_moderation_policy' END,
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND comment_id=(SELECT target_id FROM community_appeals WHERE appeal_id=NEW.appeal_id)
      AND content_revision=NEW.target_expected_content_revision
      AND state_revision=NEW.target_expected_state_revision
      AND status='hidden';
  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold'
      AND (SELECT target_kind FROM community_appeals WHERE appeal_id=NEW.appeal_id)='comment'
      AND changes()<>1
    THEN RAISE(ABORT,'appeal resolve comment state incomplete') END;

  -- Recalculate posts.comment_count whenever uphold changes public visibility.
  UPDATE posts SET comment_count=(
    (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      WHERE rc.post_id=posts.id AND rc.thread_root_id IS NULL AND rs.status='published' AND rs.public_revision IS NOT NULL)
    + (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      JOIN community_comments rroot ON rroot.id=rc.thread_root_id
      JOIN community_comment_states rroots ON rroots.comment_id=rroot.id
      WHERE rroot.post_id=posts.id AND rroot.thread_root_id IS NULL AND rc.post_id=rroot.post_id
        AND rroots.status IN ('published','deleted','hidden')
        AND rs.status='published' AND rs.public_revision IS NOT NULL)
  ) WHERE NEW.decision='uphold'
      AND id=(SELECT post_id FROM community_appeals WHERE appeal_id=NEW.appeal_id);

  -- 3. Update appeal case state.
  UPDATE community_appeals
    SET state=CASE
        WHEN NEW.action='appeals:triage' THEN 'under_review'
        WHEN NEW.decision='uphold' THEN 'upheld'
        ELSE 'dismissed' END,
      decision=CASE
        WHEN NEW.action='appeals:triage' THEN NULL
        ELSE NEW.decision END,
      state_revision=state_revision+1,
      resolution_note=CASE WHEN NEW.action='appeals:triage' THEN NULL ELSE NEW.reason END,
      disposition_ref=CASE WHEN NEW.action='appeals:triage' THEN NULL ELSE NEW.operation_id END,
      decided_at_ms=CASE WHEN NEW.action='appeals:triage' THEN NULL ELSE NEW.created_at_ms END,
      updated_at_ms=NEW.created_at_ms
    WHERE appeal_id=NEW.appeal_id
      AND content_revision=NEW.expected_content_revision
      AND state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'appeal state update incomplete') END;

  -- 4. Authoritative appeal audit.
  INSERT INTO community_appeal_audit(
    operation_id,source_kind,actor_id,action,appeal_id,decision,state,
    content_revision,state_revision,note,reason,created_at_ms
  )
    SELECT NEW.operation_id,'appeal_admin',NEW.actor_id,NEW.action,a.appeal_id,
      NEW.decision,a.state,a.content_revision,a.state_revision,
      NEW.note,NEW.reason,NEW.created_at_ms
    FROM community_appeals a WHERE a.appeal_id=NEW.appeal_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'appeal audit incomplete') END;

  -- 5. Receipt (frozen AppealActionReceipt shape).
  UPDATE community_appeal_admin_operations
    SET applied=1, receipt_json=(
      SELECT json_object(
        'contractVersion','lwcc.community.v2',
        'schemaVersion','lwcc.appeals.v1',
        'operationId',NEW.operation_id,
        'action',NEW.action,
        'appealId',a.appeal_id,
        'actorId',NEW.actor_id,
        'target',CASE a.target_kind
          WHEN 'post' THEN json_object('kind','post','postId',a.target_id)
          ELSE json_object('kind','comment','commentId',a.target_id) END,
        'decisionKind',a.decision_kind,
        'decision',NEW.decision,
        'state',a.state,
        'contentRevision',a.content_revision,
        'stateRevision',a.state_revision,
        'targetStatus',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.status FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.status FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'targetReviewState',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.review_state FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.review_state FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'targetContentRevision',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.content_revision FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.content_revision FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'targetStateRevision',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.state_revision FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.state_revision FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'targetPublicRevision',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.public_revision FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.public_revision FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'targetPublicationBasis',CASE a.target_kind
          WHEN 'post' THEN (SELECT s.publication_basis FROM community_post_states s WHERE s.post_id=a.target_id)
          ELSE (SELECT cws.publication_basis FROM community_comment_write_states cws WHERE cws.comment_id=a.target_id) END,
        'appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
        'replayed',json('false')
      )
      FROM community_appeals a WHERE a.appeal_id=NEW.appeal_id
    )
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'appeal admin receipt incomplete') END;
END;
CREATE TRIGGER community_appeal_admin_operation_guard BEFORE INSERT ON community_appeal_admin_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'appeal admin operation must start unapplied') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_v2_post_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_comment_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_comment_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_report_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_report_triage_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'appeal admin key conflict') END;

  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT NEW.action
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'appeal'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.appeal_id
    OR json_extract(NEW.manifest_json,'$.command.expectedContentRevision') IS NOT NEW.expected_content_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedStateRevision') IS NOT NEW.expected_state_revision
    OR (NEW.action='appeals:triage' AND json_extract(NEW.manifest_json,'$.command.note') IS NOT NEW.note)
    OR (NEW.action IN ('appeals:review','appeals:resolve') AND (
      json_extract(NEW.manifest_json,'$.command.decision') IS NOT NEW.decision
      OR json_extract(NEW.manifest_json,'$.command.reason') IS NOT NEW.reason
      OR json_extract(NEW.manifest_json,'$.command.targetExpectedContentRevision') IS NOT NEW.target_expected_content_revision
      OR json_extract(NEW.manifest_json,'$.command.targetExpectedStateRevision') IS NOT NEW.target_expected_state_revision
      OR json_extract(NEW.manifest_json,'$.command.expectedPolicyRevision') IS NOT NEW.expected_policy_revision
      OR json_extract(NEW.manifest_json,'$.command.expectedGlobalModerationRevision') IS NOT NEW.expected_global_revision
    ))
    THEN RAISE(ABORT,'appeal admin proof context mismatch') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'appeal admin authorization changed') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_step_up_consumptions c
    WHERE c.site_key='hengshan-park' AND c.operation_id=NEW.operation_id AND c.actor_id=NEW.actor_id AND c.actor_role=NEW.actor_role
      AND c.session_public_id=NEW.session_public_id AND c.iam_revision=NEW.iam_revision AND c.authz_revision=NEW.authz_revision
      AND c.idempotency_key=NEW.idempotency_key AND c.command_digest=NEW.command_digest AND c.manifest_json=NEW.manifest_json
      AND c.consumed_at_ms=NEW.created_at_ms AND c.proof_expires_at_ms>NEW.created_at_ms)
    THEN RAISE(ABORT,'appeal admin proof context mismatch') END;

  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.actor_role<>'admin'
    THEN RAISE(ABORT,'appeal admin forbidden') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_appeals a
    JOIN site_authz_grant_projection g ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id
      AND g.capability=CASE NEW.action WHEN 'appeals:resolve' THEN 'content:hide' ELSE 'content:review' END
    WHERE a.appeal_id=NEW.appeal_id
      AND a.appellant_id<>NEW.actor_id
      AND NEW.actor_id<>CASE a.target_kind
        WHEN 'post' THEN (SELECT p.author_id FROM posts p WHERE p.id=a.target_id)
        ELSE (SELECT c.author_id FROM community_comments c WHERE c.id=a.target_id) END
      AND (g.global_scope=1 OR g.resource_id=a.performance_id))
    THEN RAISE(ABORT,'appeal admin forbidden') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_appeals a
    WHERE a.appeal_id=NEW.appeal_id
      AND a.content_revision=NEW.expected_content_revision
      AND a.state_revision=NEW.expected_state_revision
      AND (
        (NEW.action='appeals:triage' AND a.state='submitted')
        OR (NEW.action='appeals:review' AND a.decision_kind='rejected' AND a.state IN ('submitted','under_review'))
        OR (NEW.action='appeals:resolve' AND a.decision_kind='hidden' AND a.state IN ('submitted','under_review'))
      ))
    THEN RAISE(ABORT,'appeal admin revision conflict') END;

  SELECT CASE WHEN NEW.action='appeals:triage' AND EXISTS(SELECT 1 FROM community_appeals a
    WHERE a.appeal_id=NEW.appeal_id AND (
      (a.target_kind='post' AND EXISTS(SELECT 1 FROM posts p LEFT JOIN community_post_states s ON s.post_id=p.id
        LEFT JOIN community_post_holds h ON h.post_id=p.id
        WHERE p.id=a.target_id AND (p.status='deleted' OR p.deleted_at_ms IS NOT NULL OR s.status='deleted' OR h.hold_kind='author_delete_hold')))
      OR (a.target_kind='comment' AND EXISTS(SELECT 1 FROM community_comments c JOIN community_comment_write_states s ON s.comment_id=c.id
        LEFT JOIN community_comment_holds h ON h.comment_id=c.id
        WHERE c.id=a.target_id AND (s.status='deleted' OR s.deleted_at_ms IS NOT NULL OR h.hold_kind='hidden_root_suppression')))
    ))
    THEN RAISE(ABORT,'appeal admin revision conflict') END;

  SELECT CASE WHEN NEW.action='appeals:review' AND NEW.decision='uphold' AND NOT EXISTS(
    SELECT 1 FROM community_appeals a
    JOIN performance_ugc_policies pp ON pp.performance_id=a.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE a.appeal_id=NEW.appeal_id
      AND pp.revision=NEW.expected_policy_revision
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
      AND g.singleton=1 AND g.revision=NEW.expected_global_revision
      AND (
        (a.target_kind='post' AND EXISTS(
          SELECT 1 FROM posts p
          JOIN community_post_states s ON s.post_id=p.id
          JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=s.content_revision
          JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=s.content_revision
          JOIN community_submission_policies sp ON sp.post_id=p.id AND sp.content_revision=s.content_revision
          WHERE p.id=a.target_id AND p.deleted_at_ms IS NULL AND p.status<>'deleted'
            AND s.legacy_incomplete=0 AND s.status<>'deleted' AND s.status<>'hidden'
            AND NOT EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=p.id AND h.hold_kind='author_delete_hold')
            AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=p.author_id AND (uc.denied=1 OR uc.sync_state<>'completed'))
            AND p.current_revision=s.content_revision
            AND s.content_revision=a.decision_content_revision
            AND s.content_revision=NEW.target_expected_content_revision
            AND s.state_revision=NEW.target_expected_state_revision
            AND s.review_state='rejected' AND rr.state='rejected'
            AND pr.attachments_json='[]'
        ))
        OR (a.target_kind='comment' AND EXISTS(
          SELECT 1 FROM community_comments c
          JOIN community_comment_write_states s ON s.comment_id=c.id
          JOIN community_comment_revision_reviews crr ON crr.comment_id=c.id AND crr.content_revision=s.content_revision
          JOIN posts p ON p.id=c.post_id
          JOIN community_post_states ps ON ps.post_id=p.id
          WHERE c.id=a.target_id AND s.status<>'deleted' AND s.deleted_at_ms IS NULL AND s.status<>'hidden'
            AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id)
            AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=c.author_id AND (uc.denied=1 OR uc.sync_state<>'completed'))
            AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
            AND ps.status='published' AND ps.published_at_ms<=NEW.created_at_ms
            AND (c.thread_root_id IS NULL OR EXISTS(SELECT 1 FROM community_comments root
              WHERE root.id=c.thread_root_id AND root.post_id=c.post_id AND root.thread_root_id IS NULL))
            AND s.content_revision=a.decision_content_revision
            AND s.content_revision=NEW.target_expected_content_revision
            AND s.state_revision=NEW.target_expected_state_revision
            AND s.review_state='rejected' AND crr.review_state='rejected'
        ))
      )
  ) THEN RAISE(ABORT,'appeal admin revision conflict') END;

  SELECT CASE WHEN NEW.action='appeals:resolve' AND NEW.decision='uphold' AND NOT EXISTS(
    SELECT 1 FROM community_appeals a
    JOIN performance_ugc_policies pp ON pp.performance_id=a.performance_id
    WHERE a.appeal_id=NEW.appeal_id
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
      AND (
        (a.target_kind='post' AND EXISTS(
          SELECT 1 FROM posts p
          JOIN community_post_states s ON s.post_id=p.id
          JOIN community_post_holds h ON h.post_id=p.id AND h.hold_kind='staff_hide_hold'
          JOIN post_revisions hr ON hr.post_id=p.id AND hr.revision=h.held_public_revision
          JOIN post_revision_reviews hrr ON hrr.post_id=p.id AND hrr.revision=h.held_public_revision
          JOIN community_submission_policies hsp ON hsp.post_id=p.id AND hsp.content_revision=h.held_public_revision
          WHERE p.id=a.target_id AND p.deleted_at_ms IS NULL AND p.status<>'deleted'
            AND s.legacy_incomplete=0 AND s.status='hidden'
            AND NOT EXISTS(SELECT 1 FROM community_post_holds h2 WHERE h2.post_id=p.id AND h2.hold_kind='author_delete_hold')
            AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=p.author_id AND (uc.denied=1 OR uc.sync_state<>'completed'))
            AND p.current_revision=s.content_revision
            AND s.content_revision=NEW.target_expected_content_revision
            AND s.state_revision=NEW.target_expected_state_revision
            AND h.held_public_revision IS NOT NULL
            AND (s.publication_rule IS NOT NULL OR h.held_public_revision=s.content_revision)
            AND h.held_public_revision<=s.content_revision
            AND hr.attachments_json='[]'
            AND (hrr.state='approved' OR (hrr.state='pending_review' AND hsp.mode='post_moderation'))
        ))
        OR (a.target_kind='comment' AND EXISTS(
          SELECT 1 FROM community_comments c
          JOIN community_comment_write_states s ON s.comment_id=c.id
          JOIN community_comment_holds h ON h.comment_id=c.id AND h.hold_kind='staff_hide_hold'
          JOIN posts p ON p.id=c.post_id
          JOIN community_post_states ps ON ps.post_id=p.id
          WHERE c.id=a.target_id AND s.status='hidden' AND s.deleted_at_ms IS NULL
            AND NOT EXISTS(SELECT 1 FROM community_comment_holds h2 WHERE h2.comment_id=c.id AND h2.hold_kind='hidden_root_suppression')
            AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=c.author_id AND (uc.denied=1 OR uc.sync_state<>'completed'))
            AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
            AND ps.status='published' AND ps.published_at_ms<=NEW.created_at_ms
            AND (c.thread_root_id IS NULL OR EXISTS(SELECT 1 FROM community_comments root
              WHERE root.id=c.thread_root_id AND root.post_id=c.post_id AND root.thread_root_id IS NULL))
            AND s.content_revision=NEW.target_expected_content_revision
            AND s.state_revision=NEW.target_expected_state_revision
        ))
      )
  ) THEN RAISE(ABORT,'appeal admin revision conflict') END;
END;
CREATE TRIGGER community_appeal_admin_operation_no_delete BEFORE DELETE ON community_appeal_admin_operations
BEGIN SELECT RAISE(ABORT,'immutable appeal admin operation'); END;
CREATE TRIGGER community_appeal_admin_operation_no_update BEFORE UPDATE ON community_appeal_admin_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.actor_role IS NOT OLD.actor_role OR NEW.session_public_id IS NOT OLD.session_public_id
  OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.command_digest IS NOT OLD.command_digest
  OR NEW.manifest_json IS NOT OLD.manifest_json OR NEW.action IS NOT OLD.action
  OR NEW.appeal_id IS NOT OLD.appeal_id OR NEW.decision IS NOT OLD.decision
  OR NEW.expected_content_revision IS NOT OLD.expected_content_revision
  OR NEW.expected_state_revision IS NOT OLD.expected_state_revision
  OR NEW.target_expected_content_revision IS NOT OLD.target_expected_content_revision
  OR NEW.target_expected_state_revision IS NOT OLD.target_expected_state_revision
  OR NEW.expected_policy_revision IS NOT OLD.expected_policy_revision
  OR NEW.expected_global_revision IS NOT OLD.expected_global_revision
  OR NEW.note IS NOT OLD.note OR NEW.reason IS NOT OLD.reason
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'immutable appeal admin operation'); END;
CREATE TRIGGER community_appeal_audit_insert_guard BEFORE INSERT ON community_appeal_audit
WHEN NOT (
  (NEW.source_kind='appeal_admin' AND EXISTS(SELECT 1 FROM community_appeal_admin_operations o
    JOIN community_appeals a ON a.appeal_id=o.appeal_id
    WHERE o.operation_id=NEW.operation_id AND o.applied=0
      AND o.actor_id=NEW.actor_id AND o.action=NEW.action AND o.appeal_id=NEW.appeal_id
      AND o.decision=NEW.decision AND a.state=NEW.state
      AND a.content_revision=NEW.content_revision AND a.state_revision=NEW.state_revision
      AND a.state_revision=o.expected_state_revision+1
      AND NEW.note IS o.note AND NEW.reason IS o.reason AND NEW.created_at_ms=o.created_at_ms))
  OR (NEW.source_kind='post_restore' AND EXISTS(SELECT 1 FROM community_moderation_operations o
    JOIN community_appeals a ON a.appeal_id=o.disposition_ref
    WHERE o.operation_id=NEW.operation_id AND o.applied=0 AND o.action='posts:restore'
      AND o.actor_id=NEW.actor_id AND NEW.action='posts:restore'
      AND a.appeal_id=NEW.appeal_id AND a.disposition_ref=o.operation_id
      AND NEW.decision='uphold' AND NEW.state='upheld' AND a.state='upheld'
      AND a.content_revision=NEW.content_revision AND a.state_revision=NEW.state_revision
      AND NEW.note IS NULL AND NEW.reason=o.reason AND NEW.created_at_ms=o.created_at_ms))
  OR (NEW.source_kind='post_edit_restore' AND EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o
    JOIN community_appeals a ON a.appeal_id=o.disposition_ref
    WHERE o.operation_id=NEW.operation_id AND o.action='posts:restore'
      AND o.actor_id=NEW.actor_id AND NEW.action='posts:restore'
      AND a.appeal_id=NEW.appeal_id AND a.disposition_ref=o.operation_id
      AND NEW.decision='uphold' AND NEW.state='upheld' AND a.state='upheld'
      AND a.content_revision=NEW.content_revision AND a.state_revision=NEW.state_revision
      AND NEW.note IS NULL AND NEW.reason=o.reason AND NEW.created_at_ms=o.created_at_ms))
  OR (NEW.source_kind='comment_restore' AND EXISTS(SELECT 1 FROM community_comment_moderation_operations o
    JOIN community_appeals a ON a.appeal_id=o.disposition_ref
    WHERE o.operation_id=NEW.operation_id AND o.applied=0 AND o.action='comments:restore'
      AND o.actor_id=NEW.actor_id AND NEW.action='comments:restore'
      AND a.appeal_id=NEW.appeal_id AND a.disposition_ref=o.operation_id
      AND NEW.decision='uphold' AND NEW.state='upheld' AND a.state='upheld'
      AND a.content_revision=NEW.content_revision AND a.state_revision=NEW.state_revision
      AND NEW.note IS NULL AND NEW.reason=o.reason AND NEW.created_at_ms=o.created_at_ms))
)
BEGIN SELECT RAISE(ABORT,'invalid appeal audit'); END;
CREATE TRIGGER community_appeal_audit_no_delete BEFORE DELETE ON community_appeal_audit
BEGIN SELECT RAISE(ABORT,'immutable appeal audit'); END;
CREATE TRIGGER community_appeal_audit_no_update BEFORE UPDATE ON community_appeal_audit
BEGIN SELECT RAISE(ABORT,'immutable appeal audit'); END;
CREATE TRIGGER community_appeal_insert_guard BEFORE INSERT ON community_appeals
WHEN NOT EXISTS(SELECT 1 FROM community_appeal_operations o
  WHERE o.applied=0 AND o.appeal_id=NEW.appeal_id
    AND o.target_kind=NEW.target_kind AND o.target_id=NEW.target_id
    AND o.post_id=NEW.post_id AND o.performance_id=NEW.performance_id
    AND o.actor_id=NEW.appellant_id AND o.decision_kind=NEW.decision_kind
    AND o.decision_content_revision=NEW.decision_content_revision
    AND o.decision_state_revision=NEW.decision_state_revision
    AND o.decision_at_ms=NEW.decision_at_ms
    AND o.reason=NEW.reason AND o.explanation=NEW.explanation
    AND NEW.state='submitted' AND NEW.decision IS NULL
    AND NEW.content_revision=1 AND NEW.state_revision=1
    AND NEW.resolution_note IS NULL AND NEW.disposition_ref IS NULL
    AND NEW.created_at_ms=o.created_at_ms AND NEW.updated_at_ms=o.created_at_ms
    AND NEW.decided_at_ms IS NULL AND NEW.deadline_at_ms=o.decision_at_ms+1209600000)
BEGIN SELECT RAISE(ABORT,'appeal insert requires unapplied operation'); END;
CREATE TRIGGER community_appeal_key_batch_guard BEFORE INSERT ON community_moderation_batches
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_batch_item_guard BEFORE INSERT ON community_batch_items
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_comment_op_guard BEFORE INSERT ON community_comment_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_post_edit_guard BEFORE INSERT ON community_post_edit_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_post_guard BEFORE INSERT ON community_post_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_report_op_guard BEFORE INSERT ON community_report_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_report_triage_guard BEFORE INSERT ON community_report_triage_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_key_v2_post_guard BEFORE INSERT ON community_v2_post_operations
WHEN EXISTS(SELECT 1 FROM community_appeal_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;
CREATE TRIGGER community_appeal_no_delete BEFORE DELETE ON community_appeals
BEGIN SELECT RAISE(ABORT,'appeal must be retained'); END;
CREATE TRIGGER community_appeal_operation_apply AFTER INSERT ON community_appeal_operations
BEGIN
  INSERT INTO public_authors(id,display_name,profile_revision,updated_at_ms)
    VALUES(NEW.actor_id,NEW.actor_display_name,1,NEW.created_at_ms)
    ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,updated_at_ms=excluded.updated_at_ms,
      profile_revision=public_authors.profile_revision
        +CASE WHEN public_authors.display_name IS excluded.display_name THEN 0 ELSE 1 END;

  INSERT INTO community_appeals(
    appeal_id,target_kind,target_id,post_id,performance_id,appellant_id,
    decision_kind,decision_content_revision,decision_state_revision,decision_at_ms,
    reason,explanation,state,decision,content_revision,state_revision,
    resolution_note,disposition_ref,created_at_ms,updated_at_ms,decided_at_ms,deadline_at_ms
  ) VALUES(
    NEW.appeal_id,NEW.target_kind,NEW.target_id,NEW.post_id,NEW.performance_id,NEW.actor_id,
    NEW.decision_kind,NEW.decision_content_revision,NEW.decision_state_revision,NEW.decision_at_ms,
    NEW.reason,NEW.explanation,'submitted',NULL,1,1,
    NULL,NULL,NEW.created_at_ms,NEW.created_at_ms,NULL,NEW.decision_at_ms+1209600000
  );

  INSERT INTO community_appeal_rate_windows(actor_id,window_start_ms,used_count,updated_at_ms)
    VALUES(NEW.actor_id,(NEW.created_at_ms/60000)*60000,1,NEW.created_at_ms)
    ON CONFLICT(actor_id,window_start_ms) DO UPDATE SET
      used_count=community_appeal_rate_windows.used_count+1,
      updated_at_ms=excluded.updated_at_ms;

  UPDATE community_appeal_operations
    SET applied=1,receipt_json=json_object(
      'contractVersion','lwcc.community.v2',
      'schemaVersion','lwcc.appeals.v1',
      'operationId',NEW.operation_id,
      'appealId',NEW.appeal_id,
      'appellantId',NEW.actor_id,
      'target',CASE NEW.target_kind
        WHEN 'post' THEN json_object('kind','post','postId',NEW.target_id)
        ELSE json_object('kind','comment','commentId',NEW.target_id) END,
      'decisionKind',NEW.decision_kind,
      'decisionContentRevision',NEW.decision_content_revision,
      'decisionStateRevision',NEW.decision_state_revision,
      'reason',NEW.reason,
      'state','submitted',
      'createdAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
      'deadlineAt',strftime('%Y-%m-%dT%H:%M:%fZ',(NEW.decision_at_ms+1209600000)/1000.0,'unixepoch'),
      'ratePolicyRevision',NEW.rate_policy_revision,
      'replayed',json('false')
    )
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'appeal operation receipt incomplete') END;
END;
CREATE TRIGGER community_appeal_operation_guard BEFORE INSERT ON community_appeal_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'appeal operation must start unapplied') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_appeal_admin_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_v2_post_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM site_step_up_consumptions WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_comment_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_comment_moderation_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_report_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_report_triage_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'appeal key conflict') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'appeal authorization changed') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM (
    SELECT revision,submit_limit FROM community_appeal_rate_policies ORDER BY revision DESC LIMIT 1
  ) p WHERE p.revision=NEW.expected_rate_policy_revision
    AND p.revision=NEW.rate_policy_revision AND p.submit_limit=NEW.rate_limit)
    THEN RAISE(ABORT,'appeal rate policy conflict') END;

  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_appeal_rate_windows w
    WHERE w.actor_id=NEW.actor_id AND w.window_start_ms=(NEW.created_at_ms/60000)*60000
      AND w.used_count>=NEW.rate_limit)
    THEN RAISE(ABORT,'appeal rate limit exceeded') END;

  SELECT CASE WHEN NEW.target_kind='post' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN community_post_states s ON s.post_id=p.id
    LEFT JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=s.content_revision
    LEFT JOIN community_post_holds h ON h.post_id=p.id
    WHERE p.id=NEW.target_id AND NEW.post_id=p.id AND p.performance_id=NEW.performance_id
      AND p.author_id=NEW.actor_id AND s.author_id=NEW.actor_id
      AND p.deleted_at_ms IS NULL AND p.status<>'deleted' AND s.status<>'deleted'
      AND s.legacy_incomplete=0 AND p.current_revision=s.content_revision
      AND (h.hold_kind IS NULL OR h.hold_kind<>'author_delete_hold')
      AND NEW.decision_content_revision=s.content_revision
      AND NEW.decision_state_revision=s.state_revision
      AND (
        (NEW.decision_kind='hidden' AND s.status='hidden'
          AND h.hold_kind='staff_hide_hold' AND h.held_public_revision IS NOT NULL
          AND NEW.decision_at_ms=h.created_at_ms)
        OR (NEW.decision_kind='rejected' AND s.status<>'hidden' AND s.review_state='rejected'
          AND rr.state='rejected' AND s.reviewed_at_ms IS NOT NULL
          AND NEW.decision_at_ms=s.reviewed_at_ms)
      )
  ) THEN RAISE(ABORT,'appeal target not appealable') END;

  SELECT CASE WHEN NEW.target_kind='comment' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    JOIN community_comment_revision_reviews crr ON crr.comment_id=c.id AND crr.content_revision=s.content_revision
    JOIN posts p ON p.id=c.post_id
    LEFT JOIN community_comment_holds h ON h.comment_id=c.id
    WHERE c.id=NEW.target_id AND c.post_id=NEW.post_id AND p.performance_id=NEW.performance_id
      AND c.author_id=NEW.actor_id AND s.author_id=NEW.actor_id
      AND p.status<>'deleted' AND p.deleted_at_ms IS NULL
      AND s.status<>'deleted' AND s.deleted_at_ms IS NULL
      AND NOT EXISTS(SELECT 1 FROM community_comment_holds hs WHERE hs.comment_id=c.id AND hs.hold_kind='hidden_root_suppression')
      AND NEW.decision_content_revision=s.content_revision
      AND NEW.decision_state_revision=s.state_revision
      AND (
        (NEW.decision_kind='hidden' AND s.status='hidden'
          AND h.hold_kind='staff_hide_hold' AND NEW.decision_at_ms=h.created_at_ms)
        OR (NEW.decision_kind='rejected' AND s.status<>'hidden' AND s.review_state='rejected'
          AND crr.review_state='rejected' AND s.reviewed_at_ms IS NOT NULL
          AND NEW.decision_at_ms=s.reviewed_at_ms)
      )
  ) THEN RAISE(ABORT,'appeal target not appealable') END;

  SELECT CASE WHEN NEW.created_at_ms<NEW.decision_at_ms
    OR NEW.created_at_ms>NEW.decision_at_ms+1209600000
    THEN RAISE(ABORT,'appeal deadline expired') END;
END;
CREATE TRIGGER community_appeal_operation_no_delete BEFORE DELETE ON community_appeal_operations
BEGIN SELECT RAISE(ABORT,'immutable appeal operation'); END;
CREATE TRIGGER community_appeal_operation_no_update BEFORE UPDATE ON community_appeal_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.actor_display_name IS NOT OLD.actor_display_name
  OR NEW.session_public_id IS NOT OLD.session_public_id OR NEW.iam_revision IS NOT OLD.iam_revision
  OR NEW.authz_revision IS NOT OLD.authz_revision OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.request_hash IS NOT OLD.request_hash OR NEW.appeal_id IS NOT OLD.appeal_id
  OR NEW.target_kind IS NOT OLD.target_kind OR NEW.target_id IS NOT OLD.target_id
  OR NEW.post_id IS NOT OLD.post_id OR NEW.performance_id IS NOT OLD.performance_id
  OR NEW.decision_kind IS NOT OLD.decision_kind
  OR NEW.decision_content_revision IS NOT OLD.decision_content_revision
  OR NEW.decision_state_revision IS NOT OLD.decision_state_revision
  OR NEW.decision_at_ms IS NOT OLD.decision_at_ms OR NEW.reason IS NOT OLD.reason
  OR NEW.explanation IS NOT OLD.explanation
  OR NEW.expected_rate_policy_revision IS NOT OLD.expected_rate_policy_revision
  OR NEW.rate_policy_revision IS NOT OLD.rate_policy_revision OR NEW.rate_limit IS NOT OLD.rate_limit
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'immutable appeal operation'); END;
CREATE TRIGGER community_appeal_rate_policy_guard BEFORE INSERT ON community_appeal_rate_policies
WHEN NEW.revision<>coalesce((SELECT max(revision) FROM community_appeal_rate_policies),0)+1
  OR (EXISTS(SELECT 1 FROM community_appeal_rate_policies)
    AND NEW.created_at_ms<(SELECT max(created_at_ms) FROM community_appeal_rate_policies))
BEGIN SELECT RAISE(ABORT,'invalid appeal rate policy version'); END;
CREATE TRIGGER community_appeal_rate_policy_no_delete BEFORE DELETE ON community_appeal_rate_policies
BEGIN SELECT RAISE(ABORT,'appeal rate policy is required'); END;
CREATE TRIGGER community_appeal_rate_policy_no_update BEFORE UPDATE ON community_appeal_rate_policies
BEGIN SELECT RAISE(ABORT,'appeal rate policy is immutable'); END;
CREATE TRIGGER community_appeal_rate_window_insert_guard BEFORE INSERT ON community_appeal_rate_windows
WHEN NEW.used_count<>1
  OR NOT EXISTS(SELECT 1 FROM community_appeal_operations o
    WHERE o.actor_id=NEW.actor_id AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms)
BEGIN SELECT RAISE(ABORT,'appeal rate window requires applied operation'); END;
CREATE TRIGGER community_appeal_rate_window_update_guard BEFORE UPDATE ON community_appeal_rate_windows
WHEN NEW.actor_id IS NOT OLD.actor_id OR NEW.window_start_ms IS NOT OLD.window_start_ms
  OR NEW.used_count<>OLD.used_count+1
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR NOT EXISTS(SELECT 1 FROM community_appeal_operations o
    WHERE o.actor_id=NEW.actor_id AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms
      AND NEW.used_count<=o.rate_limit)
BEGIN SELECT RAISE(ABORT,'invalid appeal rate window increment'); END;
CREATE TRIGGER community_appeal_state_update_guard BEFORE UPDATE ON community_appeals
WHEN NEW.appeal_id IS NOT OLD.appeal_id
  OR NEW.target_kind IS NOT OLD.target_kind
  OR NEW.target_id IS NOT OLD.target_id
  OR NEW.post_id IS NOT OLD.post_id
  OR NEW.performance_id IS NOT OLD.performance_id
  OR NEW.appellant_id IS NOT OLD.appellant_id
  OR NEW.decision_kind IS NOT OLD.decision_kind
  OR NEW.decision_content_revision IS NOT OLD.decision_content_revision
  OR NEW.decision_state_revision IS NOT OLD.decision_state_revision
  OR NEW.decision_at_ms IS NOT OLD.decision_at_ms
  OR NEW.reason IS NOT OLD.reason
  OR NEW.explanation IS NOT OLD.explanation
  OR NEW.content_revision IS NOT OLD.content_revision
  OR NEW.state_revision<>OLD.state_revision+1
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR NEW.deadline_at_ms IS NOT OLD.deadline_at_ms
  OR NOT (
    EXISTS(SELECT 1 FROM community_appeal_admin_operations o
      WHERE o.applied=0 AND o.appeal_id=NEW.appeal_id
        AND o.expected_content_revision=OLD.content_revision
        AND o.expected_state_revision=OLD.state_revision
        AND o.created_at_ms=NEW.updated_at_ms
        AND (
          (o.action='appeals:triage' AND OLD.state='submitted'
            AND NEW.state='under_review' AND NEW.decision IS NULL
            AND NEW.resolution_note IS NULL AND NEW.disposition_ref IS NULL AND NEW.decided_at_ms IS NULL)
          OR (o.action IN ('appeals:review','appeals:resolve')
            AND OLD.state IN ('submitted','under_review')
            AND OLD.disposition_ref IS NULL
            AND NEW.state=CASE o.decision WHEN 'uphold' THEN 'upheld' ELSE 'dismissed' END
            AND NEW.decision=o.decision
            AND NEW.resolution_note=o.reason
            AND NEW.disposition_ref=o.operation_id
            AND NEW.decided_at_ms=o.created_at_ms)
        ))
    OR (OLD.decision_kind='hidden' AND OLD.state IN ('submitted','under_review') AND OLD.disposition_ref IS NULL
      AND NEW.state='upheld' AND NEW.decision='uphold' AND NEW.decided_at_ms=NEW.updated_at_ms
      AND (
        EXISTS(SELECT 1 FROM community_moderation_operations o
          WHERE o.operation_id=NEW.disposition_ref AND o.applied=0 AND o.action='posts:restore'
            AND o.disposition_ref=NEW.appeal_id AND o.post_id=NEW.target_id
            AND NEW.target_kind='post' AND NEW.resolution_note=o.reason AND NEW.updated_at_ms=o.created_at_ms)
        OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o
          WHERE o.operation_id=NEW.disposition_ref AND o.action='posts:restore'
            AND o.disposition_ref=NEW.appeal_id AND o.post_id=NEW.target_id
            AND NEW.target_kind='post' AND NEW.resolution_note=o.reason AND NEW.updated_at_ms=o.created_at_ms)
        OR EXISTS(SELECT 1 FROM community_comment_moderation_operations o
          WHERE o.operation_id=NEW.disposition_ref AND o.applied=0 AND o.action='comments:restore'
            AND o.disposition_ref=NEW.appeal_id AND o.comment_id=NEW.target_id
            AND NEW.target_kind='comment' AND NEW.resolution_note=o.reason AND NEW.updated_at_ms=o.created_at_ms)
      ))
  )
BEGIN SELECT RAISE(ABORT,'appeal state transition conflict'); END;
CREATE TRIGGER community_batch_applied_evidence_guard BEFORE INSERT ON community_batch_results
WHEN json_extract(NEW.result_json,'$.outcome')='applied' AND NOT EXISTS(
  SELECT 1 FROM community_batch_child_evidence x WHERE x.operation_id=NEW.child_operation_id
    AND x.parent_id=NEW.parent_id AND x.ordinal=NEW.ordinal AND x.fence=NEW.fence AND x.token=NEW.token
    AND x.created_at_ms=NEW.recorded_at_ms)
BEGIN SELECT RAISE(ABORT,'batch child evidence mismatch'); END;
CREATE TRIGGER community_batch_child_evidence_guard BEFORE INSERT ON community_batch_child_evidence
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_child_evidence WHERE operation_id=NEW.operation_id
    OR (parent_id=NEW.parent_id AND ordinal=NEW.ordinal)) THEN RAISE(ABORT,'immutable batch child evidence') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_moderation_batches p
    JOIN community_batch_items i ON i.parent_id=p.operation_id AND i.ordinal=NEW.ordinal
    JOIN community_batch_execution e ON e.parent_id=p.operation_id
    JOIN site_step_up_consumptions b ON b.site_key='hengshan-park' AND b.reference=p.reference AND b.operation_id=p.operation_id
    WHERE p.operation_id=NEW.parent_id AND p.operation_id<>NEW.operation_id
      AND p.reference=NEW.reference AND p.command_digest=NEW.parent_digest
      AND b.actor_id=p.actor_id AND b.session_public_id=p.session_public_id AND b.actor_role=p.actor_role
      AND b.iam_revision=p.iam_revision AND b.authz_revision=p.authz_revision
      AND b.idempotency_key=p.idempotency_key AND b.command_digest=p.command_digest AND b.manifest_json=p.manifest_json
      AND b.consumed_at_ms=p.accepted_at_ms AND b.verified_at_ms<=p.accepted_at_ms
      AND b.proof_expires_at_ms<=b.binding_expires_at_ms AND b.proof_expires_at_ms>NEW.created_at_ms
      AND b.proof_expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND e.fence=NEW.fence AND e.token=NEW.token AND e.updated_at_ms<=NEW.created_at_ms
      AND e.expires_at_ms>NEW.created_at_ms AND e.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND NEW.ordinal=(SELECT count(*) FROM community_batch_results WHERE parent_id=p.operation_id)
      AND NOT EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=p.operation_id)
      AND NOT EXISTS(SELECT 1 FROM community_batch_results WHERE parent_id=p.operation_id
        AND (json_extract(result_json,'$.outcome')='not_attempted'
          OR json_extract(result_json,'$.error.code') IN ('unauthenticated','identity_changed','forbidden','step_up_required')))
      AND length(NEW.child_digest)=64 AND NEW.child_digest NOT GLOB '*[^0-9a-f]*'
      AND json_extract(NEW.child_manifest,'$.contractVersion') IS 'lwcc.community.v2'
      AND json_extract(NEW.child_manifest,'$.action') IS i.action
      AND json_extract(NEW.child_manifest,'$.resource.kind') IS 'post'
      AND json_extract(NEW.child_manifest,'$.resource.id') IS i.post_id
      AND json_extract(NEW.child_manifest,'$.command') IS json(i.input_json))
    THEN RAISE(ABORT,'batch child fence or proof mismatch') END;
END;
CREATE TRIGGER community_batch_child_evidence_no_delete BEFORE DELETE ON community_batch_child_evidence
BEGIN SELECT RAISE(ABORT,'immutable batch child evidence'); END;
CREATE TRIGGER community_batch_child_evidence_no_update BEFORE UPDATE ON community_batch_child_evidence
BEGIN SELECT RAISE(ABORT,'immutable batch child evidence'); END;
CREATE TRIGGER community_batch_execution_insert BEFORE INSERT ON community_batch_execution
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_execution WHERE parent_id=NEW.parent_id)
    OR NEW.fence<>0 OR NEW.token IS NOT NULL OR NEW.expires_at_ms<>0
    OR NOT EXISTS(SELECT 1 FROM community_moderation_batches p WHERE p.operation_id=NEW.parent_id AND p.accepted_at_ms=NEW.updated_at_ms
      AND (SELECT count(*) FROM community_batch_items WHERE parent_id=p.operation_id)=p.item_count)
    THEN RAISE(ABORT,'batch execution mismatch') END;
END;
CREATE TRIGGER community_batch_execution_no_delete BEFORE DELETE ON community_batch_execution BEGIN SELECT RAISE(ABORT,'immutable batch execution'); END;
CREATE TRIGGER community_batch_execution_update BEFORE UPDATE ON community_batch_execution
BEGIN
  SELECT CASE WHEN NEW.parent_id IS NOT OLD.parent_id
    OR (NEW.updated_at_ms<OLD.updated_at_ms AND NOT (
      OLD.fence=0 AND OLD.token IS NULL AND OLD.expires_at_ms=0
      AND NEW.fence=1 AND NEW.token IS NOT NULL
      AND NEW.updated_at_ms=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND NEW.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    ))
    OR EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=OLD.parent_id AND completed_at_ms<>NEW.updated_at_ms)
    THEN RAISE(ABORT,'batch fence conflict') END;
  SELECT CASE WHEN NOT (
    (NEW.fence=OLD.fence+1 AND NEW.token IS NOT NULL AND NEW.token IS NOT OLD.token
      AND NEW.updated_at_ms=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND NEW.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND NEW.expires_at_ms<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)+300000
      AND (
        (OLD.fence=0 AND OLD.token IS NULL AND OLD.expires_at_ms=0)
        OR (OLD.token IS NOT NULL AND OLD.expires_at_ms<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
      )
      AND NOT EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=OLD.parent_id))
    OR (NEW.fence=OLD.fence AND NEW.token IS OLD.token AND NEW.expires_at_ms=OLD.expires_at_ms
      AND EXISTS(SELECT 1 FROM community_batch_results WHERE parent_id=OLD.parent_id AND recorded_at_ms=NEW.updated_at_ms AND fence=OLD.fence AND token=OLD.token)
      AND NOT EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=OLD.parent_id))
    OR (NEW.fence=OLD.fence+1 AND NEW.token IS NULL AND NEW.expires_at_ms=0
      AND EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=OLD.parent_id AND fence=OLD.fence AND token=OLD.token AND completed_at_ms=NEW.updated_at_ms))
    ) THEN RAISE(ABORT,'batch fence conflict') END;
END;
CREATE TRIGGER community_batch_final_guard BEFORE INSERT ON community_batch_final
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=NEW.parent_id) THEN RAISE(ABORT,'immutable batch final') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_batch_execution e WHERE e.parent_id=NEW.parent_id
    AND e.fence=NEW.fence AND e.token=NEW.token AND e.updated_at_ms<=NEW.completed_at_ms AND e.expires_at_ms>NEW.completed_at_ms
    AND e.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)) THEN RAISE(ABORT,'batch fence conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_moderation_batches p WHERE p.operation_id=NEW.parent_id
    AND p.item_count=(SELECT count(*) FROM community_batch_results WHERE parent_id=p.operation_id)
    AND json(NEW.receipt_json)=json_object('contractVersion','lwcc.community.v2','operationId',p.operation_id,'batchId',p.batch_id,
      'commandDigest',p.command_digest,'results',json((SELECT json_group_array(json(result_json)) FROM
        (SELECT result_json FROM community_batch_results WHERE parent_id=NEW.parent_id ORDER BY ordinal)))))
    THEN RAISE(ABORT,'batch final mismatch') END;
END;
CREATE TRIGGER community_batch_final_no_delete BEFORE DELETE ON community_batch_final BEGIN SELECT RAISE(ABORT,'immutable batch final'); END;
CREATE TRIGGER community_batch_final_no_update BEFORE UPDATE ON community_batch_final BEGIN SELECT RAISE(ABORT,'immutable batch final'); END;
CREATE TRIGGER community_batch_final_progress AFTER INSERT ON community_batch_final
BEGIN
  UPDATE community_batch_execution SET fence=fence+1,token=NULL,expires_at_ms=0,updated_at_ms=NEW.completed_at_ms WHERE parent_id=NEW.parent_id;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_batch_execution WHERE parent_id=NEW.parent_id
    AND fence=NEW.fence+1 AND token IS NULL AND expires_at_ms=0 AND updated_at_ms=NEW.completed_at_ms)
    THEN RAISE(ABORT,'batch final progress incomplete') END;
END;
CREATE TRIGGER community_batch_item_guard BEFORE INSERT ON community_batch_items
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_items WHERE (parent_id=NEW.parent_id AND ordinal=NEW.ordinal)
      OR (actor_id=NEW.actor_id AND child_key=NEW.child_key))
    OR EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
    OR EXISTS(SELECT 1 FROM site_step_up_consumptions WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
    THEN RAISE(ABORT,'admin key conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_moderation_batches p
    WHERE p.operation_id=NEW.parent_id AND p.actor_id=NEW.actor_id AND NEW.ordinal<p.item_count
      AND json_extract(p.manifest_json,'$.command.items['||NEW.ordinal||'].itemId') IS NEW.item_id
      AND json_extract(p.manifest_json,'$.command.items['||NEW.ordinal||'].postId') IS NEW.post_id
      AND json_extract(p.manifest_json,'$.command.items['||NEW.ordinal||'].action') IS NEW.action
      AND json_extract(p.manifest_json,'$.command.items['||NEW.ordinal||'].input') IS json(NEW.input_json))
    THEN RAISE(ABORT,'batch item mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM posts p JOIN site_authz_grant_projection g
    ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id
    AND g.capability=CASE NEW.action WHEN 'posts:flag' THEN 'content:flag' ELSE 'content:review' END
    WHERE p.id=NEW.post_id AND (g.global_scope=1 OR g.resource_id=p.performance_id)
    AND (NEW.action='posts:flag' OR p.author_id<>NEW.actor_id)) THEN RAISE(ABORT,'batch forbidden') END;
END;
CREATE TRIGGER community_batch_item_no_delete BEFORE DELETE ON community_batch_items BEGIN SELECT RAISE(ABORT,'immutable batch item'); END;
CREATE TRIGGER community_batch_item_no_update BEFORE UPDATE ON community_batch_items BEGIN SELECT RAISE(ABORT,'immutable batch item'); END;
CREATE TRIGGER community_batch_moderation_key_guard BEFORE INSERT ON community_moderation_operations
WHEN EXISTS(SELECT 1 FROM community_batch_items WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
  AND NOT EXISTS(SELECT 1 FROM community_batch_child_evidence x
    JOIN community_moderation_execution_proofs b ON b.operation_id=x.operation_id
    WHERE x.operation_id=NEW.operation_id AND b.actor_id=NEW.actor_id AND b.actor_role=NEW.actor_role
      AND b.session_public_id=NEW.session_public_id AND b.iam_revision=NEW.iam_revision AND b.authz_revision=NEW.authz_revision
      AND b.idempotency_key=NEW.idempotency_key AND b.command_digest=NEW.command_digest
      AND b.manifest_json=NEW.manifest_json AND b.consumed_at_ms=NEW.created_at_ms)
BEGIN SELECT RAISE(ABORT,'admin key conflict'); END;
CREATE TRIGGER community_batch_parent_guard BEFORE INSERT ON community_moderation_batches
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_moderation_batches WHERE operation_id=NEW.operation_id
    OR (actor_id=NEW.actor_id AND (idempotency_key=NEW.idempotency_key OR batch_id=NEW.batch_id)))
    OR EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'admin key conflict') END;
  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT 'moderation:batch'
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'batch'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.batch_id
    OR json_extract(NEW.manifest_json,'$.command.batchId') IS NOT NEW.batch_id
    OR json_extract(NEW.manifest_json,'$.command.commandDigest') IS NOT NEW.command_digest
    OR json_type(NEW.manifest_json,'$.command.items') IS NOT 'array'
    OR json_array_length(NEW.manifest_json,'$.command.items') IS NOT NEW.item_count
    THEN RAISE(ABORT,'batch manifest mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_step_up_consumptions b
    WHERE b.site_key='hengshan-park' AND b.reference=NEW.reference AND b.operation_id=NEW.operation_id AND b.consumed_at_ms=NEW.accepted_at_ms
      AND b.proof_expires_at_ms>NEW.accepted_at_ms AND b.binding_expires_at_ms>=b.proof_expires_at_ms
      AND b.proof_expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      AND b.actor_id=NEW.actor_id AND b.session_public_id=NEW.session_public_id AND b.actor_role=NEW.actor_role
      AND b.iam_revision=NEW.iam_revision AND b.authz_revision=NEW.authz_revision AND b.idempotency_key=NEW.idempotency_key
      AND b.command_digest=NEW.command_digest AND b.manifest_json=NEW.manifest_json)
    THEN RAISE(ABORT,'batch proof context mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'batch authorization changed') END;
END;
CREATE TRIGGER community_batch_parent_no_delete BEFORE DELETE ON community_moderation_batches BEGIN SELECT RAISE(ABORT,'immutable batch parent'); END;
CREATE TRIGGER community_batch_parent_no_update BEFORE UPDATE ON community_moderation_batches BEGIN SELECT RAISE(ABORT,'immutable batch parent'); END;
CREATE TRIGGER community_batch_result_guard BEFORE INSERT ON community_batch_results
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_results WHERE parent_id=NEW.parent_id AND ordinal=NEW.ordinal)
    OR EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=NEW.parent_id) THEN RAISE(ABORT,'immutable batch result') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_batch_execution e WHERE e.parent_id=NEW.parent_id
    AND e.fence=NEW.fence AND e.token=NEW.token AND e.expires_at_ms>NEW.recorded_at_ms AND NEW.recorded_at_ms>=e.updated_at_ms
    AND e.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
    OR NEW.ordinal<>(SELECT count(*) FROM community_batch_results WHERE parent_id=NEW.parent_id)
    THEN RAISE(ABORT,'batch fence conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_batch_items i WHERE i.parent_id=NEW.parent_id AND i.ordinal=NEW.ordinal
    AND json_extract(NEW.result_json,'$.itemId') IS i.item_id AND json_extract(NEW.result_json,'$.postId') IS i.post_id)
    OR json_extract(NEW.result_json,'$.outcome') NOT IN ('applied','failed','not_attempted')
    OR json_type(NEW.result_json,'$.outcome') IS NOT 'text' THEN RAISE(ABORT,'batch result mismatch') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_batch_results r WHERE r.parent_id=NEW.parent_id
    AND (json_extract(r.result_json,'$.outcome')='not_attempted'
      OR json_extract(r.result_json,'$.error.code') IN ('unauthenticated','identity_changed','forbidden','step_up_required')))
    AND json_extract(NEW.result_json,'$.outcome')<>'not_attempted' THEN RAISE(ABORT,'batch interrupted suffix') END;
  SELECT CASE WHEN json_extract(NEW.result_json,'$.outcome')='applied' AND NOT EXISTS(
    SELECT 1 FROM community_batch_items i JOIN community_moderation_batches p ON p.operation_id=i.parent_id
    JOIN community_moderation_operations o ON o.operation_id=NEW.child_operation_id
    JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
    WHERE i.parent_id=NEW.parent_id AND i.ordinal=NEW.ordinal AND o.operation_id<>p.operation_id
      AND o.actor_id=p.actor_id AND o.actor_role=p.actor_role AND o.session_public_id=p.session_public_id
      AND o.iam_revision=p.iam_revision AND o.authz_revision=p.authz_revision AND o.idempotency_key=i.child_key
      AND o.action=i.action AND o.post_id=i.post_id AND o.applied=1 AND o.receipt_json IS json_extract(NEW.result_json,'$.receipt')
      AND o.content_revision IS json_extract(i.input_json,'$.targetContentRevision')
      AND o.expected_state_revision IS json_extract(i.input_json,'$.expectedStateRevision')
      AND o.expected_policy_revision IS json_extract(i.input_json,'$.expectedPolicyRevision')
      AND o.expected_global_revision IS json_extract(i.input_json,'$.expectedGlobalModerationRevision')
      AND o.reason IS json_extract(i.input_json,'$.reason') AND o.author_feedback IS json_extract(i.input_json,'$.authorFeedback')
      AND o.reason_code IS json_extract(i.input_json,'$.reasonCode')
      AND k.actor_id=p.actor_id AND k.idempotency_key=i.child_key AND k.family='moderation' AND k.action=i.action
      AND k.target_id=i.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json
      AND k.accepted_at_ms=o.created_at_ms AND o.created_at_ms<=NEW.recorded_at_ms)
    THEN RAISE(ABORT,'batch child evidence mismatch') END;
  SELECT CASE WHEN json_extract(NEW.result_json,'$.outcome')<>'applied' AND (NEW.child_operation_id IS NOT NULL
    OR json_type(NEW.result_json,'$.error') IS NOT 'object'
    OR json_extract(NEW.result_json,'$.error.code') NOT IN ('validation_failed','unauthenticated','identity_changed','forbidden','step_up_required',
      'conflict','contract_mismatch','quota_exceeded','service_unavailable','not_found')
    OR json_type(NEW.result_json,'$.error.code') IS NOT 'text' OR json_type(NEW.result_json,'$.error.message') IS NOT 'text'
    OR json_type(NEW.result_json,'$.error.requestId') IS NOT 'text') THEN RAISE(ABORT,'batch result mismatch') END;
END;
CREATE TRIGGER community_batch_result_no_delete BEFORE DELETE ON community_batch_results BEGIN SELECT RAISE(ABORT,'immutable batch result'); END;
CREATE TRIGGER community_batch_result_no_update BEFORE UPDATE ON community_batch_results BEGIN SELECT RAISE(ABORT,'immutable batch result'); END;
CREATE TRIGGER community_batch_result_operation_guard BEFORE INSERT ON community_batch_results
WHEN json_extract(NEW.result_json,'$.outcome')<>'applied' AND EXISTS(
  SELECT 1 FROM community_batch_child_evidence x WHERE x.parent_id=NEW.parent_id AND x.ordinal=NEW.ordinal)
BEGIN SELECT RAISE(ABORT,'batch child evidence mismatch'); END;
CREATE TRIGGER community_batch_result_progress AFTER INSERT ON community_batch_results
BEGIN
  UPDATE community_batch_execution SET updated_at_ms=NEW.recorded_at_ms WHERE parent_id=NEW.parent_id;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_batch_execution WHERE parent_id=NEW.parent_id
    AND fence=NEW.fence AND token=NEW.token AND updated_at_ms=NEW.recorded_at_ms)
    THEN RAISE(ABORT,'batch result progress incomplete') END;
END;
CREATE TRIGGER community_comment_flag_insert_guard
BEFORE INSERT ON community_comment_flags
WHEN NOT EXISTS(SELECT 1 FROM community_comment_moderation_operations o
  WHERE o.operation_id=NEW.operation_id AND o.applied=0 AND o.action='comments:flag'
    AND o.comment_id=NEW.comment_id AND o.post_id=NEW.post_id AND o.actor_id=NEW.actor_id
    AND o.expected_content_revision=NEW.content_revision AND o.reason IS NEW.reason
    AND o.created_at_ms=NEW.created_at_ms)
BEGIN SELECT RAISE(ABORT,'invalid comment flag'); END;
CREATE TRIGGER community_comment_flag_no_delete
BEFORE DELETE ON community_comment_flags
BEGIN SELECT RAISE(ABORT,'immutable comment flag'); END;
CREATE TRIGGER community_comment_flag_no_update
BEFORE UPDATE ON community_comment_flags
BEGIN SELECT RAISE(ABORT,'immutable comment flag'); END;
CREATE TRIGGER community_comment_hold_insert_guard BEFORE INSERT ON community_comment_holds
WHEN NOT (
  (NEW.hold_kind='hidden_root_suppression' AND EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    JOIN community_comment_operations o ON o.comment_id=c.id
    JOIN community_comment_states public_state ON public_state.comment_id=c.id
    WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.thread_root_id IS NULL
      AND s.status='hidden' AND s.post_id=NEW.post_id
      AND o.action='delete' AND o.applied=0 AND o.actor_id=s.author_id
      AND o.expected_content_revision=s.content_revision
      AND o.expected_state_revision=s.state_revision
      AND NEW.created_at_ms=o.created_at_ms
      AND public_state.status='hidden'))
  OR (NEW.hold_kind='staff_hide_hold' AND EXISTS(
    SELECT 1 FROM community_comment_moderation_operations o
    JOIN community_comment_write_states s ON s.comment_id=o.comment_id
    WHERE o.comment_id=NEW.comment_id AND o.post_id=NEW.post_id
      AND o.action='comments:hide' AND o.applied=0
      AND o.expected_content_revision=s.content_revision
      AND o.expected_state_revision+1=s.state_revision
      AND NEW.created_at_ms=o.created_at_ms))
)
BEGIN SELECT RAISE(ABORT,'comment hold insert requires bound operation'); END;
CREATE TRIGGER community_comment_hold_no_delete BEFORE DELETE ON community_comment_holds
WHEN OLD.hold_kind='hidden_root_suppression'
  OR NOT (
    OLD.hold_kind='staff_hide_hold' AND (
      EXISTS(SELECT 1 FROM community_comment_moderation_operations o
        JOIN community_comment_write_states s ON s.comment_id=o.comment_id
        WHERE o.comment_id=OLD.comment_id AND o.action='comments:restore' AND o.applied=0
          AND o.expected_content_revision=s.content_revision
          AND o.expected_state_revision=s.state_revision)
      OR EXISTS(SELECT 1 FROM community_comment_operations o
        JOIN community_comment_write_states s ON s.comment_id=o.comment_id
        WHERE o.comment_id=OLD.comment_id AND o.action='delete' AND o.applied=0
          AND o.expected_content_revision=s.content_revision
          AND o.expected_state_revision=s.state_revision)
      OR EXISTS(SELECT 1 FROM community_appeal_admin_operations o
        JOIN community_appeals a ON a.appeal_id=o.appeal_id
        JOIN community_comment_write_states s ON s.comment_id=a.target_id
        WHERE a.target_kind='comment' AND a.target_id=OLD.comment_id
          AND o.action='appeals:resolve' AND o.decision='uphold' AND o.applied=0
          AND o.expected_content_revision=a.content_revision
          AND o.expected_state_revision=a.state_revision
          AND o.target_expected_content_revision=s.content_revision
          AND o.target_expected_state_revision=s.state_revision)
    )
  )
BEGIN SELECT RAISE(ABORT,'comment hold is required'); END;
CREATE TRIGGER community_comment_hold_no_update BEFORE UPDATE ON community_comment_holds
BEGIN SELECT RAISE(ABORT,'comment hold is immutable'); END;
CREATE TRIGGER community_comment_identity_no_delete BEFORE DELETE ON community_comments
BEGIN SELECT RAISE(ABORT,'comment identity must be retained'); END;
CREATE TRIGGER community_comment_identity_no_update BEFORE UPDATE ON community_comments
BEGIN SELECT RAISE(ABORT,'comment identity is immutable'); END;
CREATE TRIGGER community_comment_moderation_apply
AFTER INSERT ON community_comment_moderation_operations
BEGIN
  UPDATE community_comment_revision_reviews
    SET review_state='approved', reviewed_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:approve' AND comment_id=NEW.comment_id AND content_revision=NEW.expected_content_revision
      AND review_state='pending_review';
  SELECT CASE WHEN NEW.action='comments:approve' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;

  UPDATE community_comment_revision_reviews
    SET review_state='rejected', reviewed_at_ms=NEW.created_at_ms, author_feedback=NEW.feedback
    WHERE NEW.action='comments:reject' AND comment_id=NEW.comment_id AND content_revision=NEW.expected_content_revision
      AND review_state='pending_review';
  SELECT CASE WHEN NEW.action='comments:reject' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;

  UPDATE community_comment_write_states
    SET state_revision=state_revision+1, updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:flag' AND comment_id=NEW.comment_id
      AND content_revision=NEW.expected_content_revision AND state_revision=NEW.expected_state_revision
      AND status='published';
  SELECT CASE WHEN NEW.action='comments:flag' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;
  INSERT INTO community_comment_flags(flag_id,operation_id,comment_id,post_id,content_revision,actor_id,reason,created_at_ms)
    SELECT NEW.operation_id,NEW.operation_id,NEW.comment_id,NEW.post_id,NEW.expected_content_revision,NEW.actor_id,NEW.reason,NEW.created_at_ms
    WHERE NEW.action='comments:flag';

  UPDATE community_comment_write_states
    SET state_revision=state_revision+1, status='hidden', public_revision=NULL, publication_basis=NULL,
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:hide' AND comment_id=NEW.comment_id
      AND content_revision=NEW.expected_content_revision AND state_revision=NEW.expected_state_revision
      AND status='published';
  SELECT CASE WHEN NEW.action='comments:hide' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;
  INSERT INTO community_comment_holds(comment_id,post_id,hold_kind,created_at_ms,held_public_revision)
    SELECT NEW.comment_id,NEW.post_id,'staff_hide_hold',NEW.created_at_ms,
      (SELECT public_revision FROM community_comment_states WHERE comment_id=NEW.comment_id)
    WHERE NEW.action='comments:hide';
  UPDATE community_comment_states
    SET state_revision=state_revision+1, status='hidden', public_revision=NULL, updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:hide' AND comment_id=NEW.comment_id;
  SELECT CASE WHEN NEW.action='comments:hide' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;

  UPDATE community_comment_states
    SET state_revision=state_revision+1, status='published',
      public_revision=coalesce(
        (SELECT held_public_revision FROM community_comment_holds
          WHERE comment_id=NEW.comment_id AND hold_kind='staff_hide_hold'),
        (SELECT content_revision FROM community_comment_write_states WHERE comment_id=NEW.comment_id)),
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:restore' AND comment_id=NEW.comment_id;
  SELECT CASE WHEN NEW.action='comments:restore' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;
  DELETE FROM community_comment_holds
    WHERE NEW.action='comments:restore' AND comment_id=NEW.comment_id AND hold_kind='staff_hide_hold';
  SELECT CASE WHEN NEW.action='comments:restore' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;
  UPDATE community_comment_write_states
    SET state_revision=state_revision+1, status='published',
      public_revision=(SELECT public_revision FROM community_comment_states WHERE comment_id=NEW.comment_id),
      publication_basis=CASE
        WHEN (SELECT public_revision FROM community_comment_states WHERE comment_id=NEW.comment_id)
            IS NOT NULL
          AND (SELECT public_revision FROM community_comment_states WHERE comment_id=NEW.comment_id)
            <> content_revision
        THEN CASE WHEN (SELECT review_state FROM community_comment_revision_reviews
              WHERE comment_id=NEW.comment_id
                AND content_revision=(SELECT public_revision FROM community_comment_states
                  WHERE comment_id=NEW.comment_id))='approved'
          THEN 'human_approved' ELSE 'post_moderation_policy' END
        WHEN review_state='approved' THEN 'human_approved'
        ELSE 'post_moderation_policy' END,
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:restore' AND comment_id=NEW.comment_id
      AND content_revision=NEW.expected_content_revision AND state_revision=NEW.expected_state_revision
      AND status='hidden';
  SELECT CASE WHEN NEW.action='comments:restore' AND changes()<>1
    THEN RAISE(ABORT,'comment moderation apply incomplete') END;

  UPDATE posts SET comment_count=(
    (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      WHERE rc.post_id=posts.id AND rc.thread_root_id IS NULL AND rs.status='published' AND rs.public_revision IS NOT NULL)
    + (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      JOIN community_comments rroot ON rroot.id=rc.thread_root_id
      JOIN community_comment_states rroots ON rroots.comment_id=rroot.id
      WHERE rroot.post_id=posts.id AND rroot.thread_root_id IS NULL AND rc.post_id=rroot.post_id
        AND rroots.status IN ('published','deleted','hidden')
        AND rs.status='published' AND rs.public_revision IS NOT NULL)
  ) WHERE NEW.action='comments:restore' AND id=NEW.post_id;

  UPDATE community_reports
    SET disposition_ref=NEW.operation_id, updated_at_ms=NEW.created_at_ms
    WHERE NEW.disposition_ref IS NOT NULL AND report_id=NEW.disposition_ref
      AND target_kind='comment' AND target_id=NEW.comment_id
      AND state='triaging' AND disposition_ref IS NULL;
  UPDATE community_appeals
    SET state='upheld',decision='uphold',state_revision=state_revision+1,
      resolution_note=NEW.reason,disposition_ref=NEW.operation_id,
      decided_at_ms=NEW.created_at_ms,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='comments:restore' AND NEW.disposition_ref IS NOT NULL
      AND appeal_id=NEW.disposition_ref AND target_kind='comment' AND target_id=NEW.comment_id
      AND decision_kind='hidden' AND state IN ('submitted','under_review') AND disposition_ref IS NULL;
  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r WHERE r.report_id=NEW.disposition_ref AND r.disposition_ref=NEW.operation_id)
    OR EXISTS(SELECT 1 FROM community_appeals a WHERE a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id AND a.state='upheld')
  ) THEN RAISE(ABORT,'comment moderation disposition incomplete') END;
  INSERT INTO community_appeal_audit(operation_id,source_kind,actor_id,action,appeal_id,decision,state,content_revision,state_revision,note,reason,created_at_ms)
    SELECT NEW.operation_id,'comment_restore',NEW.actor_id,NEW.action,a.appeal_id,'uphold','upheld',
      a.content_revision,a.state_revision,NULL,NEW.reason,NEW.created_at_ms
    FROM community_appeals a
    WHERE NEW.action='comments:restore' AND NEW.disposition_ref IS NOT NULL
      AND a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id;

  INSERT INTO community_comment_moderation_audit(operation_id,actor_id,action,comment_id,post_id,
    content_revision,state_revision,reason,feedback,disposition_ref,created_at_ms)
    SELECT NEW.operation_id,NEW.actor_id,NEW.action,NEW.comment_id,NEW.post_id,
      s.content_revision,s.state_revision,NEW.reason,NEW.feedback,NEW.disposition_ref,NEW.created_at_ms
    FROM community_comment_write_states s WHERE s.comment_id=NEW.comment_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'comment moderation audit incomplete') END;

  UPDATE community_comment_moderation_operations
    SET applied=1, receipt_json=(SELECT json_object(
      'contractVersion','lwcc.community.v2',
      'schemaVersion','lwcc.comments.moderation.v1',
      'operationId',NEW.operation_id,
      'action',NEW.action,
      'actorId',NEW.actor_id,
      'postId',NEW.post_id,
      'commentId',NEW.comment_id,
      'threadRootId',c.thread_root_id,
      'status',s.status,
      'reviewState',s.review_state,
      'contentRevision',s.content_revision,
      'stateRevision',s.state_revision,
      'publicRevision',s.public_revision,
      'publicationBasis',s.publication_basis,
      'appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
      'replayed',json('false'))
    FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    WHERE c.id=NEW.comment_id)
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'comment moderation receipt incomplete') END;
END;
CREATE TRIGGER community_comment_moderation_audit_insert_guard
BEFORE INSERT ON community_comment_moderation_audit
WHEN NOT EXISTS(SELECT 1 FROM community_comment_moderation_operations o
  JOIN community_comment_write_states s ON s.comment_id=o.comment_id
  WHERE o.operation_id=NEW.operation_id AND o.applied=0 AND o.actor_id=NEW.actor_id AND o.action=NEW.action
    AND o.comment_id=NEW.comment_id AND o.post_id=NEW.post_id
    AND o.expected_content_revision=NEW.content_revision AND s.state_revision=NEW.state_revision
    AND o.reason IS NEW.reason AND o.feedback IS NEW.feedback AND o.disposition_ref IS NEW.disposition_ref
    AND o.created_at_ms=NEW.created_at_ms)
BEGIN SELECT RAISE(ABORT,'invalid comment moderation audit'); END;
CREATE TRIGGER community_comment_moderation_audit_no_delete
BEFORE DELETE ON community_comment_moderation_audit
BEGIN SELECT RAISE(ABORT,'immutable comment moderation audit'); END;
CREATE TRIGGER community_comment_moderation_audit_no_update
BEFORE UPDATE ON community_comment_moderation_audit
BEGIN SELECT RAISE(ABORT,'immutable comment moderation audit'); END;
CREATE TRIGGER community_comment_moderation_operation_guard
BEFORE INSERT ON community_comment_moderation_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'comment moderation operation must start unapplied') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_appeal_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_admin_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'comment moderation key conflict') END;

  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT NEW.action
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'comment'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.comment_id
    OR json_extract(NEW.manifest_json,'$.command.expectedContentRevision') IS NOT NEW.expected_content_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedStateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.manifest_json,'$.command.feedback') IS NOT NEW.feedback
    OR json_extract(NEW.manifest_json,'$.command.reason') IS NOT NEW.reason
    OR json_extract(NEW.manifest_json,'$.command.dispositionRef') IS NOT NEW.disposition_ref
    THEN RAISE(ABORT,'comment moderation proof context mismatch') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'comment moderation authorization changed') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_step_up_consumptions c
    WHERE c.site_key='hengshan-park' AND c.operation_id=NEW.operation_id AND c.actor_id=NEW.actor_id AND c.actor_role=NEW.actor_role
      AND c.session_public_id=NEW.session_public_id AND c.iam_revision=NEW.iam_revision AND c.authz_revision=NEW.authz_revision
      AND c.idempotency_key=NEW.idempotency_key AND c.command_digest=NEW.command_digest AND c.manifest_json=NEW.manifest_json
      AND c.consumed_at_ms=NEW.created_at_ms AND c.proof_expires_at_ms>NEW.created_at_ms)
    THEN RAISE(ABORT,'comment moderation proof context mismatch') END;

  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_comments c WHERE c.id=NEW.comment_id AND c.author_id=NEW.actor_id)
    THEN RAISE(ABORT,'comment moderation forbidden') END;

  SELECT CASE WHEN NEW.action IN ('comments:hide','comments:restore') AND NEW.actor_role<>'admin'
    THEN RAISE(ABORT,'comment moderation forbidden') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_comments c
    JOIN posts p ON p.id=c.post_id
    JOIN site_authz_grant_projection g ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id
      AND g.capability=CASE NEW.action
        WHEN 'comments:approve' THEN 'content:review'
        WHEN 'comments:reject' THEN 'content:review'
        WHEN 'comments:flag' THEN 'content:flag'
        ELSE 'content:hide' END
    WHERE c.id=NEW.comment_id
      AND (g.global_scope=1 OR g.resource_id=p.performance_id))
    THEN RAISE(ABORT,'comment moderation forbidden') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_comment_write_states s
    WHERE s.comment_id=NEW.comment_id
      AND s.content_revision=NEW.expected_content_revision
      AND s.state_revision=NEW.expected_state_revision
      AND (
        (NEW.action IN ('comments:approve','comments:reject')
          AND s.status='unpublished' AND s.review_state='pending_review' AND s.submitted_policy_mode='pre_moderation')
        OR (NEW.action='comments:flag' AND s.status='published')
        OR (NEW.action='comments:hide' AND s.status='published')
        OR (NEW.action='comments:restore' AND s.status='hidden'
          AND EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=NEW.comment_id AND h.hold_kind='staff_hide_hold')
          AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=NEW.comment_id AND h.hold_kind='hidden_root_suppression'))
      ))
    THEN RAISE(ABORT,'comment moderation revision conflict') END;

  SELECT CASE WHEN NEW.action='comments:restore' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN posts p ON p.id=c.post_id
    JOIN community_post_states ps ON ps.post_id=p.id
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    WHERE c.id=NEW.comment_id AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
      AND ps.status='published' AND ps.published_at_ms<=NEW.created_at_ms
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
      AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc
        WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=c.author_id AND (uc.denied=1 OR uc.sync_state<>'completed'))
      AND (c.thread_root_id IS NULL OR EXISTS(SELECT 1 FROM community_comments root
        WHERE root.id=c.thread_root_id AND root.post_id=c.post_id AND root.thread_root_id IS NULL)))
    THEN RAISE(ABORT,'comment moderation revision conflict') END;

  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r
      WHERE r.report_id=NEW.disposition_ref AND r.target_kind='comment' AND r.target_id=NEW.comment_id
        AND r.state='triaging' AND r.disposition_ref IS NULL)
    OR (NEW.action='comments:restore' AND EXISTS(SELECT 1 FROM community_appeals a
      WHERE a.appeal_id=NEW.disposition_ref AND a.target_kind='comment' AND a.target_id=NEW.comment_id
        AND a.decision_kind='hidden' AND a.state IN ('submitted','under_review') AND a.disposition_ref IS NULL))
  ) THEN RAISE(ABORT,'comment moderation revision conflict') END;
END;
CREATE TRIGGER community_comment_moderation_operation_no_delete
BEFORE DELETE ON community_comment_moderation_operations
BEGIN SELECT RAISE(ABORT,'immutable comment moderation operation'); END;
CREATE TRIGGER community_comment_moderation_operation_no_update
BEFORE UPDATE ON community_comment_moderation_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_role IS NOT OLD.actor_role
  OR NEW.session_public_id IS NOT OLD.session_public_id OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.command_digest IS NOT OLD.command_digest OR NEW.manifest_json IS NOT OLD.manifest_json
  OR NEW.action IS NOT OLD.action OR NEW.comment_id IS NOT OLD.comment_id OR NEW.post_id IS NOT OLD.post_id
  OR NEW.thread_root_id IS NOT OLD.thread_root_id
  OR NEW.expected_content_revision IS NOT OLD.expected_content_revision OR NEW.expected_state_revision IS NOT OLD.expected_state_revision
  OR NEW.feedback IS NOT OLD.feedback OR NEW.reason IS NOT OLD.reason OR NEW.disposition_ref IS NOT OLD.disposition_ref
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'immutable comment moderation operation'); END;
CREATE TRIGGER community_comment_operation_apply AFTER INSERT ON community_comment_operations
BEGIN
  INSERT INTO public_authors(id,display_name,profile_revision,updated_at_ms)
    VALUES(NEW.actor_id,NEW.actor_display_name,1,NEW.created_at_ms)
    ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,updated_at_ms=excluded.updated_at_ms,
      profile_revision=public_authors.profile_revision
        +CASE WHEN public_authors.display_name IS excluded.display_name THEN 0 ELSE 1 END;

  INSERT INTO community_comments(id,post_id,author_id,thread_root_id,reply_target_id,created_at_ms)
    SELECT NEW.comment_id,NEW.post_id,NEW.actor_id,NEW.thread_root_id,NEW.reply_target_id,NEW.created_at_ms
    WHERE NEW.action IN ('create_root','reply');
  SELECT CASE WHEN NEW.action IN ('create_root','reply') AND changes()<>1
    THEN RAISE(ABORT,'comment identity write incomplete') END;

  INSERT INTO community_comment_revisions(comment_id,revision,body,created_at_ms)
    SELECT NEW.comment_id,coalesce(NEW.expected_content_revision,0)+1,NEW.body,NEW.created_at_ms
    WHERE NEW.action IN ('create_root','reply','edit');
  SELECT CASE WHEN NEW.action IN ('create_root','reply','edit') AND changes()<>1
    THEN RAISE(ABORT,'comment revision write incomplete') END;

  INSERT INTO community_comment_revision_reviews(comment_id,content_revision,review_state,submitted_at_ms,
    reviewed_at_ms,author_feedback,submitted_policy_mode,submitted_policy_source,
    submitted_policy_performance_revision,submitted_policy_global_revision)
    SELECT NEW.comment_id,coalesce(NEW.expected_content_revision,0)+1,'pending_review',NEW.created_at_ms,
      NULL,NULL,NEW.submitted_policy_mode,NEW.submitted_policy_source,
      NEW.submitted_policy_performance_revision,NEW.submitted_policy_global_revision
    WHERE NEW.action IN ('create_root','reply','edit');
  SELECT CASE WHEN NEW.action IN ('create_root','reply','edit') AND changes()<>1
    THEN RAISE(ABORT,'comment revision review write incomplete') END;

  -- 0021: Author delete of staff-hidden comment lifts staff_hide_hold first (ruling 2b).
  DELETE FROM community_comment_holds
    WHERE NEW.action='delete' AND comment_id=NEW.comment_id AND hold_kind='staff_hide_hold';

  -- A public hidden root remains suppressed after author deletion (original 0016).
  INSERT INTO community_comment_holds(comment_id,post_id,hold_kind,created_at_ms)
    SELECT NEW.comment_id,NEW.post_id,'hidden_root_suppression',NEW.created_at_ms
    WHERE NEW.action='delete' AND EXISTS(
      SELECT 1 FROM community_comments c
      JOIN community_comment_write_states s ON s.comment_id=c.id
      JOIN community_comment_states public_state ON public_state.comment_id=c.id
      WHERE c.id=NEW.comment_id AND c.thread_root_id IS NULL
        AND s.status='hidden' AND public_state.status='hidden');

  UPDATE community_comment_states
    SET state_revision=state_revision+1,status='deleted',public_revision=NULL,
      deleted_at_ms=NEW.created_at_ms,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='delete' AND comment_id=NEW.comment_id AND status='published'
      AND NOT EXISTS(SELECT 1 FROM community_comment_holds WHERE comment_id=NEW.comment_id);

  INSERT INTO community_comment_write_states(comment_id,author_id,post_id,content_revision,state_revision,
    status,review_state,public_revision,publication_basis,first_published_at_ms,deleted_at_ms,
    submitted_at_ms,reviewed_at_ms,author_feedback,submitted_policy_mode,submitted_policy_source,
    submitted_policy_performance_revision,submitted_policy_global_revision,updated_at_ms)
    SELECT NEW.comment_id,NEW.actor_id,NEW.post_id,1,1,
      CASE WHEN NEW.submitted_policy_mode='post_moderation' THEN 'published' ELSE 'unpublished' END,
      'pending_review',
      CASE WHEN NEW.submitted_policy_mode='post_moderation' THEN 1 ELSE NULL END,
      CASE WHEN NEW.submitted_policy_mode='post_moderation' THEN 'post_moderation_policy' ELSE NULL END,
      CASE WHEN NEW.submitted_policy_mode='post_moderation' THEN NEW.created_at_ms ELSE NULL END,NULL,
      NEW.created_at_ms,NULL,NULL,NEW.submitted_policy_mode,NEW.submitted_policy_source,
      NEW.submitted_policy_performance_revision,NEW.submitted_policy_global_revision,NEW.created_at_ms
    WHERE NEW.action IN ('create_root','reply');
  SELECT CASE WHEN NEW.action IN ('create_root','reply') AND changes()<>1
    THEN RAISE(ABORT,'comment write state insert incomplete') END;

  UPDATE community_comment_write_states
    SET content_revision=CASE WHEN NEW.action='edit' THEN NEW.expected_content_revision+1 ELSE content_revision END,
      state_revision=state_revision+1,
      status=CASE WHEN NEW.action='delete' THEN 'deleted'
        WHEN NEW.submitted_policy_mode='post_moderation' THEN 'published'
        WHEN public_revision IS NOT NULL THEN 'published' ELSE 'unpublished' END,
      review_state=CASE WHEN NEW.action='edit' THEN 'pending_review' ELSE review_state END,
      public_revision=CASE WHEN NEW.action='delete' THEN NULL
        WHEN NEW.submitted_policy_mode='post_moderation' THEN NEW.expected_content_revision+1
        ELSE public_revision END,
      publication_basis=CASE WHEN NEW.action='delete' THEN NULL
        WHEN NEW.submitted_policy_mode='post_moderation' THEN 'post_moderation_policy'
        ELSE publication_basis END,
      first_published_at_ms=CASE WHEN NEW.action='edit' AND NEW.submitted_policy_mode='post_moderation'
        THEN coalesce(first_published_at_ms,NEW.created_at_ms) ELSE first_published_at_ms END,
      deleted_at_ms=CASE WHEN NEW.action='delete' THEN NEW.created_at_ms ELSE NULL END,
      submitted_at_ms=CASE WHEN NEW.action='edit' THEN NEW.created_at_ms ELSE submitted_at_ms END,
      reviewed_at_ms=CASE WHEN NEW.action='edit' THEN NULL ELSE reviewed_at_ms END,
      author_feedback=CASE WHEN NEW.action IN ('edit','delete') THEN NULL ELSE author_feedback END,
      submitted_policy_mode=CASE WHEN NEW.action='edit' THEN NEW.submitted_policy_mode ELSE submitted_policy_mode END,
      submitted_policy_source=CASE WHEN NEW.action='edit' THEN NEW.submitted_policy_source ELSE submitted_policy_source END,
      submitted_policy_performance_revision=CASE WHEN NEW.action='edit'
        THEN NEW.submitted_policy_performance_revision ELSE submitted_policy_performance_revision END,
      submitted_policy_global_revision=CASE WHEN NEW.action='edit'
        THEN NEW.submitted_policy_global_revision ELSE submitted_policy_global_revision END,
      updated_at_ms=NEW.created_at_ms
    WHERE NEW.action IN ('edit','delete') AND comment_id=NEW.comment_id
      AND author_id=NEW.actor_id AND content_revision=NEW.expected_content_revision
      AND state_revision=NEW.expected_state_revision
      AND (NEW.action<>'edit' OR (status IN ('unpublished','published') AND review_state<>'pending_review'))
      AND status<>'deleted';
  SELECT CASE WHEN NEW.action IN ('edit','delete') AND changes()<>1
    THEN RAISE(ABORT,'comment write state update incomplete') END;

  UPDATE community_comment_states
    SET content_revision=(SELECT content_revision FROM community_comment_write_states WHERE comment_id=NEW.comment_id),
      state_revision=state_revision+1,status='published',
      public_revision=(SELECT public_revision FROM community_comment_write_states WHERE comment_id=NEW.comment_id),
      first_published_at_ms=(SELECT first_published_at_ms FROM community_comment_write_states WHERE comment_id=NEW.comment_id),
      deleted_at_ms=NULL,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='edit' AND comment_id=NEW.comment_id
      AND EXISTS(SELECT 1 FROM community_comment_write_states
        WHERE comment_id=NEW.comment_id AND status='published');
  SELECT CASE WHEN NEW.action='edit' AND EXISTS(
      SELECT 1 FROM community_comment_write_states
      WHERE comment_id=NEW.comment_id AND status='published')
      AND changes()<>1
    THEN RAISE(ABORT,'comment public projection update incomplete') END;

  INSERT INTO community_comment_states(comment_id,content_revision,state_revision,status,public_revision,
    first_published_at_ms,deleted_at_ms,updated_at_ms)
    SELECT s.comment_id,s.content_revision,1,'published',s.public_revision,
      s.first_published_at_ms,NULL,s.updated_at_ms
    FROM community_comment_write_states s
    WHERE s.comment_id=NEW.comment_id AND NEW.action IN ('create_root','reply','edit')
      AND s.status='published'
      AND NOT EXISTS(SELECT 1 FROM community_comment_states p WHERE p.comment_id=s.comment_id);

  INSERT INTO community_comment_rate_windows(actor_id,action,window_start_ms,used_count,updated_at_ms)
    SELECT NEW.actor_id,NEW.action,(NEW.created_at_ms/60000)*60000,1,NEW.created_at_ms
    WHERE NEW.action<>'delete'
    ON CONFLICT(actor_id,action,window_start_ms) DO UPDATE SET
      used_count=community_comment_rate_windows.used_count+1,
      updated_at_ms=excluded.updated_at_ms;

  UPDATE community_comment_operations
    SET applied=1,receipt_json=(
      SELECT json_object(
        'contractVersion','lwcc.community.v2',
        'schemaVersion','lwcc.comments.write.v1',
        'operationId',NEW.operation_id,
        'action',NEW.action,
        'actorId',NEW.actor_id,
        'postId',NEW.post_id,
        'commentId',NEW.comment_id,
        'threadRootId',c.thread_root_id,
        'replyTargetId',c.reply_target_id,
        'status',s.status,
        'reviewState',s.review_state,
        'contentRevision',s.content_revision,
        'stateRevision',s.state_revision,
        'publicRevision',s.public_revision,
        'publicationBasis',s.publication_basis,
        'firstPublishedAt',CASE WHEN s.first_published_at_ms IS NULL THEN NULL
          ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.first_published_at_ms/1000.0,'unixepoch') END,
        'deletedAt',CASE WHEN s.deleted_at_ms IS NULL THEN NULL
          ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.deleted_at_ms/1000.0,'unixepoch') END,
        'submittedPolicy',json_object(
          'mode',s.submitted_policy_mode,
          'source',s.submitted_policy_source,
          'performancePolicyRevision',s.submitted_policy_performance_revision,
          'globalModerationRevision',s.submitted_policy_global_revision),
        'createdAt',strftime('%Y-%m-%dT%H:%M:%fZ',c.created_at_ms/1000.0,'unixepoch'),
        'updatedAt',strftime('%Y-%m-%dT%H:%M:%fZ',s.updated_at_ms/1000.0,'unixepoch'),
        'ratePolicyRevision',NEW.rate_policy_revision,
        'replayed',json('false'))
      FROM community_comments c
      JOIN community_comment_write_states s ON s.comment_id=c.id
      WHERE c.id=NEW.comment_id)
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'comment operation receipt incomplete') END;
END;
CREATE TRIGGER community_comment_operation_guard BEFORE INSERT ON community_comment_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'comment operation must start unapplied') END;

  -- Current deny state and the D1 authz epoch are checked before resource facts.
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
      OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'comment write authorization changed') END;

  SELECT CASE WHEN NEW.action IN ('create_root','reply')
      AND EXISTS(SELECT 1 FROM community_comments WHERE id=NEW.comment_id)
    THEN RAISE(ABORT,'comment identity already exists') END;

  -- Resource visibility precedes policy and rate conflicts so hidden targets cannot
  -- be distinguished from missing resources during concurrent changes.
  SELECT CASE WHEN NEW.action<>'delete' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN community_post_states ps ON ps.post_id=p.id
    JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
    JOIN post_revision_reviews prr ON prr.post_id=p.id AND prr.revision=pr.revision
    LEFT JOIN community_submission_policies sp
      ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE p.id=NEW.post_id AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
      AND ps.status='published' AND ps.public_revision IS NOT NULL
      AND ps.published_at_ms<=NEW.created_at_ms
      AND ((ps.publication_basis='human_approved' AND prr.state='approved'
          AND prr.reviewed_at_ms IS NOT NULL AND prr.reviewed_at_ms<=NEW.created_at_ms)
        OR (ps.publication_basis='post_moderation_policy' AND prr.state IN ('pending_review','approved')
          AND sp.mode='post_moderation')))
    THEN RAISE(ABORT,'comment post unavailable') END;

  SELECT CASE WHEN NEW.action='reply' AND NOT EXISTS(
    SELECT 1 FROM community_comments root
    JOIN community_comment_write_states root_state ON root_state.comment_id=root.id
    JOIN community_comment_states root_public ON root_public.comment_id=root.id
    WHERE root.id=NEW.thread_root_id AND root.post_id=NEW.post_id
      AND root.thread_root_id IS NULL
      AND root_state.status IN ('published','deleted')
      AND root_state.post_id=NEW.post_id
      AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=root.id)
      AND ((NEW.reply_target_id IS NULL AND root_state.status='published'
          AND root_public.status='published' AND root_public.public_revision IS NOT NULL)
        OR (NEW.reply_target_id IS NOT NULL AND EXISTS(
          SELECT 1 FROM community_comments target
          JOIN community_comment_write_states target_state ON target_state.comment_id=target.id
          JOIN community_comment_states target_public ON target_public.comment_id=target.id
          WHERE target.id=NEW.reply_target_id AND target.post_id=NEW.post_id
            AND target.thread_root_id=root.id AND target.id<>root.id
            AND target_state.status='published' AND target_state.public_revision IS NOT NULL
            AND target_public.status='published' AND target_public.public_revision IS NOT NULL))))
    THEN RAISE(ABORT,'comment reply relation or public visibility conflict') END;

  SELECT CASE WHEN NEW.action='reply' AND NOT EXISTS(
    SELECT 1 FROM community_comments root
    JOIN community_comment_write_states root_state ON root_state.comment_id=root.id
    JOIN community_comment_revisions root_current_revision
      ON root_current_revision.comment_id=root.id
        AND root_current_revision.revision=root_state.content_revision
    JOIN community_comment_revision_reviews root_current_review
      ON root_current_review.comment_id=root.id
        AND root_current_review.content_revision=root_state.content_revision
    JOIN community_comment_states root_public ON root_public.comment_id=root.id
    LEFT JOIN community_comment_revisions root_public_revision
      ON root_public_revision.comment_id=root.id
        AND root_public_revision.revision=root_public.public_revision
    LEFT JOIN community_comment_revision_reviews root_public_review
      ON root_public_review.comment_id=root.id
        AND root_public_review.content_revision=root_public.public_revision
    WHERE root.id=NEW.thread_root_id AND root.post_id=NEW.post_id
      AND root.thread_root_id IS NULL
      AND root_state.status IN ('published','deleted')
      AND root_state.review_state=root_current_review.review_state
      AND root_state.submitted_at_ms=root_current_review.submitted_at_ms
      AND root_state.submitted_policy_mode=root_current_review.submitted_policy_mode
      AND root_state.submitted_policy_source=root_current_review.submitted_policy_source
      AND root_state.submitted_policy_performance_revision
        =root_current_review.submitted_policy_performance_revision
      AND root_state.submitted_policy_global_revision
        =root_current_review.submitted_policy_global_revision
      AND length(trim(root_current_revision.body))>0
      AND root_public.content_revision=root_state.content_revision
      AND root_public.public_revision IS root_state.public_revision
      AND root_public.first_published_at_ms IS root_state.first_published_at_ms
      AND root_public.deleted_at_ms IS root_state.deleted_at_ms
      AND (
        (root_state.status='published' AND root_public.status='published'
          AND root_state.public_revision IS NOT NULL
          AND root_public_revision.revision=root_state.public_revision
          AND length(trim(root_public_revision.body))>0
          AND ((root_state.publication_basis='human_approved'
              AND root_public_review.review_state='approved')
            OR (root_state.publication_basis='post_moderation_policy'
              AND root_public_review.review_state IN ('pending_review','approved')
              AND root_public_review.submitted_policy_mode='post_moderation')))
        OR (root_state.status='deleted' AND root_public.status='deleted'
          AND root_state.public_revision IS NULL AND root_public.public_revision IS NULL
          AND root_state.publication_basis IS NULL
          AND root_state.first_published_at_ms IS NOT NULL
          AND root_state.deleted_at_ms IS NOT NULL))
      AND (
        (NEW.reply_target_id IS NULL AND root_state.status='published'
          AND root_public.status='published')
        OR (NEW.reply_target_id IS NOT NULL AND EXISTS(
          SELECT 1 FROM community_comments target
          JOIN community_comment_write_states target_state
            ON target_state.comment_id=target.id
          JOIN community_comment_revisions target_current_revision
            ON target_current_revision.comment_id=target.id
              AND target_current_revision.revision=target_state.content_revision
          JOIN community_comment_revision_reviews target_current_review
            ON target_current_review.comment_id=target.id
              AND target_current_review.content_revision=target_state.content_revision
          JOIN community_comment_states target_public
            ON target_public.comment_id=target.id
          JOIN community_comment_revisions target_public_revision
            ON target_public_revision.comment_id=target.id
              AND target_public_revision.revision=target_public.public_revision
          JOIN community_comment_revision_reviews target_public_review
            ON target_public_review.comment_id=target.id
              AND target_public_review.content_revision=target_public.public_revision
          WHERE target.id=NEW.reply_target_id AND target.post_id=NEW.post_id
            AND target.thread_root_id=root.id AND target.id<>root.id
            AND target_state.status='published'
            AND target_state.review_state=target_current_review.review_state
            AND target_state.submitted_at_ms=target_current_review.submitted_at_ms
            AND target_state.submitted_policy_mode=target_current_review.submitted_policy_mode
            AND target_state.submitted_policy_source=target_current_review.submitted_policy_source
            AND target_state.submitted_policy_performance_revision
              =target_current_review.submitted_policy_performance_revision
            AND target_state.submitted_policy_global_revision
              =target_current_review.submitted_policy_global_revision
            AND length(trim(target_current_revision.body))>0
            AND target_public.status='published'
            AND target_public.content_revision=target_state.content_revision
            AND target_public.public_revision IS target_state.public_revision
            AND target_state.public_revision IS NOT NULL
            AND target_public.first_published_at_ms IS target_state.first_published_at_ms
            AND target_public.deleted_at_ms IS target_state.deleted_at_ms
            AND target_state.deleted_at_ms IS NULL
            AND length(trim(target_public_revision.body))>0
            AND ((target_state.publication_basis='human_approved'
                AND target_public_review.review_state='approved')
              OR (target_state.publication_basis='post_moderation_policy'
                AND target_public_review.review_state IN ('pending_review','approved')
                AND target_public_review.submitted_policy_mode='post_moderation')))))
  )
    THEN RAISE(ABORT,'comment reply metadata conflict') END;

  SELECT CASE WHEN NEW.action='edit' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id
      AND c.thread_root_id IS NEW.thread_root_id AND c.reply_target_id IS NEW.reply_target_id
      AND s.author_id=NEW.actor_id AND s.post_id=NEW.post_id
      AND s.status IN ('unpublished','published'))
    THEN RAISE(ABORT,'comment edit target not found') END;

  SELECT CASE WHEN NEW.action='edit' AND EXISTS(
    SELECT 1 FROM community_comment_write_states s
    JOIN community_comment_states public_state ON public_state.comment_id=s.comment_id
    WHERE s.comment_id=NEW.comment_id AND s.author_id=NEW.actor_id
      AND s.status='published' AND public_state.status IN ('hidden','deleted'))
    THEN RAISE(ABORT,'comment edit visibility conflict') END;

  SELECT CASE WHEN NEW.action='edit' AND EXISTS(
    SELECT 1 FROM community_comments c
    WHERE c.id=NEW.comment_id AND c.thread_root_id IS NOT NULL
      AND NOT EXISTS(
        SELECT 1 FROM community_comments root
        JOIN community_comment_write_states root_state ON root_state.comment_id=root.id
        JOIN community_comment_states root_public ON root_public.comment_id=root.id
        WHERE root.id=c.thread_root_id AND root.post_id=c.post_id AND root.thread_root_id IS NULL
          AND root_state.status IN ('published','deleted')
          AND root_public.status IN ('published','deleted')
          AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=root.id)))
    THEN RAISE(ABORT,'comment edit visibility conflict') END;

  SELECT CASE WHEN NEW.action='edit' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    JOIN community_comment_revisions current_revision
      ON current_revision.comment_id=c.id AND current_revision.revision=s.content_revision
    JOIN community_comment_revision_reviews current_review
      ON current_review.comment_id=c.id AND current_review.content_revision=s.content_revision
    LEFT JOIN community_comment_states public_state ON public_state.comment_id=c.id
    LEFT JOIN community_comment_revisions public_revision
      ON public_revision.comment_id=c.id
        AND public_revision.revision=public_state.public_revision
    LEFT JOIN community_comment_revision_reviews public_review
      ON public_review.comment_id=c.id
        AND public_review.content_revision=public_state.public_revision
    WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id
      AND s.author_id=NEW.actor_id AND s.post_id=NEW.post_id
      AND s.review_state=current_review.review_state
      AND s.submitted_at_ms=current_review.submitted_at_ms
      AND s.submitted_policy_mode=current_review.submitted_policy_mode
      AND s.submitted_policy_source=current_review.submitted_policy_source
      AND s.submitted_policy_performance_revision
        =current_review.submitted_policy_performance_revision
      AND s.submitted_policy_global_revision
        =current_review.submitted_policy_global_revision
      AND length(trim(current_revision.body))>0
      AND (
        (s.status='published'
          AND public_state.status='published' AND public_state.public_revision IS NOT NULL
          AND public_state.content_revision=s.content_revision
          AND public_state.public_revision IS s.public_revision
          AND public_state.first_published_at_ms IS s.first_published_at_ms
          AND public_state.deleted_at_ms IS s.deleted_at_ms
          AND s.first_published_at_ms IS NOT NULL AND s.deleted_at_ms IS NULL
          AND length(trim(public_revision.body))>0
          AND ((s.publication_basis='human_approved' AND public_review.review_state='approved')
            OR (s.publication_basis='post_moderation_policy'
              AND public_review.review_state IN ('pending_review','approved')
              AND public_review.submitted_policy_mode='post_moderation')))
        OR (s.status='unpublished' AND public_state.comment_id IS NULL
          AND s.public_revision IS NULL AND s.publication_basis IS NULL
          AND s.first_published_at_ms IS NULL AND s.deleted_at_ms IS NULL
          AND s.submitted_policy_mode='pre_moderation'
          AND s.review_state IN ('pending_review','rejected')))
      AND (c.thread_root_id IS NULL OR EXISTS(
        SELECT 1 FROM community_comments root
        JOIN community_comment_write_states root_state ON root_state.comment_id=root.id
        JOIN community_comment_revisions root_current_revision
          ON root_current_revision.comment_id=root.id
            AND root_current_revision.revision=root_state.content_revision
        JOIN community_comment_revision_reviews root_current_review
          ON root_current_review.comment_id=root.id
            AND root_current_review.content_revision=root_state.content_revision
        JOIN community_comment_states root_public ON root_public.comment_id=root.id
        LEFT JOIN community_comment_revisions root_public_revision
          ON root_public_revision.comment_id=root.id
            AND root_public_revision.revision=root_public.public_revision
        LEFT JOIN community_comment_revision_reviews root_public_review
          ON root_public_review.comment_id=root.id
            AND root_public_review.content_revision=root_public.public_revision
        WHERE root.id=c.thread_root_id AND root.post_id=c.post_id
          AND root.thread_root_id IS NULL
          AND root_state.status IN ('published','deleted')
          AND root_state.review_state=root_current_review.review_state
          AND root_state.submitted_at_ms=root_current_review.submitted_at_ms
          AND root_state.submitted_policy_mode=root_current_review.submitted_policy_mode
          AND root_state.submitted_policy_source=root_current_review.submitted_policy_source
          AND root_state.submitted_policy_performance_revision
            =root_current_review.submitted_policy_performance_revision
          AND root_state.submitted_policy_global_revision
            =root_current_review.submitted_policy_global_revision
          AND length(trim(root_current_revision.body))>0
          AND root_public.content_revision=root_state.content_revision
          AND root_public.public_revision IS root_state.public_revision
          AND root_public.first_published_at_ms IS root_state.first_published_at_ms
          AND root_public.deleted_at_ms IS root_state.deleted_at_ms
          AND (
            (root_state.status='published' AND root_public.status='published'
              AND root_state.public_revision IS NOT NULL
              AND root_public_revision.revision=root_state.public_revision
              AND length(trim(root_public_revision.body))>0
              AND ((root_state.publication_basis='human_approved'
                  AND root_public_review.review_state='approved')
                OR (root_state.publication_basis='post_moderation_policy'
                  AND root_public_review.review_state IN ('pending_review','approved')
                  AND root_public_review.submitted_policy_mode='post_moderation')))
            OR (root_state.status='deleted' AND root_public.status='deleted'
              AND root_state.public_revision IS NULL
              AND root_public.public_revision IS NULL
              AND root_state.publication_basis IS NULL
              AND root_state.first_published_at_ms IS NOT NULL
              AND root_state.deleted_at_ms IS NOT NULL))
          AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=root.id))))
    THEN RAISE(ABORT,'comment edit metadata conflict') END;

  SELECT CASE WHEN NEW.action='edit' AND EXISTS(
    SELECT 1 FROM community_comment_write_states s
    WHERE s.comment_id=NEW.comment_id AND s.author_id=NEW.actor_id
      AND s.review_state='pending_review')
    THEN RAISE(ABORT,'comment edit pending conflict') END;

  SELECT CASE WHEN NEW.action='edit' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id
      AND c.thread_root_id IS NEW.thread_root_id AND c.reply_target_id IS NEW.reply_target_id
      AND s.author_id=NEW.actor_id AND s.post_id=NEW.post_id
      AND s.content_revision=NEW.expected_content_revision
      AND s.state_revision=NEW.expected_state_revision)
    THEN RAISE(ABORT,'comment edit revision conflict') END;

  SELECT CASE WHEN NEW.action='delete'
    AND EXISTS(SELECT 1 FROM community_comments c
      WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id)
    AND NOT EXISTS(
      SELECT 1 FROM community_comments c
      JOIN community_comment_write_states s ON s.comment_id=c.id
      JOIN community_comment_revisions current_revision
        ON current_revision.comment_id=c.id AND current_revision.revision=s.content_revision
      JOIN community_comment_revision_reviews current_review
        ON current_review.comment_id=c.id AND current_review.content_revision=s.content_revision
      LEFT JOIN community_comment_states public_state ON public_state.comment_id=c.id
      LEFT JOIN community_comment_revisions public_revision
        ON public_revision.comment_id=c.id
          AND public_revision.revision=public_state.public_revision
      LEFT JOIN community_comment_revision_reviews public_review
        ON public_review.comment_id=c.id
          AND public_review.content_revision=public_state.public_revision
      WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id
        AND s.author_id=NEW.actor_id AND s.post_id=NEW.post_id
        AND s.review_state=current_review.review_state
        AND s.submitted_at_ms=current_review.submitted_at_ms
        AND s.submitted_policy_mode=current_review.submitted_policy_mode
        AND s.submitted_policy_source=current_review.submitted_policy_source
        AND s.submitted_policy_performance_revision
          =current_review.submitted_policy_performance_revision
        AND s.submitted_policy_global_revision
          =current_review.submitted_policy_global_revision
        AND length(trim(current_revision.body))>0
        AND (
          (s.status='published'
            AND public_state.status='published' AND public_state.public_revision IS NOT NULL
            AND public_state.content_revision=s.content_revision
            AND public_state.public_revision IS s.public_revision
            AND public_state.first_published_at_ms IS s.first_published_at_ms
            AND public_state.deleted_at_ms IS s.deleted_at_ms
            AND s.public_revision IS NOT NULL
            AND s.first_published_at_ms IS NOT NULL AND s.deleted_at_ms IS NULL
            AND length(trim(public_revision.body))>0
            AND ((s.publication_basis='human_approved'
                AND public_review.review_state='approved')
              OR (s.publication_basis='post_moderation_policy'
                AND public_review.review_state IN ('pending_review','approved')
                AND public_review.submitted_policy_mode='post_moderation')))
          OR (s.status='unpublished' AND public_state.comment_id IS NULL
            AND s.public_revision IS NULL AND s.publication_basis IS NULL
            AND s.first_published_at_ms IS NULL AND s.deleted_at_ms IS NULL
            AND s.submitted_policy_mode='pre_moderation'
            AND s.review_state IN ('pending_review','rejected'))
          OR (s.status='hidden' AND (
            (s.first_published_at_ms IS NULL AND public_state.comment_id IS NULL)
            OR (s.first_published_at_ms IS NOT NULL
              AND public_state.status='hidden' AND public_state.public_revision IS NULL
              AND public_state.content_revision=s.content_revision
              AND public_state.first_published_at_ms IS s.first_published_at_ms
              AND public_state.deleted_at_ms IS s.deleted_at_ms)))
          OR (s.status='deleted' AND (
            public_state.comment_id IS NULL
            OR (public_state.status='deleted' AND public_state.public_revision IS NULL
              AND public_state.content_revision=s.content_revision
              AND public_state.first_published_at_ms IS s.first_published_at_ms
              AND public_state.deleted_at_ms IS s.deleted_at_ms))))
        AND (c.thread_root_id IS NULL OR EXISTS(
          SELECT 1 FROM community_comments root
          WHERE root.id=c.thread_root_id AND root.post_id=c.post_id
            AND root.thread_root_id IS NULL)))
    THEN RAISE(ABORT,'comment delete metadata conflict') END;

  SELECT CASE WHEN NEW.action<>'delete' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE p.id=NEW.post_id AND pp.revision=NEW.expected_policy_revision
      AND g.singleton=1 AND g.revision=NEW.expected_global_moderation_revision)
    THEN RAISE(ABORT,'comment policy revision conflict') END;

  SELECT CASE WHEN NEW.action<>'delete' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE p.id=NEW.post_id AND pp.revision=NEW.expected_policy_revision
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
      AND pp.comments_mode='open'
      AND g.singleton=1 AND g.revision=NEW.expected_global_moderation_revision
      AND NEW.submitted_policy_mode=CASE WHEN EXISTS(SELECT 1 FROM content_safety_review_holds
        WHERE target_kind='comment_operation' AND target_id=NEW.operation_id) THEN 'pre_moderation' ELSE coalesce(pp.moderation_mode_override,g.mode) END
      AND NEW.submitted_policy_source=CASE WHEN pp.moderation_mode_override IS NULL THEN 'global' ELSE 'performance' END)
    THEN RAISE(ABORT,'comment lane forbidden') END;

  SELECT CASE WHEN NEW.action<>'delete' AND NOT EXISTS(
    SELECT 1 FROM community_comment_rate_policies rp
    WHERE rp.revision=(SELECT max(revision) FROM community_comment_rate_policies)
      AND rp.revision=NEW.expected_rate_policy_revision
      AND rp.revision=NEW.rate_policy_revision
      AND NEW.rate_limit=CASE NEW.action
        WHEN 'create_root' THEN rp.create_root_limit
        WHEN 'reply' THEN rp.reply_limit WHEN 'edit' THEN rp.edit_limit END)
    THEN RAISE(ABORT,'comment rate policy revision conflict') END;

  SELECT CASE WHEN NEW.action<>'delete' AND EXISTS(
    SELECT 1 FROM community_comment_rate_windows rw
    WHERE rw.actor_id=NEW.actor_id AND rw.action=NEW.action
      AND rw.window_start_ms=(NEW.created_at_ms/60000)*60000
      AND rw.used_count>=NEW.rate_limit)
    THEN RAISE(ABORT,'comment quota exceeded') END;

  SELECT CASE WHEN NEW.action='delete' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    WHERE c.id=NEW.comment_id AND c.post_id=NEW.post_id AND c.author_id=NEW.actor_id
      AND c.thread_root_id IS NEW.thread_root_id AND c.reply_target_id IS NEW.reply_target_id
      AND s.author_id=NEW.actor_id AND s.post_id=NEW.post_id
      AND s.content_revision=NEW.expected_content_revision
      AND s.state_revision=NEW.expected_state_revision AND s.status<>'deleted')
    THEN RAISE(ABORT,'comment delete owner or revision conflict') END;
END;
CREATE TRIGGER community_comment_operation_no_delete
BEFORE DELETE ON community_comment_operations
BEGIN SELECT RAISE(ABORT,'comment operation is immutable'); END;
CREATE TRIGGER community_comment_operation_no_update
BEFORE UPDATE ON community_comment_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.actor_display_name IS NOT OLD.actor_display_name
  OR NEW.session_public_id IS NOT OLD.session_public_id
  OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.request_hash IS NOT OLD.request_hash
  OR NEW.action IS NOT OLD.action OR NEW.path_target_id IS NOT OLD.path_target_id
  OR NEW.comment_id IS NOT OLD.comment_id OR NEW.post_id IS NOT OLD.post_id
  OR NEW.thread_root_id IS NOT OLD.thread_root_id OR NEW.reply_target_id IS NOT OLD.reply_target_id
  OR NEW.body IS NOT OLD.body OR NEW.expected_content_revision IS NOT OLD.expected_content_revision
  OR NEW.expected_state_revision IS NOT OLD.expected_state_revision
  OR NEW.expected_policy_revision IS NOT OLD.expected_policy_revision
  OR NEW.expected_global_moderation_revision IS NOT OLD.expected_global_moderation_revision
  OR NEW.expected_rate_policy_revision IS NOT OLD.expected_rate_policy_revision
  OR NEW.submitted_policy_mode IS NOT OLD.submitted_policy_mode
  OR NEW.submitted_policy_source IS NOT OLD.submitted_policy_source
  OR NEW.submitted_policy_performance_revision IS NOT OLD.submitted_policy_performance_revision
  OR NEW.submitted_policy_global_revision IS NOT OLD.submitted_policy_global_revision
  OR NEW.rate_policy_revision IS NOT OLD.rate_policy_revision OR NEW.rate_limit IS NOT OLD.rate_limit
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'comment operation is immutable'); END;
CREATE TRIGGER community_comment_rate_policy_guard BEFORE INSERT ON community_comment_rate_policies
WHEN NEW.revision<>coalesce((SELECT max(revision) FROM community_comment_rate_policies),0)+1
  OR (EXISTS(SELECT 1 FROM community_comment_rate_policies)
    AND NEW.created_at_ms<(SELECT max(created_at_ms) FROM community_comment_rate_policies))
BEGIN SELECT RAISE(ABORT,'invalid comment rate policy version'); END;
CREATE TRIGGER community_comment_rate_policy_no_delete BEFORE DELETE ON community_comment_rate_policies
BEGIN SELECT RAISE(ABORT,'comment rate policy is required'); END;
CREATE TRIGGER community_comment_rate_policy_no_update BEFORE UPDATE ON community_comment_rate_policies
BEGIN SELECT RAISE(ABORT,'comment rate policy is immutable'); END;
CREATE TRIGGER community_comment_rate_window_insert_guard BEFORE INSERT ON community_comment_rate_windows
WHEN NEW.used_count<>1
  OR NOT EXISTS(SELECT 1 FROM community_comment_operations o
    WHERE o.actor_id=NEW.actor_id AND o.action=NEW.action AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms)
BEGIN SELECT RAISE(ABORT,'comment rate window requires applied operation'); END;
CREATE TRIGGER community_comment_rate_window_update_guard BEFORE UPDATE ON community_comment_rate_windows
WHEN NEW.actor_id IS NOT OLD.actor_id OR NEW.action IS NOT OLD.action
  OR NEW.window_start_ms IS NOT OLD.window_start_ms
  OR NEW.used_count<>OLD.used_count+1
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR NOT EXISTS(SELECT 1 FROM community_comment_operations o
    WHERE o.actor_id=NEW.actor_id AND o.action=NEW.action AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms
      AND NEW.used_count<=o.rate_limit)
BEGIN SELECT RAISE(ABORT,'invalid comment rate window increment'); END;
CREATE TRIGGER community_comment_relation_guard BEFORE INSERT ON community_comments
WHEN (NEW.thread_root_id IS NULL AND NEW.reply_target_id IS NOT NULL)
  OR (NEW.thread_root_id IS NOT NULL AND (
    NEW.thread_root_id=NEW.id
    OR NOT EXISTS(SELECT 1 FROM community_comments root
      WHERE root.id=NEW.thread_root_id AND root.post_id=NEW.post_id AND root.thread_root_id IS NULL)
    OR (NEW.reply_target_id IS NOT NULL AND (
      NEW.reply_target_id=NEW.id
      OR NOT EXISTS(SELECT 1 FROM community_comments target
        WHERE target.id=NEW.reply_target_id AND target.post_id=NEW.post_id
          AND (target.id=NEW.thread_root_id OR target.thread_root_id=NEW.thread_root_id))
    ))
  ))
BEGIN SELECT RAISE(ABORT,'invalid comment thread relation'); END;
CREATE TRIGGER community_comment_revision_insert_guard BEFORE INSERT ON community_comment_revisions
WHEN NEW.revision<>coalesce((SELECT max(revision) FROM community_comment_revisions WHERE comment_id=NEW.comment_id),0)+1
  OR NEW.created_at_ms<(SELECT created_at_ms FROM community_comments WHERE id=NEW.comment_id)
  OR instr(NEW.body,char(0))>0
BEGIN SELECT RAISE(ABORT,'invalid comment revision'); END;
CREATE TRIGGER community_comment_revision_no_delete BEFORE DELETE ON community_comment_revisions
BEGIN SELECT RAISE(ABORT,'comment revision is immutable'); END;
CREATE TRIGGER community_comment_revision_no_update BEFORE UPDATE ON community_comment_revisions
BEGIN SELECT RAISE(ABORT,'comment revision is immutable'); END;
CREATE TRIGGER community_comment_revision_review_apply
AFTER UPDATE OF review_state ON community_comment_revision_reviews
BEGIN
  UPDATE community_comment_write_states
    SET state_revision=state_revision+1,
      status=CASE WHEN NEW.review_state='approved' THEN 'published'
        WHEN submitted_policy_mode='pre_moderation' AND public_revision IS NOT NULL THEN 'published'
        WHEN submitted_policy_mode='pre_moderation' THEN 'unpublished'
        ELSE 'hidden' END,
      review_state=NEW.review_state,
      public_revision=CASE WHEN NEW.review_state='approved' THEN content_revision
        WHEN submitted_policy_mode='pre_moderation' THEN public_revision
        ELSE NULL END,
      publication_basis=CASE WHEN NEW.review_state='approved' THEN 'human_approved'
        WHEN submitted_policy_mode='pre_moderation' THEN publication_basis
        ELSE NULL END,
      first_published_at_ms=CASE WHEN NEW.review_state='approved'
        THEN coalesce(first_published_at_ms,NEW.reviewed_at_ms) ELSE first_published_at_ms END,
      reviewed_at_ms=NEW.reviewed_at_ms,author_feedback=NEW.author_feedback,
      updated_at_ms=NEW.reviewed_at_ms
    WHERE comment_id=NEW.comment_id AND content_revision=NEW.content_revision
      AND review_state=OLD.review_state;
  SELECT CASE WHEN changes()<>1
    THEN RAISE(ABORT,'comment review state projection incomplete') END;

  UPDATE community_comment_states
    SET content_revision=(SELECT content_revision FROM community_comment_write_states
        WHERE comment_id=NEW.comment_id),
      state_revision=state_revision+1,
      status=CASE WHEN NEW.review_state='approved' THEN 'published'
        WHEN (SELECT submitted_policy_mode FROM community_comment_write_states
          WHERE comment_id=NEW.comment_id)='pre_moderation'
          AND EXISTS(SELECT 1 FROM community_comment_write_states s
            WHERE s.comment_id=NEW.comment_id AND s.public_revision IS NOT NULL)
        THEN 'published' ELSE 'hidden' END,
      public_revision=(SELECT public_revision FROM community_comment_write_states
        WHERE comment_id=NEW.comment_id),
      deleted_at_ms=NULL,updated_at_ms=NEW.reviewed_at_ms
    WHERE comment_id=NEW.comment_id;

  INSERT INTO community_comment_states(comment_id,content_revision,state_revision,status,public_revision,
    first_published_at_ms,deleted_at_ms,updated_at_ms)
    SELECT s.comment_id,s.content_revision,1,'published',s.public_revision,
      s.first_published_at_ms,NULL,s.updated_at_ms
    FROM community_comment_write_states s
    WHERE s.comment_id=NEW.comment_id AND NEW.review_state='approved'
      AND NOT EXISTS(SELECT 1 FROM community_comment_states p WHERE p.comment_id=s.comment_id);
END;
CREATE TRIGGER community_comment_revision_review_insert_guard
BEFORE INSERT ON community_comment_revision_reviews
WHEN NOT EXISTS(SELECT 1 FROM community_comment_operations o
  WHERE o.comment_id=NEW.comment_id AND o.post_id=(SELECT post_id FROM community_comments WHERE id=NEW.comment_id)
    AND o.action IN ('create_root','reply','edit') AND o.applied=0
    AND NEW.content_revision=coalesce(o.expected_content_revision,0)+1
    AND NEW.review_state='pending_review' AND NEW.submitted_at_ms=o.created_at_ms
    AND NEW.reviewed_at_ms IS NULL AND NEW.author_feedback IS NULL
    AND NEW.submitted_policy_mode=o.submitted_policy_mode
    AND NEW.submitted_policy_source=o.submitted_policy_source
    AND NEW.submitted_policy_performance_revision=o.submitted_policy_performance_revision
    AND NEW.submitted_policy_global_revision=o.submitted_policy_global_revision)
BEGIN SELECT RAISE(ABORT,'comment revision review requires original submission'); END;
CREATE TRIGGER community_comment_revision_review_no_delete
BEFORE DELETE ON community_comment_revision_reviews
BEGIN SELECT RAISE(ABORT,'comment revision review must be retained'); END;
CREATE TRIGGER community_comment_revision_review_no_update
BEFORE UPDATE ON community_comment_revision_reviews
WHEN NEW.comment_id IS NOT OLD.comment_id OR NEW.content_revision IS NOT OLD.content_revision
  OR NEW.submitted_at_ms IS NOT OLD.submitted_at_ms
  OR NEW.submitted_policy_mode IS NOT OLD.submitted_policy_mode
  OR NEW.submitted_policy_source IS NOT OLD.submitted_policy_source
  OR NEW.submitted_policy_performance_revision IS NOT OLD.submitted_policy_performance_revision
  OR NEW.submitted_policy_global_revision IS NOT OLD.submitted_policy_global_revision
  OR NEW.reviewed_at_ms IS NULL
  OR NOT (
    (OLD.review_state='pending_review' AND NEW.review_state IN ('approved','rejected'))
    OR (OLD.review_state='rejected' AND NEW.review_state='approved'
      AND NEW.author_feedback IS NULL
      AND EXISTS(SELECT 1 FROM community_appeal_admin_operations o
        JOIN community_appeals a ON a.appeal_id=o.appeal_id
        WHERE o.applied=0 AND o.action='appeals:review' AND o.decision='uphold'
          AND a.target_kind='comment' AND a.target_id=NEW.comment_id
          AND a.decision_content_revision=NEW.content_revision
          AND o.created_at_ms=NEW.reviewed_at_ms))
  )
BEGIN SELECT RAISE(ABORT,'comment revision review is immutable'); END;
CREATE TRIGGER community_comment_state_insert_guard BEFORE INSERT ON community_comment_states
WHEN NEW.state_revision<>1
  OR NEW.updated_at_ms<(SELECT created_at_ms FROM community_comments WHERE id=NEW.comment_id)
  OR NEW.updated_at_ms<(SELECT created_at_ms FROM community_comment_revisions
    WHERE comment_id=NEW.comment_id AND revision=NEW.content_revision)
  OR (NEW.first_published_at_ms IS NOT NULL AND NEW.first_published_at_ms
    <(SELECT created_at_ms FROM community_comments WHERE id=NEW.comment_id))
BEGIN SELECT RAISE(ABORT,'invalid initial comment state'); END;
CREATE TRIGGER community_comment_state_no_delete BEFORE DELETE ON community_comment_states
BEGIN SELECT RAISE(ABORT,'comment state must be retained'); END;
CREATE TRIGGER community_comment_state_update_guard BEFORE UPDATE ON community_comment_states
WHEN NEW.comment_id IS NOT OLD.comment_id
  OR NEW.state_revision<>OLD.state_revision+1
  OR NEW.content_revision NOT IN (OLD.content_revision,OLD.content_revision+1)
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR (NEW.first_published_at_ms IS NOT OLD.first_published_at_ms
    AND (OLD.first_published_at_ms IS NOT NULL OR NEW.first_published_at_ms IS NULL))
  OR (NEW.deleted_at_ms IS NOT OLD.deleted_at_ms
    AND (OLD.deleted_at_ms IS NOT NULL OR NEW.deleted_at_ms IS NULL))
  OR (NEW.first_published_at_ms IS NOT NULL AND NEW.first_published_at_ms
    <(SELECT created_at_ms FROM community_comments WHERE id=NEW.comment_id))
  OR (NEW.first_published_at_ms IS NOT NULL AND NEW.first_published_at_ms>NEW.updated_at_ms)
  OR (NEW.deleted_at_ms IS NOT NULL AND (NEW.first_published_at_ms IS NULL
    OR NEW.deleted_at_ms<NEW.first_published_at_ms OR NEW.deleted_at_ms>NEW.updated_at_ms))
BEGIN SELECT RAISE(ABORT,'comment state revision or pointer conflict'); END;
CREATE TRIGGER community_comment_write_state_insert_guard
BEFORE INSERT ON community_comment_write_states
WHEN NOT EXISTS(SELECT 1 FROM community_comment_operations o
  JOIN community_comments c ON c.id=NEW.comment_id AND c.post_id=NEW.post_id
    AND c.author_id=NEW.author_id AND c.thread_root_id IS o.thread_root_id
    AND c.reply_target_id IS o.reply_target_id
  JOIN community_comment_revision_reviews rr
    ON rr.comment_id=NEW.comment_id AND rr.content_revision=NEW.content_revision
  WHERE o.operation_id=(SELECT operation_id FROM community_comment_operations
      WHERE comment_id=NEW.comment_id AND action IN ('create_root','reply') AND applied=0
      ORDER BY created_at_ms DESC,operation_id DESC LIMIT 1)
    AND o.actor_id=NEW.author_id AND o.comment_id=NEW.comment_id AND o.post_id=NEW.post_id
    AND NEW.content_revision=1 AND NEW.state_revision=1
    AND NEW.submitted_at_ms=o.created_at_ms AND NEW.updated_at_ms=o.created_at_ms
    AND NEW.submitted_policy_mode=o.submitted_policy_mode
    AND NEW.submitted_policy_source=o.submitted_policy_source
    AND NEW.submitted_policy_performance_revision=o.submitted_policy_performance_revision
    AND NEW.submitted_policy_global_revision=o.submitted_policy_global_revision
    AND rr.submitted_at_ms=NEW.submitted_at_ms
    AND rr.submitted_policy_mode=NEW.submitted_policy_mode
    AND rr.submitted_policy_source=NEW.submitted_policy_source
    AND rr.submitted_policy_performance_revision=NEW.submitted_policy_performance_revision
    AND rr.submitted_policy_global_revision=NEW.submitted_policy_global_revision
    AND ((NEW.status='unpublished' AND NEW.review_state='pending_review'
        AND NEW.public_revision IS NULL AND NEW.publication_basis IS NULL
        AND NEW.first_published_at_ms IS NULL AND NEW.deleted_at_ms IS NULL
        AND NEW.reviewed_at_ms IS NULL AND NEW.author_feedback IS NULL
        AND NEW.submitted_policy_mode='pre_moderation')
      OR (NEW.status='published' AND NEW.review_state='pending_review'
        AND NEW.public_revision=1 AND NEW.publication_basis='post_moderation_policy'
        AND NEW.first_published_at_ms=o.created_at_ms AND NEW.deleted_at_ms IS NULL
        AND NEW.reviewed_at_ms IS NULL AND NEW.author_feedback IS NULL
        AND NEW.submitted_policy_mode='post_moderation')))
BEGIN SELECT RAISE(ABORT,'comment write state requires original create/reply operation'); END;
CREATE TRIGGER community_comment_write_state_no_delete
BEFORE DELETE ON community_comment_write_states
BEGIN SELECT RAISE(ABORT,'comment write state must be retained'); END;
CREATE TRIGGER community_comment_write_state_update_guard
BEFORE UPDATE ON community_comment_write_states
BEGIN
  SELECT CASE WHEN NEW.comment_id IS NOT OLD.comment_id OR NEW.author_id IS NOT OLD.author_id
    OR NEW.post_id IS NOT OLD.post_id OR NEW.state_revision<>OLD.state_revision+1
    OR NEW.content_revision NOT IN (OLD.content_revision,OLD.content_revision+1)
    OR NEW.updated_at_ms<OLD.updated_at_ms
    THEN RAISE(ABORT,'comment write state revision or operation conflict') END;
END;
CREATE TRIGGER community_content_outbox_insert_guard
BEFORE INSERT ON community_content_outbox
WHEN NOT (
  EXISTS(
    SELECT 1 FROM community_moderation_operations o
    JOIN community_post_states s ON s.post_id=o.post_id
    WHERE o.operation_id=NEW.operation_id AND o.applied=0
      AND NEW.created_at_ms=o.created_at_ms
      AND NEW.event_json=json_object(
        'operationId',o.operation_id,'action',o.action,'postId',o.post_id,
        'contentRevision',o.content_revision,'stateRevision',s.state_revision
      )
      AND s.state_revision=o.expected_state_revision+1
  )
  OR EXISTS(
    SELECT 1 FROM community_post_edit_moderation_operations o
    JOIN community_post_states s ON s.post_id=o.post_id
    WHERE o.operation_id=NEW.operation_id
      AND NEW.created_at_ms=o.created_at_ms
      AND NEW.event_json=json_object(
        'operationId',o.operation_id,'action',o.action,'postId',o.post_id,
        'contentRevision',o.content_revision,'stateRevision',s.state_revision
      )
      AND s.state_revision=o.expected_state_revision+1
  )
)
BEGIN SELECT RAISE(ABORT,'invalid moderation outbox'); END;
CREATE TRIGGER community_content_outbox_no_delete
BEFORE DELETE ON community_content_outbox
BEGIN SELECT RAISE(ABORT,'immutable content outbox'); END;
CREATE TRIGGER community_content_outbox_no_update
BEFORE UPDATE ON community_content_outbox
BEGIN SELECT RAISE(ABORT,'immutable content outbox'); END;
CREATE TRIGGER community_flag_insert_guard
BEFORE INSERT ON community_post_flags
WHEN NOT (
  EXISTS(
    SELECT 1 FROM community_moderation_operations o
    WHERE o.operation_id=NEW.operation_id AND o.applied=0
      AND o.action='posts:flag' AND o.post_id=NEW.post_id
      AND o.content_revision=NEW.content_revision
      AND o.actor_id=NEW.actor_id AND NEW.flag_id=o.operation_id
      AND NEW.reason_code=o.reason_code AND NEW.reason=o.reason
      AND NEW.created_at_ms=o.created_at_ms
  )
  OR EXISTS(
    SELECT 1 FROM community_post_edit_moderation_operations o
    WHERE o.operation_id=NEW.operation_id
      AND o.action='posts:flag' AND o.post_id=NEW.post_id
      AND o.content_revision=NEW.content_revision
      AND o.actor_id=NEW.actor_id AND NEW.flag_id=o.operation_id
      AND NEW.reason_code=o.reason_code AND NEW.reason=o.reason
      AND NEW.created_at_ms=o.created_at_ms
  )
)
BEGIN SELECT RAISE(ABORT,'invalid moderation flag'); END;
CREATE TRIGGER community_flag_no_delete
BEFORE DELETE ON community_post_flags
BEGIN SELECT RAISE(ABORT,'immutable post flag'); END;
CREATE TRIGGER community_flag_no_update
BEFORE UPDATE ON community_post_flags
BEGIN SELECT RAISE(ABORT,'immutable post flag'); END;
CREATE TRIGGER community_legacy_review_revoke AFTER UPDATE ON post_revision_reviews
WHEN NEW.state IN ('revoked','rejected') AND EXISTS(SELECT 1 FROM community_post_states s WHERE s.post_id=NEW.post_id AND s.public_revision=NEW.revision)
  AND NOT EXISTS(SELECT 1 FROM community_moderation_operations o WHERE o.post_id=NEW.post_id AND o.content_revision=NEW.revision
    AND o.action='posts:reject' AND o.applied=0)
BEGIN
  UPDATE community_post_states SET status='hidden',public_revision=NULL,publication_basis=NULL,state_revision=state_revision+1
    WHERE post_id=NEW.post_id AND public_revision=NEW.revision;
END;
CREATE TRIGGER community_legacy_state_sync
AFTER UPDATE ON posts
WHEN NEW.current_revision IS NOT NULL
  AND (OLD.status IS NOT NEW.status
    OR OLD.current_revision IS NOT NEW.current_revision
    OR OLD.approved_revision IS NOT NEW.approved_revision
    OR OLD.deleted_at_ms IS NOT NEW.deleted_at_ms
    OR OLD.published_at_ms IS NOT NEW.published_at_ms)
  AND NOT EXISTS(SELECT 1 FROM community_v2_post_operations o WHERE o.post_id=NEW.id)
  AND NOT EXISTS(SELECT 1 FROM community_post_edit_operations o WHERE o.post_id=NEW.id)
  AND NOT EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o WHERE o.post_id=NEW.id)
  AND NOT EXISTS(SELECT 1 FROM community_moderation_operations o WHERE o.post_id=NEW.id AND o.action='posts:restore')
  AND NOT EXISTS(SELECT 1 FROM community_appeal_admin_operations o
    JOIN community_appeals a ON a.appeal_id=o.appeal_id
    WHERE a.target_kind='post' AND a.target_id=NEW.id)
BEGIN
  INSERT INTO community_post_states(
    post_id,author_id,content_revision,state_revision,status,review_state,
    publication_rule,public_revision,publication_basis,published_at_ms,
    submitted_at_ms,reviewed_at_ms,author_feedback,updated_at_ms,origin,
    legacy_incomplete,legacy_source
  )
    SELECT NEW.id,NEW.author_id,NEW.current_revision,
      coalesce((SELECT state_revision+1 FROM community_post_states WHERE post_id=NEW.id),1),
      CASE WHEN rr.state='rejected' AND NEW.status IN ('draft','pending_review')
        THEN 'rejected' ELSE NEW.status END,
      CASE WHEN EXISTS(SELECT 1 FROM community_legacy_draft_candidates d WHERE d.id=NEW.id) THEN 'not_submitted'
        WHEN NEW.status='published' AND ar.state='approved' THEN 'approved'
        WHEN rr.state='approved' THEN 'approved'
        WHEN rr.state='rejected' THEN 'rejected'
        ELSE 'pending_review' END,
      NULL,
      CASE WHEN NEW.status='published' AND ar.state='approved' THEN NEW.approved_revision ELSE NULL END,
      CASE WHEN NEW.status='published' AND ar.state='approved' THEN 'human_approved' ELSE NULL END,
      NEW.published_at_ms,NULL,
      CASE WHEN rr.state IN ('approved','rejected') THEN rr.reviewed_at_ms ELSE NULL END,
      NULL,NEW.updated_at_ms,'legacy',
      CASE WHEN EXISTS(SELECT 1 FROM community_legacy_draft_candidates d WHERE d.id=NEW.id) THEN 0 ELSE 1 END,
      'legacy-post-facts'
    FROM post_revision_reviews rr
    LEFT JOIN post_revision_reviews ar ON ar.post_id=NEW.id AND ar.revision=NEW.approved_revision
    WHERE rr.post_id=NEW.id AND rr.revision=NEW.current_revision
    ON CONFLICT(post_id) DO UPDATE SET
      content_revision=excluded.content_revision,
      state_revision=excluded.state_revision,
      status=excluded.status,
      review_state=excluded.review_state,
      public_revision=excluded.public_revision,
      publication_basis=excluded.publication_basis,
      published_at_ms=excluded.published_at_ms,
      reviewed_at_ms=excluded.reviewed_at_ms,
      updated_at_ms=excluded.updated_at_ms,
      legacy_incomplete=max(community_post_states.legacy_incomplete,excluded.legacy_incomplete);
END;
CREATE TRIGGER community_moderation_apply AFTER INSERT ON community_moderation_operations
BEGIN
  INSERT INTO community_post_holds(post_id,hold_kind,created_at_ms,held_public_revision)
    SELECT NEW.post_id,'staff_hide_hold',NEW.created_at_ms,s.public_revision
    FROM community_post_states s WHERE NEW.action='posts:hide' AND s.post_id=NEW.post_id;
  SELECT CASE WHEN NEW.action='posts:hide' AND changes()<>1
    THEN RAISE(ABORT,'moderation hold incomplete') END;

  UPDATE post_revision_reviews SET state=CASE NEW.action WHEN 'posts:approve' THEN 'approved' ELSE 'rejected' END,
    reviewed_at_ms=NEW.created_at_ms WHERE post_id=NEW.post_id AND revision=NEW.content_revision AND NEW.action IN ('posts:approve','posts:reject');

  UPDATE posts SET
    approved_revision=CASE
      WHEN NEW.action='posts:approve' THEN NEW.content_revision
      WHEN NEW.action='posts:restore' THEN CASE
        WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='approved'
        THEN (SELECT held_public_revision FROM community_post_holds WHERE post_id=NEW.post_id AND hold_kind='staff_hide_hold')
        ELSE approved_revision END
      ELSE approved_revision END,
    status=CASE
      WHEN NEW.action='posts:approve' THEN 'published'
      WHEN NEW.action='posts:restore' THEN CASE
        WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='approved'
        THEN 'published' ELSE 'pending_review' END
      ELSE status END,
    published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
    updated_at_ms=CASE WHEN NEW.action='posts:restore' THEN NEW.created_at_ms ELSE updated_at_ms END
    WHERE id=NEW.post_id AND NEW.action IN ('posts:approve','posts:restore');

  INSERT INTO community_post_flags SELECT NEW.operation_id,NEW.operation_id,NEW.post_id,NEW.content_revision,NEW.actor_id,
    NEW.reason_code,NEW.reason,NEW.created_at_ms WHERE NEW.action='posts:flag';
  SELECT CASE WHEN NEW.action='posts:flag' AND changes()<>1 THEN RAISE(ABORT,'moderation flag incomplete') END;

  UPDATE community_post_states SET state_revision=state_revision+1,updated_at_ms=NEW.created_at_ms,
    status=CASE NEW.action WHEN 'posts:approve' THEN 'published' WHEN 'posts:reject' THEN 'rejected' WHEN 'posts:hide' THEN 'hidden' WHEN 'posts:restore' THEN 'published' ELSE status END,
    review_state=CASE NEW.action WHEN 'posts:approve' THEN 'approved' WHEN 'posts:reject' THEN 'rejected' ELSE review_state END,
    public_revision=CASE NEW.action
      WHEN 'posts:approve' THEN content_revision
      WHEN 'posts:reject' THEN NULL
      WHEN 'posts:hide' THEN NULL
      WHEN 'posts:restore' THEN (SELECT held_public_revision FROM community_post_holds WHERE post_id=NEW.post_id AND hold_kind='staff_hide_hold')
      ELSE public_revision END,
    publication_basis=CASE NEW.action
      WHEN 'posts:approve' THEN CASE WHEN publication_basis='post_moderation_policy' THEN publication_basis ELSE 'human_approved' END
      WHEN 'posts:reject' THEN NULL
      WHEN 'posts:hide' THEN NULL
      WHEN 'posts:restore' THEN CASE
        WHEN (SELECT sp.mode FROM community_post_holds h JOIN community_submission_policies sp ON sp.post_id=h.post_id AND sp.content_revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='post_moderation'
        THEN 'post_moderation_policy' ELSE 'human_approved' END
      ELSE publication_basis END,
    published_at_ms=CASE WHEN NEW.action IN ('posts:approve','posts:restore') THEN coalesce(published_at_ms,NEW.created_at_ms) ELSE published_at_ms END,
    reviewed_at_ms=CASE WHEN NEW.action IN ('posts:approve','posts:reject') THEN NEW.created_at_ms ELSE reviewed_at_ms END,
    author_feedback=CASE WHEN NEW.action='posts:reject' THEN NEW.author_feedback ELSE author_feedback END
    WHERE post_id=NEW.post_id AND content_revision=NEW.content_revision AND state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'moderation revision conflict') END;

  DELETE FROM community_post_holds
    WHERE NEW.action='posts:restore' AND post_id=NEW.post_id AND hold_kind='staff_hide_hold';
  SELECT CASE WHEN NEW.action='posts:restore' AND changes()<>1 THEN RAISE(ABORT,'moderation hold lift incomplete') END;

  UPDATE posts SET comment_count=(
    (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      WHERE rc.post_id=posts.id AND rc.thread_root_id IS NULL AND rs.status='published' AND rs.public_revision IS NOT NULL)
    + (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      JOIN community_comments rroot ON rroot.id=rc.thread_root_id
      JOIN community_comment_states rroots ON rroots.comment_id=rroot.id
      WHERE rroot.post_id=posts.id AND rroot.thread_root_id IS NULL AND rc.post_id=rroot.post_id
        AND rroots.status IN ('published','deleted','hidden')
        AND rs.status='published' AND rs.public_revision IS NOT NULL)
  ) WHERE NEW.action='posts:restore' AND id=NEW.post_id;

  UPDATE community_reports
    SET disposition_ref=NEW.operation_id,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND report_id=NEW.disposition_ref AND target_kind='post' AND target_id=NEW.post_id
      AND state='triaging' AND disposition_ref IS NULL;
  UPDATE community_appeals
    SET state='upheld',decision='uphold',state_revision=state_revision+1,
      resolution_note=NEW.reason,disposition_ref=NEW.operation_id,
      decided_at_ms=NEW.created_at_ms,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND appeal_id=NEW.disposition_ref AND target_kind='post' AND target_id=NEW.post_id
      AND decision_kind='hidden' AND state IN ('submitted','under_review') AND disposition_ref IS NULL;
  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r WHERE r.report_id=NEW.disposition_ref AND r.disposition_ref=NEW.operation_id)
    OR EXISTS(SELECT 1 FROM community_appeals a WHERE a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id AND a.state='upheld')
  ) THEN RAISE(ABORT,'moderation disposition incomplete') END;
  INSERT INTO community_appeal_audit(operation_id,source_kind,actor_id,action,appeal_id,decision,state,content_revision,state_revision,note,reason,created_at_ms)
    SELECT NEW.operation_id,'post_restore',NEW.actor_id,NEW.action,a.appeal_id,'uphold','upheld',
      a.content_revision,a.state_revision,NULL,NEW.reason,NEW.created_at_ms
    FROM community_appeals a
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id;

  INSERT INTO community_moderation_audit SELECT NEW.operation_id,NEW.actor_id,NEW.action,NEW.post_id,NEW.content_revision,
    state_revision,NEW.reason,NEW.created_at_ms FROM community_post_states WHERE post_id=NEW.post_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'moderation audit incomplete') END;

  INSERT INTO community_content_outbox(operation_id,event_json,created_at_ms) SELECT NEW.operation_id,
    json_object('operationId',NEW.operation_id,'action',NEW.action,'postId',NEW.post_id,'contentRevision',NEW.content_revision,'stateRevision',state_revision),NEW.created_at_ms
    FROM community_post_states WHERE post_id=NEW.post_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'moderation outbox incomplete') END;

  UPDATE community_moderation_operations SET applied=1,receipt_json=(SELECT CASE WHEN NEW.action='posts:flag' THEN
    json_object('contractVersion','lwcc.community.v2','operationId',NEW.operation_id,'outcome','applied','appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
      'replayed',json('false'),'action',NEW.action,'postId',NEW.post_id,'flagId',NEW.operation_id,'contentRevision',s.content_revision,'stateRevision',s.state_revision,'status',s.status)
    ELSE json_object('contractVersion','lwcc.community.v2','operationId',NEW.operation_id,'outcome','applied','appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
      'replayed',json('false'),'action',NEW.action,'postId',NEW.post_id,'contentRevision',s.content_revision,'stateRevision',s.state_revision,'status',s.status,
      'reviewState',s.review_state,'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,
      'publishedAt',CASE WHEN s.published_at_ms IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.published_at_ms/1000.0,'unixepoch') END,
      'submittedPolicy',json_object('mode',sp.mode,'source',sp.source,'performancePolicyRevision',sp.performance_policy_revision,'globalModerationRevision',sp.global_moderation_revision)) END
    FROM community_post_states s JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision WHERE s.post_id=NEW.post_id)
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'moderation receipt incomplete') END;
END;
CREATE TRIGGER community_moderation_audit_insert_guard
BEFORE INSERT ON community_moderation_audit
WHEN NOT (
  EXISTS(
    SELECT 1 FROM community_moderation_operations o
    JOIN community_post_states s ON s.post_id=o.post_id
    WHERE o.operation_id=NEW.operation_id AND o.applied=0
      AND o.actor_id=NEW.actor_id AND o.action=NEW.action
      AND o.post_id=NEW.post_id
      AND o.content_revision=NEW.content_revision
      AND s.content_revision=NEW.content_revision
      AND NEW.state_revision=s.state_revision
      AND s.state_revision=o.expected_state_revision+1
      AND NEW.reason=o.reason AND NEW.created_at_ms=o.created_at_ms
  )
  OR EXISTS(
    SELECT 1 FROM community_post_edit_moderation_operations o
    JOIN community_post_states s ON s.post_id=o.post_id
    WHERE o.operation_id=NEW.operation_id
      AND o.actor_id=NEW.actor_id AND o.action=NEW.action
      AND o.post_id=NEW.post_id
      AND o.content_revision=NEW.content_revision
      AND s.content_revision=NEW.content_revision
      AND NEW.state_revision=s.state_revision
      AND s.state_revision=o.expected_state_revision+1
      AND NEW.reason=o.reason AND NEW.created_at_ms=o.created_at_ms
  )
)
BEGIN SELECT RAISE(ABORT,'invalid moderation audit'); END;
CREATE TRIGGER community_moderation_audit_no_delete
BEFORE DELETE ON community_moderation_audit
BEGIN SELECT RAISE(ABORT,'immutable moderation audit'); END;
CREATE TRIGGER community_moderation_audit_no_update
BEFORE UPDATE ON community_moderation_audit
BEGIN SELECT RAISE(ABORT,'immutable moderation audit'); END;
CREATE TRIGGER community_moderation_key_guard BEFORE INSERT ON community_moderation_operations
WHEN EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'admin key conflict'); END;
CREATE TRIGGER community_moderation_operation_guard BEFORE INSERT ON community_moderation_operations
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'admin key conflict') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_appeal_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_admin_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'admin key conflict') END;
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'moderation operation must start unapplied') END;
  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT NEW.action
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'post'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.post_id
    OR json_extract(NEW.manifest_json,'$.command.targetContentRevision') IS NOT NEW.content_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedStateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedPolicyRevision') IS NOT NEW.expected_policy_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedGlobalModerationRevision') IS NOT NEW.expected_global_revision
    OR json_extract(NEW.manifest_json,'$.command.reason') IS NOT NEW.reason
    OR json_extract(NEW.manifest_json,'$.command.authorFeedback') IS NOT NEW.author_feedback
    OR json_extract(NEW.manifest_json,'$.command.reasonCode') IS NOT NEW.reason_code
    OR json_extract(NEW.manifest_json,'$.command.dispositionRef') IS NOT NEW.disposition_ref
    THEN RAISE(ABORT,'moderation proof context mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'moderation authorization changed') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_moderation_execution_proofs b
    WHERE b.operation_id=NEW.operation_id AND b.actor_id=NEW.actor_id AND b.actor_role=NEW.actor_role
      AND b.session_public_id=NEW.session_public_id AND b.iam_revision=NEW.iam_revision AND b.authz_revision=NEW.authz_revision
      AND b.idempotency_key=NEW.idempotency_key AND b.command_digest=NEW.command_digest AND b.manifest_json=NEW.manifest_json
      AND b.consumed_at_ms=NEW.created_at_ms AND b.proof_expires_at_ms>NEW.created_at_ms
      AND (NOT EXISTS(SELECT 1 FROM community_batch_child_evidence WHERE operation_id=NEW.operation_id)
        OR (NEW.action IN ('posts:approve','posts:reject','posts:flag')
          AND b.proof_expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
          AND EXISTS(SELECT 1 FROM community_batch_child_evidence x JOIN community_batch_execution e ON e.parent_id=x.parent_id
            WHERE x.operation_id=NEW.operation_id AND x.fence=e.fence AND x.token=e.token
              AND e.updated_at_ms<=NEW.created_at_ms AND e.expires_at_ms>NEW.created_at_ms
              AND e.expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)))))
    THEN RAISE(ABORT,'moderation proof context mismatch') END;
  SELECT CASE WHEN NEW.action IN ('posts:hide','posts:restore') AND NEW.actor_role<>'admin'
    THEN RAISE(ABORT,'moderation forbidden') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM posts p JOIN site_authz_grant_projection g
    ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id
    AND g.capability=CASE NEW.action
      WHEN 'posts:flag' THEN 'content:flag'
      WHEN 'posts:hide' THEN 'content:hide'
      WHEN 'posts:restore' THEN 'content:hide'
      ELSE 'content:review' END
    WHERE p.id=NEW.post_id AND (g.global_scope=1 OR g.resource_id=p.performance_id)
    AND (NEW.action NOT IN ('posts:approve','posts:reject','posts:restore') OR p.author_id<>NEW.actor_id))
    THEN RAISE(ABORT,'moderation forbidden') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_post_states WHERE post_id=NEW.post_id AND legacy_incomplete=1)
    THEN RAISE(ABORT,'historical post metadata incomplete') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_post_states s JOIN posts p ON p.id=s.post_id
    JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision
    JOIN post_revision_reviews rr ON rr.post_id=s.post_id AND rr.revision=s.content_revision
    JOIN post_revisions pr ON pr.post_id=s.post_id AND pr.revision=s.content_revision
    WHERE s.post_id=NEW.post_id AND s.content_revision=NEW.content_revision AND s.state_revision=NEW.expected_state_revision
      AND s.legacy_incomplete=0 AND s.submitted_at_ms=sp.submitted_at_ms AND p.current_revision=s.content_revision
      AND p.deleted_at_ms IS NULL AND p.status<>'deleted' AND s.status<>'deleted'
      AND NOT EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=NEW.post_id AND h.hold_kind='author_delete_hold')
      AND (
        (NEW.action='posts:hide' AND p.status NOT IN ('hidden','deleted') AND s.status='published' AND rr.state=s.review_state)
        OR (NEW.action='posts:restore' AND s.status='hidden' AND s.publication_rule IS NULL
          AND pr.attachments_json='[]'
          AND (rr.state='approved' OR (rr.state='pending_review' AND sp.mode='post_moderation'))
          AND EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=NEW.post_id
            AND h.hold_kind='staff_hide_hold' AND h.held_public_revision=s.content_revision)
          AND EXISTS(SELECT 1 FROM performance_ugc_policies pp WHERE pp.performance_id=p.performance_id
            AND pp.eligibility IN ('held_confirmed','announced_confirmed'))
          AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc
            WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=p.author_id AND (uc.denied=1 OR uc.sync_state<>'completed')))
        OR (NEW.action NOT IN ('posts:hide','posts:restore') AND p.status NOT IN ('hidden','deleted')
          AND s.status IN ('pending_review','published') AND s.review_state='pending_review' AND rr.state='pending_review')
      ))
    THEN RAISE(ABORT,'moderation revision conflict') END;
  SELECT CASE WHEN NEW.action='posts:approve' AND NOT EXISTS(SELECT 1 FROM posts p
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id,community_moderation_policy g
    WHERE p.id=NEW.post_id AND pp.revision=NEW.expected_policy_revision AND g.singleton=1 AND g.revision=NEW.expected_global_revision
      AND pp.eligibility IN ('held_confirmed','announced_confirmed'))
    THEN RAISE(ABORT,'moderation policy conflict') END;
  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r
      WHERE r.report_id=NEW.disposition_ref AND r.target_kind='post' AND r.target_id=NEW.post_id
        AND r.state='triaging' AND r.disposition_ref IS NULL)
    OR EXISTS(SELECT 1 FROM community_appeals a
      WHERE a.appeal_id=NEW.disposition_ref AND a.target_kind='post' AND a.target_id=NEW.post_id
        AND a.decision_kind='hidden' AND a.state IN ('submitted','under_review') AND a.disposition_ref IS NULL)
  ) THEN RAISE(ABORT,'moderation revision conflict') END;
END;
CREATE TRIGGER community_moderation_operation_no_delete BEFORE DELETE ON community_moderation_operations
BEGIN SELECT RAISE(ABORT,'immutable moderation operation'); END;
CREATE TRIGGER community_moderation_operation_no_update BEFORE UPDATE ON community_moderation_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_role IS NOT OLD.actor_role
  OR NEW.session_public_id IS NOT OLD.session_public_id OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.command_digest IS NOT OLD.command_digest OR NEW.manifest_json IS NOT OLD.manifest_json
  OR NEW.action IS NOT OLD.action OR NEW.post_id IS NOT OLD.post_id OR NEW.content_revision IS NOT OLD.content_revision
  OR NEW.expected_state_revision IS NOT OLD.expected_state_revision OR NEW.expected_policy_revision IS NOT OLD.expected_policy_revision
  OR NEW.expected_global_revision IS NOT OLD.expected_global_revision OR NEW.reason IS NOT OLD.reason
  OR NEW.author_feedback IS NOT OLD.author_feedback OR NEW.reason_code IS NOT OLD.reason_code
  OR NEW.created_at_ms IS NOT OLD.created_at_ms OR NEW.disposition_ref IS NOT OLD.disposition_ref
BEGIN SELECT RAISE(ABORT,'immutable moderation operation'); END;
CREATE TRIGGER community_moderation_policy_guard BEFORE UPDATE ON community_moderation_policy
WHEN NEW.singleton IS NOT OLD.singleton OR NEW.revision != OLD.revision + CASE WHEN NEW.mode IS NOT OLD.mode THEN 1 ELSE 0 END
BEGIN SELECT RAISE(ABORT,'global policy revision conflict'); END;
CREATE TRIGGER community_moderation_policy_no_delete BEFORE DELETE ON community_moderation_policy
BEGIN SELECT RAISE(ABORT,'global policy is required'); END;
CREATE TRIGGER community_moderation_register AFTER UPDATE ON community_moderation_operations
WHEN OLD.applied=0 AND NEW.applied=1
BEGIN
  INSERT INTO site_admin_key_projection(
    site_key,actor_id,idempotency_key,operation_id,family,action,target_id,command_digest,manifest_json,accepted_at_ms)
  VALUES('hengshan-park',NEW.actor_id,NEW.idempotency_key,NEW.operation_id,'moderation',NEW.action,NEW.post_id,
    NEW.command_digest,NEW.manifest_json,NEW.created_at_ms);
END;
CREATE TRIGGER community_post_deleted_terminal BEFORE UPDATE ON community_post_states
WHEN (OLD.status='deleted'
    OR EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=OLD.post_id AND h.hold_kind='author_delete_hold'))
  AND NEW.status<>'deleted'
BEGIN SELECT RAISE(ABORT,'deleted post is terminal'); END;
CREATE TRIGGER community_post_edit_admin_key_guard
BEFORE INSERT ON community_post_edit_admin_keys
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM community_post_edit_moderation_operations o
    WHERE o.operation_id=NEW.operation_id AND o.actor_id=NEW.actor_id
      AND o.idempotency_key=NEW.idempotency_key AND o.action=NEW.action
      AND o.post_id=NEW.target_id AND o.command_digest=NEW.command_digest
      AND o.manifest_json=NEW.manifest_json AND o.created_at_ms=NEW.accepted_at_ms
  ) THEN RAISE(ABORT,'post edit registry operation mismatch') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items
      WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_admin_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  THEN RAISE(ABORT,'admin key conflict') END;
END;
CREATE TRIGGER community_post_edit_admin_key_no_delete
BEFORE DELETE ON community_post_edit_admin_keys
BEGIN SELECT RAISE(ABORT,'immutable post edit admin key'); END;
CREATE TRIGGER community_post_edit_admin_key_no_update
BEFORE UPDATE ON community_post_edit_admin_keys
BEGIN SELECT RAISE(ABORT,'immutable post edit admin key'); END;
CREATE TRIGGER community_post_edit_legacy_batch_child_key_guard
BEFORE INSERT ON community_batch_items
WHEN EXISTS(SELECT 1 FROM community_post_edit_operations
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
  OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.child_key)
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_legacy_batch_parent_key_guard
BEFORE INSERT ON community_moderation_batches
WHEN EXISTS(SELECT 1 FROM community_post_edit_operations
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_legacy_moderation_key_guard
BEFORE INSERT ON community_moderation_operations
WHEN EXISTS(SELECT 1 FROM community_post_edit_moderation_operations
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  OR EXISTS(SELECT 1 FROM community_post_edit_operations
    WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_legacy_post_key_guard
BEFORE INSERT ON community_post_operations
WHEN EXISTS(SELECT 1 FROM community_post_edit_operations
  WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_legacy_v2_key_guard
BEFORE INSERT ON community_v2_post_operations
WHEN EXISTS(SELECT 1 FROM community_post_edit_operations
  WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_moderation_apply
AFTER INSERT ON community_post_edit_moderation_operations
BEGIN
  INSERT INTO community_post_holds(post_id,hold_kind,created_at_ms,held_public_revision)
    SELECT NEW.post_id,'staff_hide_hold',NEW.created_at_ms,s.public_revision
    FROM community_post_states s
    WHERE NEW.action='posts:hide' AND s.post_id=NEW.post_id;
  SELECT CASE WHEN NEW.action='posts:hide' AND changes()<>1
    THEN RAISE(ABORT,'post edit moderation hold incomplete') END;
  UPDATE post_revision_reviews
    SET state=CASE NEW.action
      WHEN 'posts:approve' THEN 'approved' ELSE 'rejected' END,
      reviewed_at_ms=NEW.created_at_ms
    WHERE post_id=NEW.post_id AND revision=NEW.content_revision
      AND NEW.action IN ('posts:approve','posts:reject');
  UPDATE posts
    SET approved_revision=CASE NEW.action
        WHEN 'posts:approve' THEN NEW.content_revision
        WHEN 'posts:restore' THEN CASE
          WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='approved'
          THEN (SELECT held_public_revision FROM community_post_holds WHERE post_id=NEW.post_id AND hold_kind='staff_hide_hold')
          ELSE approved_revision END
        ELSE approved_revision END,
      status=CASE NEW.action
        WHEN 'posts:hide' THEN 'hidden'
        WHEN 'posts:restore' THEN CASE
          WHEN (SELECT rr.state FROM community_post_holds h JOIN post_revision_reviews rr ON rr.post_id=h.post_id AND rr.revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='approved'
          THEN 'published' ELSE 'pending_review' END
        ELSE 'published' END,
      published_at_ms=coalesce(published_at_ms,NEW.created_at_ms),
      updated_at_ms=NEW.created_at_ms
    WHERE id=NEW.post_id AND NEW.action IN ('posts:approve','posts:reject','posts:hide','posts:restore');
  INSERT INTO community_post_flags
    SELECT NEW.operation_id,NEW.operation_id,NEW.post_id,NEW.content_revision,
      NEW.actor_id,NEW.reason_code,NEW.reason,NEW.created_at_ms
    WHERE NEW.action='posts:flag';
  UPDATE community_post_states
    SET state_revision=NEW.expected_state_revision+1,
      updated_at_ms=NEW.created_at_ms,
      status=CASE NEW.action
        WHEN 'posts:hide' THEN 'hidden' ELSE 'published' END,
      review_state=CASE NEW.action
        WHEN 'posts:approve' THEN 'approved'
        WHEN 'posts:reject' THEN 'rejected'
        ELSE review_state END,
      public_revision=CASE NEW.action
        WHEN 'posts:approve' THEN content_revision
        WHEN 'posts:hide' THEN NULL
        WHEN 'posts:restore' THEN (SELECT held_public_revision FROM community_post_holds WHERE post_id=NEW.post_id AND hold_kind='staff_hide_hold')
        ELSE public_revision END,
      publication_basis=CASE NEW.action
        WHEN 'posts:approve' THEN 'human_approved'
        WHEN 'posts:hide' THEN NULL
        WHEN 'posts:restore' THEN CASE
          WHEN EXISTS(SELECT 1 FROM community_post_holds h JOIN community_post_revision_rules prr ON prr.post_id=h.post_id AND prr.content_revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')
          THEN 'human_approved'
          WHEN (SELECT sp.mode FROM community_post_holds h JOIN community_submission_policies sp ON sp.post_id=h.post_id AND sp.content_revision=h.held_public_revision WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold')='post_moderation'
          THEN 'post_moderation_policy'
          ELSE 'human_approved' END
        ELSE publication_basis END,
      reviewed_at_ms=CASE NEW.action
        WHEN 'posts:approve' THEN NEW.created_at_ms
        WHEN 'posts:reject' THEN NEW.created_at_ms
        ELSE reviewed_at_ms END,
      author_feedback=CASE NEW.action
        WHEN 'posts:reject' THEN NEW.author_feedback
        ELSE author_feedback END
    WHERE post_id=NEW.post_id
      AND content_revision=NEW.content_revision
      AND state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1
  THEN RAISE(ABORT,'post edit moderation revision conflict') END;
  DELETE FROM community_post_holds
    WHERE NEW.action='posts:restore' AND post_id=NEW.post_id AND hold_kind='staff_hide_hold';
  SELECT CASE WHEN NEW.action='posts:restore' AND changes()<>1
    THEN RAISE(ABORT,'post edit moderation hold lift incomplete') END;
  UPDATE posts SET comment_count=(
    (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      WHERE rc.post_id=posts.id AND rc.thread_root_id IS NULL AND rs.status='published' AND rs.public_revision IS NOT NULL)
    + (SELECT count(*) FROM community_comments rc JOIN community_comment_states rs ON rs.comment_id=rc.id
      JOIN community_comments rroot ON rroot.id=rc.thread_root_id
      JOIN community_comment_states rroots ON rroots.comment_id=rroot.id
      WHERE rroot.post_id=posts.id AND rroot.thread_root_id IS NULL AND rc.post_id=rroot.post_id
        AND rroots.status IN ('published','deleted','hidden')
        AND rs.status='published' AND rs.public_revision IS NOT NULL)
  ) WHERE NEW.action='posts:restore' AND id=NEW.post_id;
  UPDATE community_reports
    SET disposition_ref=NEW.operation_id,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND report_id=NEW.disposition_ref AND target_kind='post' AND target_id=NEW.post_id
      AND state='triaging' AND disposition_ref IS NULL;
  UPDATE community_appeals
    SET state='upheld',decision='uphold',state_revision=state_revision+1,
      resolution_note=NEW.reason,disposition_ref=NEW.operation_id,
      decided_at_ms=NEW.created_at_ms,updated_at_ms=NEW.created_at_ms
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND appeal_id=NEW.disposition_ref AND target_kind='post' AND target_id=NEW.post_id
      AND decision_kind='hidden' AND state IN ('submitted','under_review') AND disposition_ref IS NULL;
  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r WHERE r.report_id=NEW.disposition_ref AND r.disposition_ref=NEW.operation_id)
    OR EXISTS(SELECT 1 FROM community_appeals a WHERE a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id AND a.state='upheld')
  ) THEN RAISE(ABORT,'post edit moderation disposition incomplete') END;
  INSERT INTO community_appeal_audit(operation_id,source_kind,actor_id,action,appeal_id,decision,state,content_revision,state_revision,note,reason,created_at_ms)
    SELECT NEW.operation_id,'post_edit_restore',NEW.actor_id,NEW.action,a.appeal_id,'uphold','upheld',
      a.content_revision,a.state_revision,NULL,NEW.reason,NEW.created_at_ms
    FROM community_appeals a
    WHERE NEW.action='posts:restore' AND NEW.disposition_ref IS NOT NULL
      AND a.appeal_id=NEW.disposition_ref AND a.disposition_ref=NEW.operation_id;
  INSERT INTO community_moderation_audit
    SELECT NEW.operation_id,NEW.actor_id,NEW.action,NEW.post_id,
      NEW.content_revision,state_revision,NEW.reason,NEW.created_at_ms
    FROM community_post_states WHERE post_id=NEW.post_id;
  INSERT INTO community_content_outbox(
    operation_id,event_json,created_at_ms
  ) SELECT NEW.operation_id,
      json_object('operationId',NEW.operation_id,'action',NEW.action,
        'postId',NEW.post_id,'contentRevision',NEW.content_revision,
        'stateRevision',state_revision),
      NEW.created_at_ms
    FROM community_post_states WHERE post_id=NEW.post_id;
  INSERT INTO community_post_edit_admin_keys(
    actor_id,idempotency_key,operation_id,action,target_id,
    command_digest,manifest_json,accepted_at_ms
  ) VALUES(
    NEW.actor_id,NEW.idempotency_key,NEW.operation_id,NEW.action,
    NEW.post_id,NEW.command_digest,NEW.manifest_json,NEW.created_at_ms
  );
END;
CREATE TRIGGER community_post_edit_moderation_guard
BEFORE INSERT ON community_post_edit_moderation_operations
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items
      WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_v2_post_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_appeal_admin_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  THEN RAISE(ABORT,'admin key conflict') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM community_batch_child_evidence
    WHERE operation_id=NEW.operation_id
  ) THEN RAISE(ABORT,'post edit batch mismatch') END;
  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT NEW.action
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'post'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.post_id
    OR json_extract(NEW.manifest_json,'$.command.targetContentRevision') IS NOT NEW.content_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedStateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedPolicyRevision') IS NOT NEW.expected_policy_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedGlobalModerationRevision') IS NOT NEW.expected_global_revision
    OR json_extract(NEW.manifest_json,'$.command.reason') IS NOT NEW.reason
    OR json_extract(NEW.manifest_json,'$.command.authorFeedback') IS NOT NEW.author_feedback
    OR json_extract(NEW.manifest_json,'$.command.reasonCode') IS NOT NEW.reason_code
    OR json_extract(NEW.manifest_json,'$.command.dispositionRef') IS NOT NEW.disposition_ref
  THEN RAISE(ABORT,'post edit moderation proof context mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
  THEN RAISE(ABORT,'post edit moderation authorization changed') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM site_step_up_consumptions c
    WHERE c.site_key='hengshan-park' AND c.operation_id=NEW.operation_id AND c.actor_id=NEW.actor_id
      AND c.actor_role=NEW.actor_role AND c.session_public_id=NEW.session_public_id
      AND c.iam_revision=NEW.iam_revision AND c.authz_revision=NEW.authz_revision
      AND c.idempotency_key=NEW.idempotency_key
      AND c.command_digest=NEW.command_digest
      AND c.manifest_json=NEW.manifest_json
      AND c.consumed_at_ms=NEW.created_at_ms
      AND c.verified_at_ms<=c.consumed_at_ms
      AND c.proof_expires_at_ms>NEW.created_at_ms
  ) THEN RAISE(ABORT,'post edit moderation proof context mismatch') END;
  SELECT CASE WHEN NEW.action IN ('posts:hide','posts:restore') AND NEW.actor_role<>'admin'
  THEN RAISE(ABORT,'post edit moderation forbidden') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN site_authz_grant_projection g ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id
      AND g.capability=CASE NEW.action
        WHEN 'posts:flag' THEN 'content:flag'
        WHEN 'posts:hide' THEN 'content:hide'
        WHEN 'posts:restore' THEN 'content:hide'
        ELSE 'content:review' END
    WHERE p.id=NEW.post_id
      AND (g.global_scope=1 OR g.resource_id=p.performance_id)
      AND (NEW.action NOT IN ('posts:approve','posts:reject','posts:restore')
        OR p.author_id<>NEW.actor_id)
  ) THEN RAISE(ABORT,'post edit moderation forbidden') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1
    FROM posts p
    JOIN community_post_states s ON s.post_id=p.id
    JOIN post_revisions r ON r.post_id=p.id AND r.revision=s.content_revision
    LEFT JOIN post_revision_reviews rr
      ON rr.post_id=p.id AND rr.revision=s.content_revision
    LEFT JOIN community_submission_policies sp
      ON sp.post_id=p.id AND sp.content_revision=s.content_revision
    WHERE p.id=NEW.post_id AND s.publication_rule='reviewed_replacement'
      AND s.legacy_incomplete=0 AND p.deleted_at_ms IS NULL
      AND p.status<>'deleted' AND s.status<>'deleted'
      AND NOT EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=NEW.post_id AND h.hold_kind='author_delete_hold')
      AND p.current_revision=s.content_revision
      AND s.content_revision=NEW.content_revision
      AND s.state_revision=NEW.expected_state_revision
      AND (
        (NEW.action='posts:hide' AND s.status='published')
        OR (NEW.action='posts:restore' AND s.status='hidden'
          AND EXISTS(SELECT 1 FROM community_post_holds h
            JOIN post_revisions hr ON hr.post_id=h.post_id AND hr.revision=h.held_public_revision
            JOIN post_revision_reviews hrr ON hrr.post_id=h.post_id AND hrr.revision=h.held_public_revision
            JOIN community_submission_policies hsp ON hsp.post_id=h.post_id AND hsp.content_revision=h.held_public_revision
            WHERE h.post_id=NEW.post_id AND h.hold_kind='staff_hide_hold'
              AND h.held_public_revision IS NOT NULL
              AND h.held_public_revision<=s.content_revision
              AND hr.attachments_json='[]'
              AND (hrr.state='approved' OR (hrr.state='pending_review' AND hsp.mode='post_moderation')))
          AND EXISTS(SELECT 1 FROM performance_ugc_policies pp
            WHERE pp.performance_id=p.performance_id
              AND pp.eligibility IN ('held_confirmed','announced_confirmed'))
          AND NOT EXISTS(SELECT 1 FROM site_authz_projection uc
            WHERE uc.site_key='hengshan-park' AND uc.subject_kind='user' AND uc.user_id=p.author_id AND (uc.denied=1 OR uc.sync_state<>'completed')))
        OR (NEW.action NOT IN ('posts:hide','posts:restore') AND s.status='published'
          AND s.review_state='pending_review' AND rr.state='pending_review'
          AND s.submitted_at_ms=sp.submitted_at_ms)
      )
  ) THEN RAISE(ABORT,'post edit moderation revision conflict') END;
  SELECT CASE WHEN NEW.action='posts:approve' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE p.id=NEW.post_id
      AND pp.revision=NEW.expected_policy_revision
      AND g.singleton=1 AND g.revision=NEW.expected_global_revision
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
  ) THEN RAISE(ABORT,'post edit moderation policy conflict') END;
  SELECT CASE WHEN NEW.disposition_ref IS NOT NULL AND NOT (
    EXISTS(SELECT 1 FROM community_reports r
      WHERE r.report_id=NEW.disposition_ref AND r.target_kind='post' AND r.target_id=NEW.post_id
        AND r.state='triaging' AND r.disposition_ref IS NULL)
    OR EXISTS(SELECT 1 FROM community_appeals a
      WHERE a.appeal_id=NEW.disposition_ref AND a.target_kind='post' AND a.target_id=NEW.post_id
        AND a.decision_kind='hidden' AND a.state IN ('submitted','under_review') AND a.disposition_ref IS NULL)
  ) THEN RAISE(ABORT,'post edit moderation revision conflict') END;
  SELECT CASE WHEN
    json_extract(NEW.previous_json,'$.schemaVersion') IS NOT 'lwcc.posts.edit.v1'
    OR json_extract(NEW.previous_json,'$.postId') IS NOT NEW.post_id
    OR json_extract(NEW.previous_json,'$.stateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.previous_json,'$.current.revision') IS NOT NEW.content_revision
    OR json_extract(NEW.receipt_json,'$.schemaVersion') IS NOT 'lwcc.posts.edit.v1'
    OR json_extract(NEW.receipt_json,'$.operationId') IS NOT NEW.operation_id
    OR json_extract(NEW.receipt_json,'$.action') IS NOT NEW.action
    OR json_extract(NEW.receipt_json,'$.replayed') IS NOT 0
    OR json_extract(NEW.receipt_json,'$.post.postId') IS NOT NEW.post_id
    OR json_extract(NEW.receipt_json,'$.post.stateRevision') IS NOT NEW.expected_state_revision+1
  THEN RAISE(ABORT,'post edit moderation receipt mismatch') END;
END;
CREATE TRIGGER community_post_edit_moderation_no_delete
BEFORE DELETE ON community_post_edit_moderation_operations
BEGIN SELECT RAISE(ABORT,'immutable post edit moderation operation'); END;
CREATE TRIGGER community_post_edit_moderation_no_update
BEFORE UPDATE ON community_post_edit_moderation_operations
BEGIN SELECT RAISE(ABORT,'immutable post edit moderation operation'); END;
CREATE TRIGGER community_post_edit_old_moderation_guard
BEFORE INSERT ON community_moderation_operations
WHEN EXISTS(SELECT 1 FROM community_post_states
  WHERE post_id=NEW.post_id AND publication_rule='reviewed_replacement')
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_edit_operation_apply
AFTER INSERT ON community_post_edit_operations
BEGIN
  INSERT INTO post_revisions(
    post_id,revision,body,cover_spec_json,attachments_json,created_at_ms
  ) VALUES(
    NEW.post_id,NEW.expected_revision+1,NEW.body,NEW.cover_spec_json,'[]',NEW.created_at_ms
  );
  INSERT INTO community_post_revision_rules(
    post_id,content_revision,publication_rule,operation_id,created_at_ms
  ) VALUES(
    NEW.post_id,NEW.expected_revision+1,'reviewed_replacement',
    NEW.operation_id,NEW.created_at_ms
  );
  INSERT INTO post_revision_reviews(post_id,revision,state,reviewed_at_ms)
    SELECT NEW.post_id,NEW.expected_revision+1,'pending_review',NULL
    WHERE NEW.intent='submit_for_review';
  INSERT INTO community_submission_policies(
    post_id,content_revision,mode,source,performance_policy_revision,
    global_moderation_revision,submitted_at_ms
  )
    SELECT NEW.post_id,NEW.expected_revision+1,
      CASE WHEN EXISTS(SELECT 1 FROM content_safety_review_holds
        WHERE target_kind='post_edit_operation' AND target_id=NEW.operation_id) THEN 'pre_moderation' ELSE coalesce(pp.moderation_mode_override,g.mode) END,
      CASE WHEN pp.moderation_mode_override IS NULL THEN 'global' ELSE 'performance' END,
      pp.revision,g.revision,NEW.created_at_ms
    FROM performance_ugc_policies pp,community_moderation_policy g
    WHERE pp.performance_id=NEW.performance_id AND g.singleton=1
      AND NEW.intent='submit_for_review';
  UPDATE posts
    SET current_revision=NEW.expected_revision+1,status='published',
      updated_at_ms=NEW.created_at_ms
    WHERE id=NEW.post_id AND current_revision=NEW.expected_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'post edit revision conflict') END;
  UPDATE community_post_states
    SET content_revision=NEW.expected_revision+1,
      state_revision=NEW.expected_state_revision+1,
      status='published',
      review_state=CASE NEW.intent
        WHEN 'save_draft' THEN 'not_submitted' ELSE 'pending_review' END,
      publication_rule='reviewed_replacement',
      submitted_at_ms=CASE NEW.intent
        WHEN 'save_draft' THEN NULL ELSE NEW.created_at_ms END,
      reviewed_at_ms=NULL,author_feedback=NULL,updated_at_ms=NEW.created_at_ms
    WHERE post_id=NEW.post_id
      AND content_revision=NEW.expected_revision
      AND state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'post edit state conflict') END;
END;
CREATE TRIGGER community_post_edit_operation_guard
BEFORE INSERT ON community_post_edit_operations
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_post_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_v2_post_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_post_edit_admin_keys
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_moderation_batches
      WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM community_batch_items
      WHERE actor_id=NEW.actor_id AND child_key=NEW.idempotency_key)
    OR EXISTS(SELECT 1 FROM site_step_up_consumptions
      WHERE site_key='hengshan-park' AND actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
  THEN RAISE(ABORT,'post edit key conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
  THEN RAISE(ABORT,'post edit authorization changed') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1
    FROM posts p
    JOIN community_post_states s ON s.post_id=p.id
    JOIN post_revisions r ON r.post_id=p.id AND r.revision=s.content_revision
    JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
    CROSS JOIN community_moderation_policy g
    WHERE p.id=NEW.post_id AND p.author_id=NEW.actor_id
      AND p.performance_id=NEW.performance_id
      AND p.deleted_at_ms IS NULL AND p.status='published'
      AND p.current_revision=s.content_revision
      AND s.author_id=NEW.actor_id AND s.legacy_incomplete=0
      AND s.status='published' AND s.review_state<>'pending_review'
      AND s.content_revision=NEW.expected_revision
      AND s.state_revision=NEW.expected_state_revision
      AND s.public_revision IS NOT NULL
      AND (s.publication_rule IS NULL
        OR s.publication_rule='reviewed_replacement')
      AND (s.publication_rule IS NOT NULL OR s.review_state='approved')
      AND pp.revision=NEW.expected_policy_revision
      AND pp.eligibility IN ('held_confirmed','announced_confirmed')
      AND pp.new_posts_mode='open' AND pp.text_posts_enabled=1
      AND g.singleton=1
      AND g.revision=NEW.expected_global_moderation_revision
      AND length(trim(r.body))>0
  )
  THEN RAISE(ABORT,'post edit revision conflict') END;
  SELECT CASE WHEN
    json_extract(NEW.previous_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.previous_json,'$.schemaVersion') IS NOT 'lwcc.posts.edit.v1'
    OR json_extract(NEW.previous_json,'$.postId') IS NOT NEW.post_id
    OR json_extract(NEW.previous_json,'$.authorId') IS NOT NEW.actor_id
    OR json_extract(NEW.previous_json,'$.performanceId') IS NOT NEW.performance_id
    OR json_extract(NEW.previous_json,'$.current.revision') IS NOT NEW.expected_revision
    OR json_extract(NEW.previous_json,'$.stateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.receipt_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.receipt_json,'$.schemaVersion') IS NOT 'lwcc.posts.edit.v1'
    OR json_extract(NEW.receipt_json,'$.operationId') IS NOT NEW.operation_id
    OR json_extract(NEW.receipt_json,'$.action') IS NOT 'posts:revise'
    OR json_extract(NEW.receipt_json,'$.replayed') IS NOT 0
    OR json_extract(NEW.receipt_json,'$.post.postId') IS NOT NEW.post_id
    OR json_extract(NEW.receipt_json,'$.post.current.revision') IS NOT NEW.expected_revision+1
    OR json_extract(NEW.receipt_json,'$.post.stateRevision') IS NOT NEW.expected_state_revision+1
  THEN RAISE(ABORT,'post edit receipt mismatch') END;
END;
CREATE TRIGGER community_post_edit_operation_no_delete
BEFORE DELETE ON community_post_edit_operations
BEGIN SELECT RAISE(ABORT,'immutable post edit operation'); END;
CREATE TRIGGER community_post_edit_operation_no_update
BEFORE UPDATE ON community_post_edit_operations
BEGIN SELECT RAISE(ABORT,'immutable post edit operation'); END;
CREATE TRIGGER community_post_history_insert
AFTER INSERT ON community_post_states
BEGIN
  INSERT INTO community_post_state_history
  VALUES(
    NEW.post_id,NEW.state_revision,
    json_object(
      'contentRevision',NEW.content_revision,
      'status',NEW.status,
      'reviewState',NEW.review_state,
      'publicationRule',NEW.publication_rule,
      'publicRevision',NEW.public_revision,
      'publicationBasis',NEW.publication_basis,
      'publishedAtMs',NEW.published_at_ms,
      'submittedAtMs',NEW.submitted_at_ms,
      'reviewedAtMs',NEW.reviewed_at_ms,
      'authorFeedback',NEW.author_feedback,
      'origin',NEW.origin,
      'legacyIncomplete',NEW.legacy_incomplete,
      'legacySource',NEW.legacy_source
    )
  );
END;
CREATE TRIGGER community_post_history_no_delete BEFORE DELETE ON community_post_state_history
BEGIN SELECT RAISE(ABORT,'post state history is immutable'); END;
CREATE TRIGGER community_post_history_no_update BEFORE UPDATE ON community_post_state_history
BEGIN SELECT RAISE(ABORT,'post state history is immutable'); END;
CREATE TRIGGER community_post_history_update
AFTER UPDATE ON community_post_states
BEGIN
  INSERT INTO community_post_state_history
  VALUES(
    NEW.post_id,NEW.state_revision,
    json_object(
      'contentRevision',NEW.content_revision,
      'status',NEW.status,
      'reviewState',NEW.review_state,
      'publicationRule',NEW.publication_rule,
      'publicRevision',NEW.public_revision,
      'publicationBasis',NEW.publication_basis,
      'publishedAtMs',NEW.published_at_ms,
      'submittedAtMs',NEW.submitted_at_ms,
      'reviewedAtMs',NEW.reviewed_at_ms,
      'authorFeedback',NEW.author_feedback,
      'origin',NEW.origin,
      'legacyIncomplete',NEW.legacy_incomplete,
      'legacySource',NEW.legacy_source
    )
  );
END;
CREATE TRIGGER community_post_hold_insert_guard BEFORE INSERT ON community_post_holds
WHEN NOT (
  (NEW.hold_kind='staff_hide_hold' AND NEW.held_public_revision IS NOT NULL AND (
    EXISTS(SELECT 1 FROM community_moderation_operations o
      JOIN community_post_states s ON s.post_id=o.post_id
      WHERE o.post_id=NEW.post_id AND o.action='posts:hide' AND o.applied=0
        AND s.content_revision=o.content_revision AND s.state_revision=o.expected_state_revision
        AND s.status='published' AND NEW.held_public_revision=s.public_revision
        AND NEW.created_at_ms=o.created_at_ms)
    OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o
      JOIN community_post_states s ON s.post_id=o.post_id
      WHERE o.post_id=NEW.post_id AND o.action='posts:hide'
        AND s.content_revision=o.content_revision AND s.state_revision=o.expected_state_revision
        AND s.status='published' AND NEW.held_public_revision=s.public_revision
        AND NEW.created_at_ms=o.created_at_ms)
  ))
)
BEGIN SELECT RAISE(ABORT,'post hold insert requires bound operation'); END;
CREATE TRIGGER community_post_hold_no_delete BEFORE DELETE ON community_post_holds
WHEN OLD.hold_kind='author_delete_hold'
  OR NOT (
    OLD.hold_kind='staff_hide_hold' AND (
      EXISTS(SELECT 1 FROM community_moderation_operations o
        JOIN community_post_states s ON s.post_id=o.post_id
        WHERE o.post_id=OLD.post_id AND o.action='posts:restore' AND o.applied=0
          AND o.content_revision=s.content_revision AND o.expected_state_revision+1=s.state_revision
          AND s.status='published')
      OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o
        JOIN community_post_states s ON s.post_id=o.post_id
        WHERE o.post_id=OLD.post_id AND o.action='posts:restore'
          AND o.content_revision=s.content_revision AND o.expected_state_revision+1=s.state_revision
          AND s.status='published')
      OR EXISTS(SELECT 1 FROM community_appeal_admin_operations o
        JOIN community_appeals a ON a.appeal_id=o.appeal_id
        JOIN community_post_states s ON s.post_id=a.target_id
        WHERE a.target_kind='post' AND a.target_id=OLD.post_id
          AND o.action='appeals:resolve' AND o.decision='uphold' AND o.applied=0
          AND o.target_expected_state_revision+1=s.state_revision AND s.status='published')
    )
  )
BEGIN SELECT RAISE(ABORT,'post hold is required'); END;
CREATE TRIGGER community_post_hold_no_update BEFORE UPDATE ON community_post_holds
BEGIN SELECT RAISE(ABORT,'post hold is immutable'); END;
CREATE TRIGGER community_post_operation_apply AFTER INSERT ON community_post_operations
BEGIN
  INSERT INTO public_authors(id, display_name, profile_revision, updated_at_ms)
    VALUES(NEW.actor_id, NEW.actor_display_name, 1, NEW.created_at_ms)
    ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, updated_at_ms = excluded.updated_at_ms,
      profile_revision = public_authors.profile_revision + CASE WHEN public_authors.display_name IS excluded.display_name THEN 0 ELSE 1 END;

  INSERT INTO posts(id, author_id, performance_id, status, current_revision, approved_revision, published_at_ms,
    created_at_ms, updated_at_ms, deleted_at_ms, comment_count)
    SELECT NEW.post_id, NEW.actor_id, NEW.performance_id,
      CASE WHEN NEW.intent = 'submit_for_review' THEN 'pending_review' ELSE 'draft' END,
      1, NULL, NULL, NEW.created_at_ms, NEW.created_at_ms, NULL, 0
    WHERE NEW.kind = 'create';

  INSERT INTO post_revisions(post_id, revision, body, cover_spec_json, attachments_json, created_at_ms)
    VALUES(NEW.post_id, CASE WHEN NEW.kind = 'create' THEN 1 ELSE NEW.expected_revision + 1 END,
      NEW.body, NEW.cover_spec_json, NEW.attachments_json, NEW.created_at_ms);
  INSERT INTO post_revision_reviews(post_id, revision, state, reviewed_at_ms)
    VALUES(NEW.post_id, CASE WHEN NEW.kind = 'create' THEN 1 ELSE NEW.expected_revision + 1 END, 'pending_review', NULL);

  UPDATE posts SET current_revision = NEW.expected_revision + 1,
      status = CASE WHEN NEW.intent = 'submit_for_review' THEN 'pending_review' ELSE 'draft' END,
      updated_at_ms = NEW.created_at_ms
    WHERE NEW.kind = 'update' AND id = NEW.post_id;

  UPDATE community_post_operations SET applied = 1,
      response_status = CASE WHEN NEW.intent = 'submit_for_review' THEN 'pending_review' ELSE 'draft' END,
      response_revision = CASE WHEN NEW.kind = 'create' THEN 1 ELSE NEW.expected_revision + 1 END,
      response_updated_at_ms = NEW.created_at_ms
    WHERE operation_id = NEW.operation_id;
END;
CREATE TRIGGER community_post_operation_deny_guard BEFORE INSERT ON community_post_operations
WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch')
  OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
BEGIN SELECT RAISE(ABORT,'private actor denied'); END;
CREATE TRIGGER community_post_operation_identity_guard BEFORE INSERT ON community_post_operations
WHEN NEW.kind = 'create' AND NEW.expected_revision IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'create revision must be null'); END;
CREATE TRIGGER community_post_operation_immutable_delete BEFORE DELETE ON community_post_operations
BEGIN SELECT RAISE(ABORT, 'post operation is immutable'); END;
CREATE TRIGGER community_post_operation_immutable_update BEFORE UPDATE ON community_post_operations
WHEN NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.actor_display_name IS NOT OLD.actor_display_name OR NEW.attachments_json IS NOT OLD.attachments_json
  OR NEW.request_hash IS NOT OLD.request_hash OR NEW.post_id IS NOT OLD.post_id OR NEW.kind IS NOT OLD.kind
  OR NEW.performance_id IS NOT OLD.performance_id OR NEW.body IS NOT OLD.body OR NEW.cover_spec_json IS NOT OLD.cover_spec_json
  OR NEW.expected_policy_revision IS NOT OLD.expected_policy_revision OR NEW.expected_revision IS NOT OLD.expected_revision
  OR NEW.intent IS NOT OLD.intent OR NEW.created_at_ms IS NOT OLD.created_at_ms OR OLD.applied = 1
  OR NEW.applied != 1 OR NEW.response_status IS NOT CASE WHEN OLD.intent = 'submit_for_review' THEN 'pending_review' ELSE 'draft' END
  OR NEW.response_revision IS NOT CASE WHEN OLD.kind = 'create' THEN 1 ELSE OLD.expected_revision + 1 END
  OR NEW.response_updated_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT, 'post operation is immutable'); END;
CREATE TRIGGER community_post_operation_policy_guard BEFORE INSERT ON community_post_operations
WHEN NOT EXISTS (
  SELECT 1 FROM performance_ugc_policies p
  WHERE p.performance_id = NEW.performance_id AND p.revision = NEW.expected_policy_revision
    AND p.eligibility IN ('held_confirmed', 'announced_confirmed') AND p.new_posts_mode = 'open'
)
BEGIN SELECT RAISE(ABORT, 'post policy conflict'); END;
CREATE TRIGGER community_post_operation_text_policy_guard_v2 BEFORE INSERT ON community_post_operations
WHEN EXISTS (
  SELECT 1 FROM performance_ugc_policies p
  WHERE p.performance_id = NEW.performance_id AND p.revision = NEW.expected_policy_revision AND p.text_posts_enabled = 0
)
BEGIN SELECT RAISE(ABORT, 'text posts are disabled'); END;
CREATE TRIGGER community_post_operation_update_owner_guard BEFORE INSERT ON community_post_operations
WHEN NEW.kind = 'update' AND NOT EXISTS (
  SELECT 1 FROM posts p
  WHERE p.id = NEW.post_id AND p.author_id = NEW.actor_id AND p.performance_id = NEW.performance_id
    AND p.status = 'draft' AND p.current_revision = NEW.expected_revision
)
BEGIN SELECT RAISE(ABORT, 'draft revision conflict'); END;
CREATE TRIGGER community_post_operation_update_revision_guard BEFORE INSERT ON community_post_operations
WHEN NEW.kind = 'update' AND NEW.expected_revision IS NULL
BEGIN SELECT RAISE(ABORT, 'update revision is required'); END;
CREATE TRIGGER community_post_operation_v2_freeze BEFORE INSERT ON community_post_operations
BEGIN SELECT RAISE(ABORT,'contract upgrade required'); END;
CREATE TRIGGER community_post_revision_review_appeal_guard
BEFORE UPDATE ON post_revision_reviews
WHEN OLD.state='rejected' AND NEW.state='approved'
  AND NOT EXISTS(SELECT 1 FROM community_appeal_admin_operations o
    JOIN community_appeals a ON a.appeal_id=o.appeal_id
    WHERE o.applied=0 AND o.action='appeals:review' AND o.decision='uphold'
      AND a.target_kind='post' AND a.target_id=NEW.post_id
      AND a.decision_content_revision=NEW.revision
      AND o.created_at_ms=NEW.reviewed_at_ms)
BEGIN SELECT RAISE(ABORT,'post review recovery requires uphold appeal operation'); END;
CREATE TRIGGER community_post_revision_rule_insert_guard
BEFORE INSERT ON community_post_revision_rules
WHEN EXISTS(SELECT 1 FROM community_post_revision_rules
  WHERE (post_id=NEW.post_id AND content_revision=NEW.content_revision)
    OR operation_id=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'post revision rule is immutable'); END;
CREATE TRIGGER community_post_revision_rule_no_delete
BEFORE DELETE ON community_post_revision_rules
BEGIN SELECT RAISE(ABORT,'post revision rule is immutable'); END;
CREATE TRIGGER community_post_revision_rule_no_update
BEFORE UPDATE ON community_post_revision_rules
BEGIN SELECT RAISE(ABORT,'post revision rule is immutable'); END;
CREATE TRIGGER community_post_shape_insert
AFTER INSERT ON community_post_states
WHEN EXISTS(SELECT 1 FROM community_post_invalid_state
  WHERE post_id=NEW.post_id)
BEGIN SELECT RAISE(ABORT,'invalid complete post state'); END;
CREATE TRIGGER community_post_shape_update
AFTER UPDATE ON community_post_states
WHEN EXISTS(SELECT 1 FROM community_post_invalid_state
  WHERE post_id=NEW.post_id)
BEGIN SELECT RAISE(ABORT,'invalid complete post state'); END;
CREATE TRIGGER community_post_state_history_insert_guard
BEFORE INSERT ON community_post_state_history
WHEN EXISTS(SELECT 1 FROM community_post_state_history
  WHERE post_id=NEW.post_id AND state_revision=NEW.state_revision)
BEGIN SELECT RAISE(ABORT,'post state history is immutable'); END;
CREATE TRIGGER community_post_state_insert_guard
BEFORE INSERT ON community_post_states
WHEN NEW.origin='v2' AND (
  (NEW.state_revision<>1 AND NOT EXISTS(
    SELECT 1 FROM community_post_states WHERE post_id=NEW.post_id))
  OR NEW.legacy_incomplete<>0
)
BEGIN SELECT RAISE(ABORT,'invalid initial post state'); END;
CREATE TRIGGER community_post_state_no_delete
BEFORE DELETE ON community_post_states
BEGIN SELECT RAISE(ABORT,'post state must be retained'); END;
CREATE TRIGGER community_post_state_update_guard
BEFORE UPDATE ON community_post_states
WHEN NEW.post_id IS NOT OLD.post_id
  OR NEW.author_id IS NOT OLD.author_id
  OR NEW.state_revision<>OLD.state_revision+1
  OR NEW.content_revision NOT IN (OLD.content_revision,OLD.content_revision+1)
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR (OLD.origin='v2' AND NEW.content_revision<>OLD.content_revision
    AND NOT (OLD.publication_rule IS NULL
      AND OLD.status IN ('draft','rejected'))
    AND NOT (NEW.publication_rule='reviewed_replacement'
      AND OLD.status='published' AND OLD.review_state<>'pending_review'
      AND NEW.content_revision=OLD.content_revision+1
      AND EXISTS(SELECT 1 FROM community_post_revision_rules r
        WHERE r.post_id=NEW.post_id
          AND r.content_revision=NEW.content_revision)))
  OR (OLD.origin='v2' AND (
    NEW.origin<>'v2' OR NEW.legacy_incomplete<>0
    OR NEW.legacy_source IS NOT NULL))
  OR (OLD.publication_rule IS NULL
    AND NEW.publication_rule='reviewed_replacement'
    AND (NEW.content_revision<>OLD.content_revision+1
      OR NOT EXISTS(SELECT 1 FROM community_post_revision_rules r
        WHERE r.post_id=NEW.post_id
          AND r.content_revision=NEW.content_revision)))
  OR (OLD.publication_rule='reviewed_replacement'
    AND NEW.publication_rule IS NOT OLD.publication_rule)
  OR (OLD.published_at_ms IS NOT NULL
    AND NEW.published_at_ms IS NOT OLD.published_at_ms)
  OR (OLD.legacy_incomplete=1 AND (
    NEW.legacy_incomplete<>1 OR NEW.origin IS NOT OLD.origin
    OR NEW.legacy_source IS NOT OLD.legacy_source))
BEGIN SELECT RAISE(ABORT,'post state revision or legacy evidence conflict'); END;
CREATE TRIGGER community_post_state_valid_insert
AFTER INSERT ON community_post_states
BEGIN
  SELECT CASE WHEN NEW.author_id IS NOT (
      SELECT author_id FROM posts WHERE id=NEW.post_id)
    OR (NEW.legacy_incomplete=0 AND NEW.review_state<>'not_submitted'
      AND NOT EXISTS(SELECT 1 FROM community_submission_policies
        WHERE post_id=NEW.post_id AND content_revision=NEW.content_revision
          AND submitted_at_ms=NEW.submitted_at_ms))
    OR (NEW.status='published' AND NOT EXISTS(
      SELECT 1 FROM post_revision_reviews rr
      WHERE rr.post_id=NEW.post_id AND rr.revision=NEW.public_revision
        AND ((NEW.publication_basis='human_approved'
            AND rr.state='approved')
          OR (NEW.publication_basis='post_moderation_policy'
            AND rr.state IN ('pending_review','approved')
            AND EXISTS(SELECT 1 FROM community_submission_policies sp
              WHERE sp.post_id=NEW.post_id
                AND sp.content_revision=NEW.public_revision
                AND sp.mode='post_moderation')))))
  THEN RAISE(ABORT,'invalid post publication evidence') END;
END;
CREATE TRIGGER community_post_state_valid_update
AFTER UPDATE ON community_post_states
BEGIN
  SELECT CASE WHEN
    (NEW.legacy_incomplete=0 AND NEW.review_state<>'not_submitted'
      AND NOT EXISTS(SELECT 1 FROM community_submission_policies
        WHERE post_id=NEW.post_id AND content_revision=NEW.content_revision
          AND submitted_at_ms=NEW.submitted_at_ms))
    OR (NEW.status='published' AND NOT EXISTS(
      SELECT 1 FROM post_revision_reviews rr
      WHERE rr.post_id=NEW.post_id AND rr.revision=NEW.public_revision
        AND ((NEW.publication_basis='human_approved'
            AND rr.state='approved')
          OR (NEW.publication_basis='post_moderation_policy'
            AND rr.state IN ('pending_review','approved')
            AND EXISTS(SELECT 1 FROM community_submission_policies sp
              WHERE sp.post_id=NEW.post_id
                AND sp.content_revision=NEW.public_revision
                AND sp.mode='post_moderation')))))
  THEN RAISE(ABORT,'invalid post publication evidence') END;
END;
CREATE TRIGGER community_public_search_insert
AFTER INSERT ON community_post_states
BEGIN
  INSERT INTO post_revision_search(rowid,body,cover_text)
    SELECT r.search_id,r.body,r.cover_search_text
    FROM post_revisions r
    WHERE r.post_id=NEW.post_id
      AND r.revision=NEW.public_revision
      AND NEW.status='published';
END;
CREATE TRIGGER community_report_audit_insert_guard BEFORE INSERT ON community_report_audit
WHEN NOT EXISTS(SELECT 1 FROM community_report_triage_operations o
  JOIN community_reports r ON r.report_id=o.report_id
  WHERE o.operation_id=NEW.operation_id AND o.applied=0 AND o.actor_id=NEW.actor_id AND o.action=NEW.action
    AND o.triage_action=NEW.triage_action AND o.report_id=NEW.report_id
    AND o.expected_content_revision=NEW.content_revision AND r.content_revision=NEW.content_revision
    AND r.state_revision=NEW.state_revision AND NEW.state_revision=o.expected_state_revision+1
    AND NEW.note IS o.note AND NEW.created_at_ms=o.created_at_ms)
BEGIN SELECT RAISE(ABORT,'invalid report triage audit'); END;
CREATE TRIGGER community_report_audit_no_delete BEFORE DELETE ON community_report_audit
BEGIN SELECT RAISE(ABORT,'immutable report triage audit'); END;
CREATE TRIGGER community_report_audit_no_update BEFORE UPDATE ON community_report_audit
BEGIN SELECT RAISE(ABORT,'immutable report triage audit'); END;
CREATE TRIGGER community_report_insert_guard BEFORE INSERT ON community_reports
WHEN NEW.state<>'received' OR NEW.content_revision<>1 OR NEW.state_revision<>1
  OR NEW.disposition_ref IS NOT NULL
  OR NOT EXISTS(SELECT 1 FROM community_report_operations o
    WHERE o.report_id=NEW.report_id AND o.applied=0
      AND o.actor_id=NEW.reporter_id AND o.target_kind=NEW.target_kind AND o.target_id=NEW.target_id
      AND o.reason=NEW.reason AND o.evidence_note IS NEW.evidence_note
      AND NEW.created_at_ms=o.created_at_ms AND NEW.updated_at_ms=o.created_at_ms)
BEGIN SELECT RAISE(ABORT,'report case requires original reception operation'); END;
CREATE TRIGGER community_report_no_delete BEFORE DELETE ON community_reports
BEGIN SELECT RAISE(ABORT,'report case must be retained'); END;
CREATE TRIGGER community_report_operation_apply AFTER INSERT ON community_report_operations
BEGIN
  INSERT INTO community_reports(report_id,target_kind,target_id,reporter_id,reason,evidence_note,
    state,content_revision,state_revision,created_at_ms,updated_at_ms,disposition_ref)
    VALUES(NEW.report_id,NEW.target_kind,NEW.target_id,NEW.actor_id,NEW.reason,NEW.evidence_note,
      'received',1,1,NEW.created_at_ms,NEW.created_at_ms,NULL);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'report case write incomplete') END;

  INSERT INTO community_report_rate_windows(actor_id,window_start_ms,used_count,updated_at_ms)
    VALUES(NEW.actor_id,(NEW.created_at_ms/60000)*60000,1,NEW.created_at_ms)
    ON CONFLICT(actor_id,window_start_ms) DO UPDATE SET
      used_count=community_report_rate_windows.used_count+1,
      updated_at_ms=excluded.updated_at_ms;

  -- Minimal reception receipt: intake only, never target body/author/evidence/disposition.
  UPDATE community_report_operations
    SET applied=1,receipt_json=json_object(
      'contractVersion','lwcc.community.v2',
      'schemaVersion','lwcc.reports.v1',
      'operationId',NEW.operation_id,
      'reporterId',NEW.actor_id,
      'target',json_object('kind',NEW.target_kind,
        CASE NEW.target_kind WHEN 'post' THEN 'postId' ELSE 'commentId' END,NEW.target_id),
      'reason',NEW.reason,
      'state','received',
      'createdAt',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at_ms/1000.0,'unixepoch'),
      'ratePolicyRevision',NEW.rate_policy_revision,
      'replayed',json('false'))
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'report operation receipt incomplete') END;
END;
CREATE TRIGGER community_report_operation_guard BEFORE INSERT ON community_report_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'report operation must start unapplied') END;

  -- Current deny state and the D1 authz epoch are checked before resource facts.
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
      OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'report write authorization changed') END;

  -- D1: only currently legal public-visible targets are reportable. Hidden/deleted
  -- targets are indistinguishable from missing ones (unified not_found).
  SELECT CASE WHEN NEW.target_kind='post' AND NOT EXISTS(
    SELECT 1 FROM posts p
    JOIN community_post_states ps ON ps.post_id=p.id
    JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
    JOIN post_revision_reviews prr ON prr.post_id=p.id AND prr.revision=pr.revision
    LEFT JOIN community_submission_policies sp
      ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
    WHERE p.id=NEW.target_id AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
      AND ps.status='published' AND ps.public_revision IS NOT NULL
      AND ps.published_at_ms<=NEW.created_at_ms AND length(trim(pr.body))>0
      AND ((ps.publication_basis='human_approved' AND prr.state='approved'
          AND prr.reviewed_at_ms IS NOT NULL AND prr.reviewed_at_ms<=NEW.created_at_ms)
        OR (ps.publication_basis='post_moderation_policy' AND prr.state IN ('pending_review','approved')
          AND sp.mode='post_moderation')))
    THEN RAISE(ABORT,'report target unavailable') END;

  SELECT CASE WHEN NEW.target_kind='comment' AND NOT EXISTS(
    SELECT 1 FROM community_comments c
    JOIN community_comment_write_states s ON s.comment_id=c.id
    JOIN community_comment_states pub ON pub.comment_id=c.id
    JOIN community_comment_revisions cr ON cr.comment_id=c.id AND cr.revision=pub.public_revision
    WHERE c.id=NEW.target_id AND s.status='published' AND s.public_revision IS NOT NULL
      AND pub.status='published' AND pub.public_revision IS NOT NULL
      AND pub.content_revision=s.content_revision AND length(trim(cr.body))>0
      AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id)
      AND EXISTS(
        SELECT 1 FROM posts p
        JOIN community_post_states ps ON ps.post_id=p.id
        JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
        JOIN post_revision_reviews prr ON prr.post_id=p.id AND prr.revision=pr.revision
        LEFT JOIN community_submission_policies sp
          ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
        WHERE p.id=c.post_id AND p.status NOT IN ('hidden','deleted') AND p.deleted_at_ms IS NULL
          AND ps.status='published' AND ps.public_revision IS NOT NULL
          AND ps.published_at_ms<=NEW.created_at_ms AND length(trim(pr.body))>0
          AND ((ps.publication_basis='human_approved' AND prr.state='approved'
              AND prr.reviewed_at_ms IS NOT NULL AND prr.reviewed_at_ms<=NEW.created_at_ms)
            OR (ps.publication_basis='post_moderation_policy' AND prr.state IN ('pending_review','approved')
              AND sp.mode='post_moderation'))))
    THEN RAISE(ABORT,'report target unavailable') END;

  -- D4: same reporter+target already has an open case -> duplicate_open.
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_reports
      WHERE reporter_id=NEW.actor_id AND target_kind=NEW.target_kind AND target_id=NEW.target_id
        AND state IN ('received','triaging'))
    THEN RAISE(ABORT,'report duplicate open') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_report_rate_policies rp
      WHERE rp.revision=(SELECT max(revision) FROM community_report_rate_policies)
        AND rp.revision=NEW.expected_rate_policy_revision
        AND rp.revision=NEW.rate_policy_revision
        AND NEW.rate_limit=rp.submit_limit)
    THEN RAISE(ABORT,'report rate policy revision conflict') END;

  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_report_rate_windows rw
      WHERE rw.actor_id=NEW.actor_id
        AND rw.window_start_ms=(NEW.created_at_ms/60000)*60000
        AND rw.used_count>=NEW.rate_limit)
    THEN RAISE(ABORT,'report quota exceeded') END;
END;
CREATE TRIGGER community_report_operation_no_delete BEFORE DELETE ON community_report_operations
BEGIN SELECT RAISE(ABORT,'report operation is immutable'); END;
CREATE TRIGGER community_report_operation_no_update BEFORE UPDATE ON community_report_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.session_public_id IS NOT OLD.session_public_id
  OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.request_hash IS NOT OLD.request_hash
  OR NEW.target_kind IS NOT OLD.target_kind OR NEW.target_id IS NOT OLD.target_id
  OR NEW.report_id IS NOT OLD.report_id OR NEW.reason IS NOT OLD.reason
  OR NEW.evidence_note IS NOT OLD.evidence_note
  OR NEW.expected_rate_policy_revision IS NOT OLD.expected_rate_policy_revision
  OR NEW.rate_policy_revision IS NOT OLD.rate_policy_revision OR NEW.rate_limit IS NOT OLD.rate_limit
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'report operation is immutable'); END;
CREATE TRIGGER community_report_rate_policy_guard BEFORE INSERT ON community_report_rate_policies
WHEN NEW.revision<>coalesce((SELECT max(revision) FROM community_report_rate_policies),0)+1
  OR (EXISTS(SELECT 1 FROM community_report_rate_policies)
    AND NEW.created_at_ms<(SELECT max(created_at_ms) FROM community_report_rate_policies))
BEGIN SELECT RAISE(ABORT,'invalid report rate policy version'); END;
CREATE TRIGGER community_report_rate_policy_no_delete BEFORE DELETE ON community_report_rate_policies
BEGIN SELECT RAISE(ABORT,'report rate policy is required'); END;
CREATE TRIGGER community_report_rate_policy_no_update BEFORE UPDATE ON community_report_rate_policies
BEGIN SELECT RAISE(ABORT,'report rate policy is immutable'); END;
CREATE TRIGGER community_report_rate_window_insert_guard BEFORE INSERT ON community_report_rate_windows
WHEN NEW.used_count<>1
  OR NOT EXISTS(SELECT 1 FROM community_report_operations o
    WHERE o.actor_id=NEW.actor_id AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms)
BEGIN SELECT RAISE(ABORT,'report rate window requires applied operation'); END;
CREATE TRIGGER community_report_rate_window_update_guard BEFORE UPDATE ON community_report_rate_windows
WHEN NEW.actor_id IS NOT OLD.actor_id OR NEW.window_start_ms IS NOT OLD.window_start_ms
  OR NEW.used_count<>OLD.used_count+1
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR NOT EXISTS(SELECT 1 FROM community_report_operations o
    WHERE o.actor_id=NEW.actor_id AND o.applied=0
      AND o.rate_policy_revision=o.expected_rate_policy_revision
      AND NEW.window_start_ms=(o.created_at_ms/60000)*60000
      AND NEW.updated_at_ms=o.created_at_ms
      AND NEW.used_count<=o.rate_limit)
BEGIN SELECT RAISE(ABORT,'invalid report rate window increment'); END;
CREATE TRIGGER community_report_state_update_guard BEFORE UPDATE ON community_reports
WHEN NOT (
  OLD.disposition_ref IS NULL AND NEW.disposition_ref IS NOT NULL
  AND NEW.state=OLD.state AND NEW.state_revision=OLD.state_revision
  AND NEW.content_revision=OLD.content_revision
  AND NEW.report_id=OLD.report_id AND NEW.target_kind=OLD.target_kind
  AND NEW.target_id=OLD.target_id AND NEW.reporter_id=OLD.reporter_id
  AND NEW.reason=OLD.reason AND NEW.evidence_note IS OLD.evidence_note
  AND NEW.created_at_ms=OLD.created_at_ms AND NEW.updated_at_ms>=OLD.updated_at_ms
  AND (
    EXISTS(SELECT 1 FROM community_comment_moderation_operations o
      WHERE o.operation_id=NEW.disposition_ref AND o.applied=0
        AND o.action IN ('comments:hide','comments:restore')
        AND o.disposition_ref=NEW.report_id AND o.comment_id=NEW.target_id
        AND NEW.target_kind='comment' AND o.created_at_ms=NEW.updated_at_ms)
    OR EXISTS(SELECT 1 FROM community_moderation_operations o
      WHERE o.operation_id=NEW.disposition_ref AND o.applied=0
        AND o.action='posts:restore'
        AND o.disposition_ref=NEW.report_id AND o.post_id=NEW.target_id
        AND NEW.target_kind='post' AND o.created_at_ms=NEW.updated_at_ms)
    OR EXISTS(SELECT 1 FROM community_post_edit_moderation_operations o
      WHERE o.operation_id=NEW.disposition_ref
        AND o.action='posts:restore'
        AND o.disposition_ref=NEW.report_id AND o.post_id=NEW.target_id
        AND NEW.target_kind='post' AND o.created_at_ms=NEW.updated_at_ms)
  )
)
AND (NEW.report_id IS NOT OLD.report_id OR NEW.target_kind IS NOT OLD.target_kind
  OR NEW.target_id IS NOT OLD.target_id OR NEW.reporter_id IS NOT OLD.reporter_id
  OR NEW.reason IS NOT OLD.reason OR NEW.evidence_note IS NOT OLD.evidence_note
  OR NEW.content_revision IS NOT OLD.content_revision
  OR NEW.state_revision<>OLD.state_revision+1
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
  OR NEW.updated_at_ms<OLD.updated_at_ms
  OR NOT ((OLD.state='received' AND NEW.state='triaging')
    OR (OLD.state='triaging' AND NEW.state IN ('resolved','dismissed'))))
BEGIN SELECT RAISE(ABORT,'report state transition conflict'); END;
CREATE TRIGGER community_report_triage_apply AFTER INSERT ON community_report_triage_operations
BEGIN
  UPDATE community_reports
    SET state=CASE NEW.triage_action WHEN 'start_triage' THEN 'triaging'
        WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END,
      state_revision=state_revision+1,updated_at_ms=NEW.created_at_ms
    WHERE report_id=NEW.report_id AND content_revision=NEW.expected_content_revision
      AND state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'report triage revision conflict') END;

  INSERT INTO community_report_audit(operation_id,actor_id,action,triage_action,report_id,
    content_revision,state_revision,note,created_at_ms)
    SELECT NEW.operation_id,NEW.actor_id,NEW.action,NEW.triage_action,NEW.report_id,
      r.content_revision,r.state_revision,NEW.note,NEW.created_at_ms
    FROM community_reports r WHERE r.report_id=NEW.report_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'report triage audit incomplete') END;

  UPDATE community_report_triage_operations
    SET applied=1,receipt_json=(SELECT json_object(
      'contractVersion','lwcc.community.v2',
      'schemaVersion','lwcc.reports.v1',
      'operationId',NEW.operation_id,
      'reportId',NEW.report_id,
      'actorId',NEW.actor_id,
      'action',NEW.triage_action,
      'state',r.state,
      'contentRevision',r.content_revision,
      'stateRevision',r.state_revision,
      'updatedAt',strftime('%Y-%m-%dT%H:%M:%fZ',r.updated_at_ms/1000.0,'unixepoch'),
      'replayed',json('false'))
      FROM community_reports r WHERE r.report_id=NEW.report_id)
    WHERE operation_id=NEW.operation_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'report triage receipt incomplete') END;
END;
CREATE TRIGGER community_report_triage_operation_guard BEFORE INSERT ON community_report_triage_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL
    THEN RAISE(ABORT,'report triage operation must start unapplied') END;

  -- The stored manifest is the exact step-up intent that authorized this command.
  SELECT CASE WHEN json_extract(NEW.manifest_json,'$.contractVersion') IS NOT 'lwcc.community.v2'
    OR json_extract(NEW.manifest_json,'$.action') IS NOT 'reports:triage'
    OR json_extract(NEW.manifest_json,'$.resource.kind') IS NOT 'report'
    OR json_extract(NEW.manifest_json,'$.resource.id') IS NOT NEW.report_id
    OR json_extract(NEW.manifest_json,'$.command.action') IS NOT NEW.triage_action
    OR json_extract(NEW.manifest_json,'$.command.expectedContentRevision') IS NOT NEW.expected_content_revision
    OR json_extract(NEW.manifest_json,'$.command.expectedStateRevision') IS NOT NEW.expected_state_revision
    OR json_extract(NEW.manifest_json,'$.command.note') IS NOT NEW.note
    THEN RAISE(ABORT,'report triage proof context mismatch') END;

  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'report triage authorization changed') END;

  -- A consumed step-up proof must bind this exact operation, actor and manifest.
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_step_up_consumptions c
    WHERE c.site_key='hengshan-park' AND c.operation_id=NEW.operation_id AND c.actor_id=NEW.actor_id AND c.actor_role=NEW.actor_role
      AND c.session_public_id=NEW.session_public_id AND c.iam_revision=NEW.iam_revision AND c.authz_revision=NEW.authz_revision
      AND c.idempotency_key=NEW.idempotency_key AND c.command_digest=NEW.command_digest AND c.manifest_json=NEW.manifest_json
      AND c.consumed_at_ms=NEW.created_at_ms AND c.proof_expires_at_ms>NEW.created_at_ms)
    THEN RAISE(ABORT,'report triage proof context mismatch') END;

  -- content:review scope over the report target's performance (Admin global passes).
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_reports r
    JOIN site_authz_grant_projection g ON g.site_key='hengshan-park' AND g.user_id=NEW.actor_id AND g.capability='content:review'
    WHERE r.report_id=NEW.report_id
      AND (g.global_scope=1 OR g.resource_id=CASE r.target_kind
            WHEN 'post' THEN (SELECT performance_id FROM posts WHERE id=r.target_id)
            ELSE (SELECT p.performance_id FROM community_comments c JOIN posts p ON p.id=c.post_id WHERE c.id=r.target_id)
            END))
    THEN RAISE(ABORT,'report triage forbidden') END;

  -- Dual CAS plus the D7 state machine; terminal cases match no branch.
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM community_reports r
    WHERE r.report_id=NEW.report_id AND r.content_revision=NEW.expected_content_revision
      AND r.state_revision=NEW.expected_state_revision
      AND ((NEW.triage_action='start_triage' AND r.state='received')
        OR (NEW.triage_action IN ('resolve','dismiss') AND r.state='triaging')))
    THEN RAISE(ABORT,'report triage revision conflict') END;
END;
CREATE TRIGGER community_report_triage_operation_no_delete BEFORE DELETE ON community_report_triage_operations
BEGIN SELECT RAISE(ABORT,'immutable report triage operation'); END;
CREATE TRIGGER community_report_triage_operation_no_update BEFORE UPDATE ON community_report_triage_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL
  OR NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_role IS NOT OLD.actor_role
  OR NEW.session_public_id IS NOT OLD.session_public_id OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.command_digest IS NOT OLD.command_digest OR NEW.manifest_json IS NOT OLD.manifest_json
  OR NEW.action IS NOT OLD.action OR NEW.report_id IS NOT OLD.report_id OR NEW.triage_action IS NOT OLD.triage_action
  OR NEW.expected_content_revision IS NOT OLD.expected_content_revision OR NEW.expected_state_revision IS NOT OLD.expected_state_revision
  OR NEW.note IS NOT OLD.note OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'immutable report triage operation'); END;
CREATE TRIGGER community_submission_insert_guard
BEFORE INSERT ON community_submission_policies
WHEN NOT EXISTS(
  SELECT 1 FROM community_v2_post_operations o
  JOIN performance_ugc_policies p ON p.performance_id=o.performance_id,
  community_moderation_policy g
  WHERE o.post_id=NEW.post_id AND o.applied=0
    AND o.intent='submit_for_review'
    AND NEW.content_revision=coalesce(o.expected_content_revision,0)+1
    AND NEW.submitted_at_ms=o.created_at_ms
    AND NEW.performance_policy_revision=o.expected_policy_revision
    AND p.revision=o.expected_policy_revision
    AND NEW.global_moderation_revision=o.expected_global_revision
    AND g.singleton=1 AND g.revision=o.expected_global_revision
    AND NEW.mode=CASE WHEN EXISTS(SELECT 1 FROM content_safety_review_holds
        WHERE target_kind='post_operation' AND target_id=o.operation_id) THEN 'pre_moderation' ELSE coalesce(p.moderation_mode_override,g.mode) END
    AND NEW.source=CASE WHEN p.moderation_mode_override IS NULL
      THEN 'global' ELSE 'performance' END
)
AND NOT EXISTS(
  SELECT 1 FROM community_post_edit_operations o
  JOIN performance_ugc_policies p ON p.performance_id=o.performance_id,
  community_moderation_policy g
  WHERE o.post_id=NEW.post_id AND o.intent='submit_for_review'
    AND NEW.content_revision=o.expected_revision+1
    AND NEW.submitted_at_ms=o.created_at_ms
    AND NEW.performance_policy_revision=o.expected_policy_revision
    AND p.revision=o.expected_policy_revision
    AND NEW.global_moderation_revision=o.expected_global_moderation_revision
    AND g.singleton=1
    AND g.revision=o.expected_global_moderation_revision
    AND NEW.mode=CASE WHEN EXISTS(SELECT 1 FROM content_safety_review_holds
        WHERE target_kind='post_edit_operation' AND target_id=o.operation_id) THEN 'pre_moderation' ELSE coalesce(p.moderation_mode_override,g.mode) END
    AND NEW.source=CASE WHEN p.moderation_mode_override IS NULL
      THEN 'global' ELSE 'performance' END
)
BEGIN SELECT RAISE(ABORT,'submission requires original current policy evidence'); END;
CREATE TRIGGER community_submission_no_delete BEFORE DELETE ON community_submission_policies
BEGIN SELECT RAISE(ABORT,'submission policy is immutable'); END;
CREATE TRIGGER community_submission_no_update BEFORE UPDATE ON community_submission_policies
BEGIN SELECT RAISE(ABORT,'submission policy is immutable'); END;
CREATE TRIGGER community_v2_operation_apply AFTER INSERT ON community_v2_post_operations
BEGIN
  INSERT INTO public_authors(id,display_name,profile_revision,updated_at_ms) VALUES(NEW.actor_id,NEW.actor_display_name,1,NEW.created_at_ms)
    ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,updated_at_ms=excluded.updated_at_ms,
      profile_revision=public_authors.profile_revision+CASE WHEN public_authors.display_name IS excluded.display_name THEN 0 ELSE 1 END;
  INSERT INTO posts(id,author_id,performance_id,status,created_at_ms,updated_at_ms)
    SELECT NEW.post_id,NEW.actor_id,NEW.performance_id,'draft',NEW.created_at_ms,NEW.created_at_ms WHERE NEW.kind='create';
  INSERT INTO post_revisions(post_id,revision,body,cover_spec_json,attachments_json,created_at_ms)
    VALUES(NEW.post_id,coalesce(NEW.expected_content_revision,0)+1,NEW.body,NEW.cover_spec_json,'[]',NEW.created_at_ms);
  INSERT INTO post_revision_reviews(post_id,revision,state,reviewed_at_ms)
    VALUES(NEW.post_id,coalesce(NEW.expected_content_revision,0)+1,'pending_review',NULL);
  INSERT INTO community_submission_policies
    SELECT NEW.post_id,coalesce(NEW.expected_content_revision,0)+1,(CASE WHEN EXISTS(SELECT 1 FROM content_safety_review_holds
        WHERE target_kind='post_operation' AND target_id=NEW.operation_id) THEN 'pre_moderation' ELSE coalesce(p.moderation_mode_override,g.mode) END),
      CASE WHEN p.moderation_mode_override IS NULL THEN 'global' ELSE 'performance' END,p.revision,g.revision,NEW.created_at_ms
    FROM performance_ugc_policies p,community_moderation_policy g WHERE p.performance_id=NEW.performance_id AND g.singleton=1 AND NEW.intent='submit_for_review';
  UPDATE posts SET current_revision=coalesce(NEW.expected_content_revision,0)+1,updated_at_ms=NEW.created_at_ms,
    status=CASE WHEN NEW.intent='save_draft' THEN 'draft' ELSE 'pending_review' END WHERE id=NEW.post_id;
  INSERT INTO community_post_states(post_id,author_id,content_revision,state_revision,status,review_state,public_revision,publication_basis,
    published_at_ms,submitted_at_ms,reviewed_at_ms,author_feedback,updated_at_ms,origin,legacy_incomplete,legacy_source)
    SELECT NEW.post_id,NEW.actor_id,coalesce(NEW.expected_content_revision,0)+1,coalesce(NEW.expected_state_revision,0)+1,
      CASE WHEN NEW.intent='save_draft' THEN 'draft' WHEN sp.mode='post_moderation' THEN 'published' ELSE 'pending_review' END,
      CASE WHEN NEW.intent='save_draft' THEN 'not_submitted' ELSE 'pending_review' END,
      CASE WHEN sp.mode='post_moderation' THEN coalesce(NEW.expected_content_revision,0)+1 ELSE NULL END,
      CASE WHEN sp.mode='post_moderation' THEN 'post_moderation_policy' ELSE NULL END,
      CASE WHEN sp.mode='post_moderation' THEN NEW.created_at_ms ELSE NULL END,
      CASE WHEN NEW.intent='submit_for_review' THEN NEW.created_at_ms ELSE NULL END,NULL,NULL,NEW.created_at_ms,'v2',0,NULL
    FROM posts p LEFT JOIN community_submission_policies sp
      ON sp.post_id=p.id AND sp.content_revision=coalesce(NEW.expected_content_revision,0)+1 AND NEW.intent='submit_for_review'
    WHERE p.id=NEW.post_id
    ON CONFLICT(post_id) DO UPDATE SET content_revision=excluded.content_revision,state_revision=excluded.state_revision,status=excluded.status,
      review_state=excluded.review_state,public_revision=excluded.public_revision,publication_basis=excluded.publication_basis,
      published_at_ms=coalesce(community_post_states.published_at_ms,excluded.published_at_ms),submitted_at_ms=excluded.submitted_at_ms,reviewed_at_ms=NULL,author_feedback=NULL,
      updated_at_ms=excluded.updated_at_ms,origin='v2',legacy_incomplete=0,legacy_source=NULL
    WHERE community_post_states.content_revision=NEW.expected_content_revision AND community_post_states.state_revision=NEW.expected_state_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'post revision conflict') END;
  UPDATE community_v2_post_operations SET applied=1,receipt_json=(SELECT json_object('contractVersion','lwcc.community.v2','operationId',NEW.operation_id,
    'postId',s.post_id,'revision',s.content_revision,'stateRevision',s.state_revision,'status',s.status,'reviewState',s.review_state,
    'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,
    'publishedAt',CASE WHEN s.published_at_ms IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.published_at_ms/1000.0,'unixepoch') END,
    'submittedPolicy',CASE WHEN sp.post_id IS NULL THEN NULL ELSE json_object('mode',sp.mode,'source',sp.source,'performancePolicyRevision',sp.performance_policy_revision,'globalModerationRevision',sp.global_moderation_revision) END,
    'updatedAt',strftime('%Y-%m-%dT%H:%M:%fZ',s.updated_at_ms/1000.0,'unixepoch'),'replayed',json('false'))
    FROM community_post_states s LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision WHERE s.post_id=NEW.post_id)
    WHERE operation_id=NEW.operation_id;
END;
CREATE TRIGGER community_v2_operation_guard BEFORE INSERT ON community_v2_post_operations
BEGIN
  SELECT CASE WHEN NEW.applied<>0 OR NEW.receipt_json IS NOT NULL THEN RAISE(ABORT,'operation must start unapplied') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM community_post_operations WHERE actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'original operation conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch' AND authz_revision=NEW.authz_revision)
    OR EXISTS(SELECT 1 FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id=NEW.actor_id AND (denied=1 OR sync_state<>'completed'))
    THEN RAISE(ABORT,'private actor denied or epoch changed') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM performance_ugc_policies p,community_moderation_policy g
    WHERE p.performance_id=NEW.performance_id AND p.revision=NEW.expected_policy_revision AND g.singleton=1 AND g.revision=NEW.expected_global_revision)
    THEN RAISE(ABORT,'post policy conflict') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM performance_ugc_policies WHERE performance_id=NEW.performance_id
    AND eligibility IN ('held_confirmed','announced_confirmed') AND new_posts_mode='open' AND text_posts_enabled=1)
    THEN RAISE(ABORT,'text posts are disabled or frozen') END;
  SELECT CASE WHEN NEW.kind='update' AND EXISTS(SELECT 1 FROM community_post_states WHERE post_id=NEW.post_id AND author_id=NEW.actor_id AND legacy_incomplete=1)
    THEN RAISE(ABORT,'historical post metadata incomplete') END;
  SELECT CASE WHEN NEW.kind='update' AND NOT EXISTS(SELECT 1 FROM community_post_states s JOIN posts p ON p.id=s.post_id
    WHERE s.post_id=NEW.post_id AND s.author_id=NEW.actor_id AND p.performance_id=NEW.performance_id
    AND p.deleted_at_ms IS NULL AND p.status NOT IN ('hidden','deleted')
    AND s.status IN ('draft','rejected') AND s.legacy_incomplete=0
    AND s.content_revision=NEW.expected_content_revision AND s.state_revision=NEW.expected_state_revision)
    THEN RAISE(ABORT,'post revision conflict') END;
END;
CREATE TRIGGER community_v2_operation_no_delete BEFORE DELETE ON community_v2_post_operations
BEGIN SELECT RAISE(ABORT,'post operation is immutable'); END;
CREATE TRIGGER community_v2_operation_no_update BEFORE UPDATE ON community_v2_post_operations
WHEN OLD.applied=1 OR NEW.applied<>1 OR NEW.receipt_json IS NULL OR
  NEW.operation_id IS NOT OLD.operation_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_display_name IS NOT OLD.actor_display_name OR
  NEW.session_public_id IS NOT OLD.session_public_id OR NEW.iam_revision IS NOT OLD.iam_revision OR NEW.authz_revision IS NOT OLD.authz_revision OR
  NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.request_hash IS NOT OLD.request_hash OR NEW.kind IS NOT OLD.kind OR
  NEW.post_id IS NOT OLD.post_id OR NEW.performance_id IS NOT OLD.performance_id OR NEW.body IS NOT OLD.body OR NEW.cover_spec_json IS NOT OLD.cover_spec_json OR
  NEW.expected_policy_revision IS NOT OLD.expected_policy_revision OR NEW.expected_global_revision IS NOT OLD.expected_global_revision OR
  NEW.expected_content_revision IS NOT OLD.expected_content_revision OR NEW.expected_state_revision IS NOT OLD.expected_state_revision OR
  NEW.intent IS NOT OLD.intent OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'post operation is immutable'); END;
CREATE TRIGGER content_safety_review_attachment_guard BEFORE INSERT ON post_revision_attachments
WHEN EXISTS (SELECT 1 FROM content_safety_review_holds WHERE target_kind='media' AND target_id=NEW.asset_id)
  AND EXISTS (SELECT 1 FROM community_post_states WHERE post_id=NEW.post_id AND public_revision=NEW.revision)
BEGIN SELECT RAISE(ABORT, 'content safety attachment review changed'); END;
CREATE TRIGGER content_safety_review_external_video_guard BEFORE INSERT ON post_revision_external_videos
WHEN EXISTS (SELECT 1 FROM content_safety_review_holds WHERE target_kind='media' AND target_id=NEW.ref_id)
  AND EXISTS (SELECT 1 FROM community_post_states WHERE post_id=NEW.post_id AND public_revision=NEW.revision)
BEGIN SELECT RAISE(ABORT, 'content safety attachment review changed'); END;
CREATE TRIGGER performance_city_identifier_update BEFORE UPDATE ON performances
WHEN substr(NEW.city_id, 1, 1) NOT GLOB '[A-Za-z0-9]'
BEGIN SELECT RAISE(ABORT, 'invalid community identifier'); END;
CREATE TRIGGER performance_identifier_insert BEFORE INSERT ON performances
WHEN substr(NEW.id, 1, 1) NOT GLOB '[A-Za-z0-9]' OR substr(NEW.city_id, 1, 1) NOT GLOB '[A-Za-z0-9]'
BEGIN SELECT RAISE(ABORT, 'invalid community identifier'); END;
CREATE TRIGGER performance_policy_revision_guard BEFORE UPDATE ON performance_ugc_policies
WHEN NEW.performance_id IS NOT OLD.performance_id OR NEW.revision != OLD.revision + CASE WHEN
  NEW.eligibility IS NOT OLD.eligibility OR NEW.new_posts_mode IS NOT OLD.new_posts_mode OR
  NEW.comments_mode IS NOT OLD.comments_mode OR NEW.allowed_attachment_kinds_json IS NOT OLD.allowed_attachment_kinds_json OR
  NEW.text_posts_enabled IS NOT OLD.text_posts_enabled OR NEW.public_note IS NOT OLD.public_note OR
  NEW.source_managed IS NOT OLD.source_managed OR NEW.moderation_mode_override IS NOT OLD.moderation_mode_override
  THEN 1 ELSE 0 END
BEGIN SELECT RAISE(ABORT,'policy revision conflict'); END;
CREATE TRIGGER performances_revision_guard BEFORE UPDATE ON performances
WHEN NEW.id IS NOT OLD.id OR
  NEW.fact_revision != OLD.fact_revision + CASE WHEN
    NEW.city_id IS NOT OLD.city_id OR NEW.title IS NOT OLD.title OR NEW.starts_on IS NOT OLD.starts_on OR
    NEW.timezone IS NOT OLD.timezone OR NEW.source_included IS NOT OLD.source_included OR
    NEW.source_occurrence IS NOT OLD.source_occurrence OR NEW.source_confidence IS NOT OLD.source_confidence
  THEN 1 ELSE 0 END
BEGIN SELECT RAISE(ABORT, 'performance revision conflict'); END;
CREATE TRIGGER post_identifier_insert BEFORE INSERT ON posts
WHEN substr(NEW.id, 1, 1) NOT GLOB '[A-Za-z0-9]'
BEGIN SELECT RAISE(ABORT, 'invalid community identifier'); END;
CREATE TRIGGER post_identity_immutable BEFORE UPDATE ON posts
WHEN NEW.id IS NOT OLD.id OR NEW.author_id IS NOT OLD.author_id OR NEW.performance_id IS NOT OLD.performance_id OR
  (OLD.published_at_ms IS NOT NULL AND NEW.published_at_ms IS NOT OLD.published_at_ms)
BEGIN SELECT RAISE(ABORT, 'post identity and publication time are immutable'); END;
CREATE TRIGGER post_public_search_review_delete AFTER DELETE ON post_revision_reviews
BEGIN DELETE FROM post_revision_search WHERE rowid IN (SELECT search_id FROM post_revisions WHERE post_id=OLD.post_id AND revision=OLD.revision); END;
CREATE TRIGGER post_public_search_review_update AFTER UPDATE ON post_revision_reviews
WHEN NEW.state IN ('revoked','rejected')
BEGIN DELETE FROM post_revision_search WHERE rowid IN (SELECT search_id FROM post_revisions WHERE post_id=NEW.post_id AND revision=NEW.revision); END;
CREATE TRIGGER post_public_search_update
AFTER UPDATE ON community_post_states
BEGIN
  DELETE FROM post_revision_search
  WHERE rowid IN (
    SELECT search_id FROM post_revisions WHERE post_id=NEW.post_id
  );
  INSERT INTO post_revision_search(rowid,body,cover_text)
    SELECT r.search_id,r.body,r.cover_search_text
    FROM post_revisions r
    WHERE r.post_id=NEW.post_id
      AND r.revision=NEW.public_revision
      AND NEW.status='published';
END;
CREATE TRIGGER post_publication_insert_guard BEFORE INSERT ON posts
WHEN NEW.status = 'published'
BEGIN SELECT RAISE(ABORT, 'publication requires an existing approved revision'); END;
CREATE TRIGGER post_publication_update_guard BEFORE UPDATE ON posts
WHEN NEW.status = 'published' AND NOT EXISTS (
  SELECT 1 FROM post_revision_reviews rr
  WHERE rr.post_id = NEW.id AND rr.revision = NEW.approved_revision AND rr.state = 'approved'
)
BEGIN SELECT RAISE(ABORT, 'publication requires an approved revision'); END;
CREATE TRIGGER post_review_identity_immutable BEFORE UPDATE ON post_revision_reviews
WHEN NEW.post_id IS NOT OLD.post_id OR NEW.revision IS NOT OLD.revision
BEGIN SELECT RAISE(ABORT, 'post review identity is immutable'); END;
CREATE TRIGGER post_revision_immutable_delete BEFORE DELETE ON post_revisions
BEGIN SELECT RAISE(ABORT, 'post revision is immutable'); END;
CREATE TRIGGER post_revision_immutable_update BEFORE UPDATE ON post_revisions
BEGIN SELECT RAISE(ABORT, 'post revision is immutable'); END;
CREATE TRIGGER public_author_identifier_insert BEFORE INSERT ON public_authors
WHEN substr(NEW.id, 1, 1) NOT GLOB '[A-Za-z0-9]'
BEGIN SELECT RAISE(ABORT, 'invalid community identifier'); END;
CREATE TRIGGER public_author_identity_immutable BEFORE UPDATE ON public_authors
WHEN NEW.id IS NOT OLD.id
BEGIN SELECT RAISE(ABORT, 'public author identity is immutable'); END;
CREATE TRIGGER schedule_source_monotonic BEFORE UPDATE ON schedule_source
WHEN NEW.id IS NOT OLD.id OR NEW.version < OLD.version OR
  (NEW.version = OLD.version AND NEW.checksum != OLD.checksum)
BEGIN SELECT RAISE(ABORT, 'schedule snapshot conflict'); END;
CREATE TRIGGER site_admin_key_projection_no_delete BEFORE DELETE ON site_admin_key_projection
BEGIN SELECT RAISE(ABORT,'immutable admin key'); END;
CREATE TRIGGER site_admin_key_projection_no_replace BEFORE INSERT ON site_admin_key_projection
WHEN EXISTS(SELECT 1 FROM site_admin_key_projection
  WHERE site_key=NEW.site_key AND ((actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key) OR operation_id=NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'immutable admin key'); END;
CREATE TRIGGER site_admin_key_projection_no_update BEFORE UPDATE ON site_admin_key_projection
BEGIN SELECT RAISE(ABORT,'immutable admin key'); END;
CREATE TRIGGER site_authz_projection_revision_guard BEFORE UPDATE OF authz_revision ON site_authz_projection
WHEN NEW.authz_revision < OLD.authz_revision
BEGIN SELECT RAISE(ABORT,'site authz revision rollback'); END;
CREATE TRIGGER site_step_up_consumption_current_guard BEFORE INSERT ON site_step_up_consumptions
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM site_authz_projection p
    WHERE p.site_key=NEW.site_key AND p.subject_kind='user' AND p.user_id=NEW.actor_id
      AND (p.denied=1 OR p.sync_state<>'completed'))
    THEN RAISE(ABORT,'step-up consumption authorization changed') END;
  SELECT CASE WHEN NEW.binding_expires_at_ms<NEW.proof_expires_at_ms
    OR NEW.verified_at_ms>NEW.consumed_at_ms OR NEW.consumed_at_ms>=NEW.proof_expires_at_ms
    THEN RAISE(ABORT,'step-up consumption authorization changed') END;
END;
CREATE TRIGGER site_step_up_consumption_no_delete BEFORE DELETE ON site_step_up_consumptions
BEGIN SELECT RAISE(ABORT,'immutable step-up consumption'); END;
CREATE TRIGGER site_step_up_consumption_no_replace BEFORE INSERT ON site_step_up_consumptions
WHEN EXISTS(SELECT 1 FROM site_step_up_consumptions
  WHERE site_key=NEW.site_key AND (reference=NEW.reference OR operation_id=NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'UNIQUE constraint failed: site_step_up_consumptions'); END;
CREATE TRIGGER site_step_up_consumption_no_update BEFORE UPDATE ON site_step_up_consumptions
BEGIN SELECT RAISE(ABORT,'immutable step-up consumption'); END;
CREATE TRIGGER trg_admin_audit_logs_no_delete BEFORE DELETE ON admin_audit_logs
BEGIN SELECT RAISE(ABORT,'admin_audit_logs is immutable'); END;
CREATE TRIGGER trg_admin_audit_logs_no_update BEFORE UPDATE ON admin_audit_logs
BEGIN SELECT RAISE(ABORT,'admin_audit_logs is immutable'); END;
CREATE TRIGGER trg_live_photo_assets_freeze_guard BEFORE UPDATE ON live_photo_assets
WHEN OLD.motion_state IN ('frozen_private','frozen_public') AND (
    NEW.sniffed_motion_mime IS NOT OLD.sniffed_motion_mime
    OR NEW.actual_motion_bytes IS NOT OLD.actual_motion_bytes
    OR NEW.duration_ms IS NOT OLD.duration_ms
    OR NEW.motion_width IS NOT OLD.motion_width
    OR NEW.motion_height IS NOT OLD.motion_height
    OR NEW.motion_codec IS NOT OLD.motion_codec
    OR NEW.motion_sha256_hex IS NOT OLD.motion_sha256_hex
    OR NEW.motion_frozen_key IS NOT OLD.motion_frozen_key
    OR NEW.metadata_stripped IS NOT OLD.metadata_stripped
    OR NEW.created_at IS NOT OLD.created_at
    OR NEW.motion_state IN ('staged_upload','verifying','verified_private','expired')
  )
BEGIN
  SELECT RAISE(ABORT,'frozen live photo motion immutable fields cannot change');
END;
CREATE TRIGGER trg_media_assets_freeze_guard BEFORE UPDATE ON media_assets
WHEN OLD.state IN ('frozen_private','frozen_public') AND (
    NEW.owner_id IS NOT OLD.owner_id
    OR NEW.sniffed_mime IS NOT OLD.sniffed_mime
    OR NEW.actual_bytes IS NOT OLD.actual_bytes
    OR NEW.width IS NOT OLD.width
    OR NEW.height IS NOT OLD.height
    OR NEW.sha256_hex IS NOT OLD.sha256_hex
    OR NEW.frozen_master_key IS NOT OLD.frozen_master_key
    OR NEW.exif_stripped IS NOT OLD.exif_stripped
    OR NEW.created_at IS NOT OLD.created_at
    OR NEW.state IN ('staged_upload','verifying','verified_private','expired')
  )
BEGIN
  SELECT RAISE(ABORT,'frozen media asset immutable fields cannot change');
END;
CREATE TRIGGER trg_motion_admin_audit_logs_no_delete BEFORE DELETE ON motion_admin_audit_logs
BEGIN SELECT RAISE(ABORT,'motion_admin_audit_logs is immutable'); END;
CREATE TRIGGER trg_motion_admin_audit_logs_no_update BEFORE UPDATE ON motion_admin_audit_logs
BEGIN SELECT RAISE(ABORT,'motion_admin_audit_logs is immutable'); END;
CREATE TRIGGER trg_motion_quota_consume_quota_guard BEFORE INSERT ON motion_quota_ledger
WHEN NEW.entry_kind='consume'
BEGIN
  SELECT RAISE(ABORT,'motion weekly quota exceeded') WHERE EXISTS(
    SELECT 1 FROM motion_policy_versions p
    WHERE p.revision=(SELECT max(revision) FROM motion_policy_versions)
      AND (SELECT count(*) FROM motion_quota_ledger l
           WHERE l.user_did=NEW.user_did AND l.week_key=NEW.week_key AND l.entry_kind='consume')
          >= p.weekly_attachment_limit + coalesce((
               SELECT sum(g.delta) FROM motion_quota_ledger g
               WHERE g.user_did=NEW.user_did AND g.week_key=NEW.week_key AND g.entry_kind='grant'), 0)
  );
END;
CREATE TRIGGER trg_motion_quota_ledger_no_delete BEFORE DELETE ON motion_quota_ledger
BEGIN SELECT RAISE(ABORT,'motion_quota_ledger is append-only'); END;
CREATE TRIGGER trg_motion_quota_ledger_no_update BEFORE UPDATE ON motion_quota_ledger
BEGIN SELECT RAISE(ABORT,'motion_quota_ledger is append-only'); END;
CREATE TRIGGER trg_post_revision_attachments_insert_guard BEFORE INSERT ON post_revision_attachments
WHEN NOT EXISTS(
    SELECT 1 FROM post_revisions pr
    JOIN posts p ON p.id=pr.post_id
    WHERE pr.post_id=NEW.post_id AND pr.revision=NEW.revision
  )
  OR NOT EXISTS(
    SELECT 1 FROM media_assets a
    JOIN posts p ON p.id=NEW.post_id
    WHERE a.asset_id=NEW.asset_id
      AND a.owner_id=p.author_id
      AND a.exif_stripped=1
      AND a.state IN ('verified_private','frozen_private','frozen_public')
      AND a.width IS NOT NULL AND a.height IS NOT NULL
      AND a.width > 0 AND a.height > 0
      AND a.width * a.height <= 40000000
  )
  OR EXISTS(
    SELECT 1 FROM post_revision_attachments pra
    WHERE pra.asset_id=NEW.asset_id AND pra.post_id<>NEW.post_id
  )
BEGIN
  SELECT RAISE(ABORT,'invalid post revision attachment binding');
END;
CREATE TRIGGER trg_post_revision_attachments_no_delete BEFORE DELETE ON post_revision_attachments
BEGIN SELECT RAISE(ABORT,'post_revision_attachments is immutable'); END;
CREATE TRIGGER trg_post_revision_attachments_no_update BEFORE UPDATE ON post_revision_attachments
BEGIN SELECT RAISE(ABORT,'post_revision_attachments is immutable'); END;
CREATE TRIGGER trg_post_revision_attachments_ordinal_disjoint BEFORE INSERT ON post_revision_attachments
WHEN EXISTS(
    SELECT 1 FROM post_revision_external_videos prev
    WHERE prev.post_id=NEW.post_id AND prev.revision=NEW.revision AND prev.ordinal=NEW.ordinal
  )
BEGIN
  SELECT RAISE(ABORT,'invalid post revision attachment binding');
END;
CREATE TRIGGER trg_post_revision_external_videos_insert_guard BEFORE INSERT ON post_revision_external_videos
WHEN NOT EXISTS(
    SELECT 1 FROM post_revisions pr
    JOIN posts p ON p.id=pr.post_id
    WHERE pr.post_id=NEW.post_id AND pr.revision=NEW.revision
  )
  OR NOT EXISTS(
    SELECT 1 FROM external_video_refs r
    JOIN posts p ON p.id=NEW.post_id
    WHERE r.ref_id=NEW.ref_id AND r.owner_id=p.author_id
  )
  OR EXISTS(
    SELECT 1 FROM post_revision_external_videos prev
    WHERE prev.ref_id=NEW.ref_id AND prev.post_id<>NEW.post_id
  )
  OR EXISTS(
    SELECT 1 FROM post_revision_attachments pra
    WHERE pra.post_id=NEW.post_id AND pra.revision=NEW.revision AND pra.ordinal=NEW.ordinal
  )
  OR EXISTS(
    SELECT 1 FROM post_revision_external_videos other
    WHERE other.post_id=NEW.post_id AND other.revision=NEW.revision
      AND other.ordinal=NEW.ordinal AND other.ref_id<>NEW.ref_id
  )
BEGIN
  SELECT RAISE(ABORT,'invalid post revision external video binding');
END;
CREATE TRIGGER trg_post_revision_external_videos_no_delete BEFORE DELETE ON post_revision_external_videos
BEGIN SELECT RAISE(ABORT,'post_revision_external_videos is immutable'); END;
CREATE TRIGGER trg_post_revision_external_videos_no_update BEFORE UPDATE ON post_revision_external_videos
BEGIN SELECT RAISE(ABORT,'post_revision_external_videos is immutable'); END;

-- Phase D-2.1: action-routed control admin operations/audit and the
-- first-station content-safety audit ledger. These tables are shared with
-- IDENTITY_DB (action routing) or owned by COMMUNITY_DB; the local triggers
-- enforce the same append-only and key-exclusion invariants through the local
-- site_* projections instead of the identity-owned key registry and authz epoch.
CREATE TRIGGER IF NOT EXISTS site_content_safety_audit_no_update BEFORE UPDATE ON site_content_safety_audit
BEGIN SELECT RAISE(ABORT,'site_content_safety_audit is immutable'); END;

CREATE TRIGGER IF NOT EXISTS site_content_safety_audit_no_delete BEFORE DELETE ON site_content_safety_audit
BEGIN SELECT RAISE(ABORT,'site_content_safety_audit is immutable'); END;

CREATE TRIGGER community_admin_operation_no_update BEFORE UPDATE ON community_admin_operations BEGIN SELECT RAISE(ABORT,'immutable admin operation'); END;

CREATE TRIGGER community_admin_operation_no_delete BEFORE DELETE ON community_admin_operations BEGIN SELECT RAISE(ABORT,'immutable admin operation'); END;

CREATE TRIGGER community_admin_audit_no_update BEFORE UPDATE ON community_admin_audit BEGIN SELECT RAISE(ABORT,'immutable admin audit'); END;

CREATE TRIGGER community_admin_audit_no_delete BEFORE DELETE ON community_admin_audit BEGIN SELECT RAISE(ABORT,'immutable admin audit'); END;

CREATE TRIGGER community_appeal_key_admin_op_guard BEFORE INSERT ON community_admin_operations
WHEN 0
BEGIN SELECT RAISE(ABORT,'appeal key conflict'); END;

CREATE TRIGGER community_admin_operation_key_guard BEFORE INSERT ON community_admin_operations
WHEN EXISTS(SELECT 1 FROM site_admin_key_projection WHERE site_key='hengshan-park'
  AND ((actor_id=NEW.actor_id AND idempotency_key=NEW.idempotency_key) OR operation_id=NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'admin key conflict'); END;

CREATE TRIGGER community_admin_audit_insert_guard BEFORE INSERT ON community_admin_audit
WHEN EXISTS(SELECT 1 FROM community_admin_audit WHERE operation_id=NEW.operation_id)
  OR NOT EXISTS(SELECT 1 FROM community_admin_operations o WHERE o.operation_id=NEW.operation_id AND o.actor_id=NEW.actor_id
    AND o.action=NEW.action AND o.target_kind=NEW.target_kind AND o.target_id=NEW.target_id AND o.accepted_at_ms=NEW.applied_at_ms
    AND json_extract(o.manifest_json,'$.command.reason')=NEW.reason)
  OR NOT EXISTS(SELECT 1 FROM site_authz_projection e WHERE e.site_key='hengshan-park' AND e.subject_kind='epoch' AND e.authz_revision=NEW.authz_revision)
BEGIN SELECT RAISE(ABORT,'invalid admin audit'); END;
