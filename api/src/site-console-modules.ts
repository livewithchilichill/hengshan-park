import type { AdminConsoleModule, EndpointMethod, EndpointPattern } from '@lwcc/contracts/site-federation-v2';

const read = (pattern: string): EndpointPattern => ({ method: 'GET', pattern });
const write = (method: EndpointMethod, pattern: string): EndpointPattern => ({ method, pattern });

// First-station console catalog. Platform modules stay in project-60 admin-console;
// edge mounts this list beside them. An undeclared site manifest projects the full set.
export const HENGSHAN_SITE_CONSOLE_MODULES: readonly AdminConsoleModule[] = Object.freeze([
  {
    id: 'moderation', scope: 'site', group: '站点内容', label: '内容审核', english: 'CONTENT REVIEW',
    capabilities: ['content:review', 'content:flag'],
    endpoints: [read('/api/admin/moderation'), read('/api/admin/posts/:postId/moderation'),
      write('POST', '/api/admin/posts/:id/approve'), write('POST', '/api/admin/posts/:id/reject'),
      write('POST', '/api/admin/posts/:id/flag'), write('POST', '/api/admin/posts/:id/hide'),
      write('POST', '/api/admin/posts/:id/restore')],
    settings: null, enabled: true,
  },
  {
    id: 'comment-moderation', scope: 'site', group: '站点内容', label: '评论审核', english: 'COMMENT MODERATION',
    capabilities: ['content:review'],
    endpoints: [read('/api/admin/comments/moderation/queue'), read('/api/admin/comments/moderation/capabilities'),
      read('/api/admin/comments/moderation/operations/by-key'), read('/api/admin/comments/:commentId/moderation-detail'),
      write('POST', '/api/admin/comments/:commentId/approve'), write('POST', '/api/admin/comments/:commentId/reject'),
      write('POST', '/api/admin/comments/:commentId/flag'), write('POST', '/api/admin/comments/:commentId/hide'),
      write('POST', '/api/admin/comments/:commentId/restore')],
    settings: null, enabled: true,
  },
  {
    id: 'reports', scope: 'site', group: '站点内容', label: '举报处理', english: 'REPORT TRIAGE',
    capabilities: ['content:review'],
    endpoints: [read('/api/admin/reports'), read('/api/admin/reports/:reportId'),
      read('/api/admin/reports/operations/by-key'), write('POST', '/api/admin/reports/:reportId/triage')],
    settings: null, enabled: true,
  },
  {
    id: 'appeals', scope: 'site', group: '站点内容', label: '申诉复核', english: 'APPEAL REVIEW',
    capabilities: ['content:review'],
    endpoints: [read('/api/admin/appeals'), read('/api/admin/appeals/capabilities'),
      read('/api/admin/appeals/:appealId'), read('/api/admin/appeals/operations/by-key'),
      write('POST', '/api/admin/appeals/:appealId/triage'), write('POST', '/api/admin/appeals/:appealId/review'),
      write('POST', '/api/admin/appeals/:appealId/resolve')],
    settings: null, enabled: true,
  },
  {
    id: 'media-ops', scope: 'site', group: '站点内容', label: '媒体运维', english: 'MEDIA OPS',
    capabilities: ['moderation:configure'],
    endpoints: [read('/api/admin/media/tasks'), read('/api/admin/posts/:postId/media'),
      write('POST', '/api/admin/media/tasks/:taskId/retry'), write('POST', '/api/admin/media/reconcile')],
    settings: null, enabled: true,
  },
  {
    id: 'motion-quota', scope: 'site', group: '站点内容', label: '实况额度', english: 'MOTION QUOTA',
    capabilities: ['moderation:configure'],
    endpoints: [read('/api/admin/media/motion/policy'), write('PUT', '/api/admin/media/motion/policy'),
      read('/api/admin/media/motion/credits'), write('POST', '/api/admin/media/motion/credits')],
    settings: null, enabled: true,
  },
  {
    id: 'moderation-policies', scope: 'site', group: '站点内容', label: '审核策略', english: 'MODERATION POLICY',
    capabilities: ['moderation:configure'],
    endpoints: [read('/api/admin/policies/moderation'), write('PUT', '/api/admin/policies/moderation')],
    settings: null, enabled: true,
  },
  {
    id: 'performance-policies', scope: 'site', group: '站点内容', label: '公演政策', english: 'PERFORMANCE POLICY',
    capabilities: ['performance:manage'],
    endpoints: [read('/api/admin/performances/:id/policy'), write('PUT', '/api/admin/performances/:id/policy')],
    settings: null, enabled: true,
  },
]);
