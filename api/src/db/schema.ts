import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// The audited Wrangler migration owns CHECK/FK/trigger/FTS details. No ORM push in production.
export const performances = sqliteTable('performances', {
  id: text('id').primaryKey(), cityId: text('city_id').notNull(), title: text('title').notNull(),
  startsOn: text('starts_on'), timezone: text('timezone').notNull(), sourceChecksum: text('source_checksum').notNull(),
  sourceVersion: text('source_version').notNull(), sourceIncluded: integer('source_included', { mode: 'boolean' }).notNull(),
  sourceOccurrence: text('source_occurrence').notNull(), sourceConfidence: text('source_confidence').notNull(),
  factRevision: integer('fact_revision').notNull(), updatedAtMs: integer('updated_at_ms').notNull(),
}, (table) => [index('performances_city').on(table.cityId, table.id)]);

export const performancePolicies = sqliteTable('performance_ugc_policies', {
  performanceId: text('performance_id').primaryKey().references(() => performances.id),
  eligibility: text('eligibility', { enum: ['held_confirmed', 'announced_confirmed', 'needs_verification', 'cancelled'] }).notNull(),
  newPostsMode: text('new_posts_mode', { enum: ['open', 'frozen'] }).notNull(),
  commentsMode: text('comments_mode', { enum: ['open', 'frozen'] }).notNull(),
  allowedAttachmentKindsJson: text('allowed_attachment_kinds_json').notNull(),
  textPostsEnabled: integer('text_posts_enabled', { mode: 'boolean' }).notNull(),
  sourceManaged: integer('source_managed', { mode: 'boolean' }).notNull(),
  revision: integer('revision').notNull(), publicNote: text('public_note').notNull(),
});
