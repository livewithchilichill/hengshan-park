import type { DashboardModuleDefinition } from '@lwcc/console-sdk';
import { appealsModule } from './modules/appeals/module.ts';
import { commentModerationModule } from './modules/comment-moderation/module.ts';
import { mediaOpsModule } from './modules/media-ops/module.ts';
import { moderationPoliciesModule } from './modules/moderation-policies/module.ts';
import { moderationModule } from './modules/moderation/module.ts';
import { motionQuotaModule } from './modules/motion-quota/module.ts';
import { performancePoliciesModule } from './modules/performance-policies/module.ts';
import { reportsModule } from './modules/reports/module.ts';

export const performancePolicies = performancePoliciesModule;
export const moderation = moderationModule;
export const moderationPolicies = moderationPoliciesModule;
export const reports = reportsModule;
export const commentModeration = commentModerationModule;
export const appeals = appealsModule;
export const mediaOps = mediaOpsModule;
export const motionQuota = motionQuotaModule;

export { siteControlDomain } from './site-control-domain.ts';

export const hengshanSiteModules: readonly DashboardModuleDefinition[] = [
  performancePolicies,
  moderation,
  moderationPolicies,
  reports,
  commentModeration,
  appeals,
  mediaOps,
  motionQuota,
];

type LwPageKind = 'overview' | 'table' | 'form' | 'timeline' | 'queue';
type LwGroup = 'platform' | 'system' | 'site';

interface LwModuleSlot {
  readonly id: string;
  readonly label: string;
  readonly ico: string;
  readonly kind: LwPageKind;
  readonly registryModule: string;
}

interface LwSiteContext {
  readonly id: 'lwcc';
  readonly label: string;
  readonly short: string;
  readonly sub: string;
  readonly glyph: string;
  readonly mark: boolean;
  readonly tone: string;
  readonly group: LwGroup;
  readonly modules: readonly LwModuleSlot[];
}

export const lwccContext: LwSiteContext = {
  id: 'lwcc', label: 'Lw/CC 主站', short: 'Lw/CC', sub: 'lwcc', glyph: '♪', mark: true,
  tone: 'var(--lw-ctx-site)', group: 'site',
  modules: [
    { id: 'moderation', label: '内容审核', ico: '✎', kind: 'queue', registryModule: 'moderation' },
    { id: 'comments', label: '评论审核', ico: '✉', kind: 'queue', registryModule: 'comment-moderation' },
    { id: 'reports', label: '举报', ico: '⚑', kind: 'queue', registryModule: 'reports' },
    { id: 'appeals', label: '申诉', ico: '↺', kind: 'queue', registryModule: 'appeals' },
    { id: 'policy', label: '审核策略', ico: '⚖', kind: 'form', registryModule: 'moderation-policies' },
    { id: 'shows', label: '公演', ico: '♪', kind: 'table', registryModule: 'performance-policies' },
    { id: 'media', label: '媒体', ico: '▣', kind: 'table', registryModule: 'media-ops' },
    { id: 'quota', label: '实况额度', ico: '◐', kind: 'form', registryModule: 'motion-quota' },
  ],
};
