// Author own appeals list, state filter, and sanitized detail workspace.
import { useCallback, useEffect, useRef, useState } from 'react';
import { APPEAL_CASE_STATES } from '@lwcc/contracts/appeals-v2';
import type {
  AppealCaseState,
  AppealDecisionKind,
  OwnAppealDetail,
  OwnAppealPage,
  OwnAppealSummary,
} from '@lwcc/contracts/appeals-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { APPEAL_REASON_LABELS, APPEAL_STATE_LABELS, isAppealDeadlineExpired } from './AppealEntry';
import { getOwnAppealDetail, listOwnAppeals, mapAppealError } from './appeals-client';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const DECISION_LABELS: Record<AppealDecisionKind, string> = {
  rejected: '内容被驳回',
  hidden: '被工作人员隐藏',
};

const FILTER_LABELS: Record<'all' | AppealCaseState, string> = {
  all: '全部',
  submitted: '已提交',
  under_review: '复核中',
  upheld: '已支持',
  dismissed: '已驳回',
};

function targetLabel(item: Pick<OwnAppealSummary, 'target'>): string {
  return item.target.kind === 'post'
      ? `笔记 ${item.target.postId}`
    : `评论 ${item.target.commentId}`;
}

function terminalSummary(item: Pick<OwnAppealSummary, 'state'>): string | null {
  if (item.state === 'upheld') return '申诉已支持，目标内容已恢复或重批准。';
  if (item.state === 'dismissed') return '申诉已驳回，该次决定为终态，不可重开或重复提交。';
  return null;
}

export interface OwnAppealsWorkspaceViewProps {
  page: OwnAppealPage | null;
  filter: AppealCaseState | null;
  loading: boolean;
  loadingMore: boolean;
  error: Error | null;
  selectedId: string | null;
  detail: OwnAppealDetail | null;
  detailLoading: boolean;
  detailError: Error | null;
  onFilterChange: (state: AppealCaseState | null) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onSelectDetail: (appealId: string) => void;
  onCloseDetail: () => void;
}

export function OwnAppealsWorkspaceView({
  page,
  filter,
  loading,
  loadingMore,
  error,
  selectedId,
  detail,
  detailLoading,
  detailError,
  onFilterChange,
  onRefresh,
  onLoadMore,
  onSelectDetail,
  onCloseDetail,
}: OwnAppealsWorkspaceViewProps) {
  const filters: readonly ('all' | AppealCaseState)[] = ['all', ...APPEAL_CASE_STATES];

  return (
    <section className="community-own-appeals" aria-labelledby="community-own-appeals-title" aria-busy={loading}>
      <h4 id="community-own-appeals-title">我的申诉记录</h4>
      <p>仅本人可见，展示申诉处理进度与裁决结果；驳回与支持均为不可重开终态。</p>

      <div className="community-appeals-toolbar">
        <div className="community-appeals-filters" role="group" aria-label="申诉状态筛选">
          {filters.map(item => {
            const value = item === 'all' ? null : item;
            const active = filter === value;
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                disabled={loading}
                onClick={() => onFilterChange(value)}
              >
                {FILTER_LABELS[item]}
              </button>
            );
          })}
        </div>
        <button type="button" disabled={loading} onClick={onRefresh}>
          {loading && !loadingMore ? '正在刷新申诉…' : '刷新申诉记录'}
        </button>
      </div>

      <div role={error ? 'alert' : 'status'} aria-live="polite" aria-atomic="true">
        {loading && !loadingMore && <p>正在读取本人申诉记录…</p>}
        {error && <p>{error.message}</p>}
        {page && page.items.length === 0 && !loading && !error && (
          <p>当前筛选下暂无申诉记录。</p>
        )}
      </div>

      {page && page.items.length > 0 && (
        <ol className="community-own-list community-appeals-list">
          {page.items.map(item => {
            const open = item.state === 'submitted' || item.state === 'under_review';
            const expired = open && isAppealDeadlineExpired(item.deadlineAt, Date.now() + 0)
              ? Date.parse(item.deadlineAt) <= Date.now()
              : false;
            const terminalNote = terminalSummary(item);
            return (
              <li key={item.appealId}>
                <article
                  className={`community-own-post community-appeal-card community-appeal-${item.state}`}
                  data-appeal-id={item.appealId}
                  data-appeal-state={item.state}
                >
                  <header>
                    <span>{APPEAL_STATE_LABELS[item.state]}</span>
                    <span>{DECISION_LABELS[item.decisionKind]}</span>
                  </header>
                  <p className="community-own-performance">
                    目标：{targetLabel(item)} · 公演：{item.performanceId} · 决定版本 v{item.decisionContentRevision}/s{item.decisionStateRevision}
                  </p>
                  <p className="community-own-performance">
                    理由：{APPEAL_REASON_LABELS[item.reason]}
                  </p>
                  <p className="community-post-body">{item.explanation}</p>
                  {terminalNote && <p className="community-appeal-terminal" role="status">{terminalNote}</p>}
                  {expired && <p className="community-appeal-expired">申诉窗口已过截止时间。</p>}
                  {item.resolutionNote && (
                    <section aria-label="裁决说明">
                      <h5>裁决说明</h5>
                      <p className="community-post-body">{item.resolutionNote}</p>
                    </section>
                  )}
                  <footer>
                    <time dateTime={item.createdAt}>
                      提交于 {dateFormatter.format(new Date(item.createdAt))}
                    </time>
                    <button
                      type="button"
                      disabled={detailLoading && selectedId === item.appealId}
                      onClick={() => onSelectDetail(item.appealId)}
                    >
                      {selectedId === item.appealId && detailLoading ? '正在读取详情…' : '查看详情'}
                    </button>
                  </footer>
                </article>
              </li>
            );
          })}
        </ol>
      )}

      {page?.nextCursor && (
        <button type="button" disabled={loading} onClick={onLoadMore}>
          {loadingMore ? '正在加载更多申诉…' : '加载更多申诉记录'}
        </button>
      )}

      {selectedId && (
        <section className="community-appeal-detail" aria-label="申诉案件详情" aria-busy={detailLoading}>
          <header>
            <h5>申诉详情 · {selectedId}</h5>
            <button type="button" onClick={onCloseDetail}>关闭详情</button>
          </header>
          {detailLoading && <p role="status">正在读取案件详情…</p>}
          {detailError && <p role="alert">{detailError.message}</p>}
          {detail && detail.appealId === selectedId && (
            <dl className="community-appeal-detail-fields">
              <dt>当前状态</dt>
              <dd>{APPEAL_STATE_LABELS[detail.state]}</dd>
              <dt>申诉目标</dt>
        <dd>{targetLabel(detail)}（笔记：{detail.postId} · 公演：{detail.performanceId}）</dd>
              <dt>原决定类型</dt>
              <dd>{DECISION_LABELS[detail.decisionKind]}（内容 v{detail.decisionContentRevision} · 状态 v{detail.decisionStateRevision}）</dd>
              <dt>申诉理由</dt>
              <dd>{APPEAL_REASON_LABELS[detail.reason]}</dd>
              <dt>申诉说明</dt>
              <dd>{detail.explanation}</dd>
              <dt>截止时间</dt>
              <dd>{dateFormatter.format(new Date(detail.deadlineAt))}</dd>
              {detail.decidedAt && (
                <>
                  <dt>裁决时间</dt>
                  <dd>{dateFormatter.format(new Date(detail.decidedAt))}</dd>
                </>
              )}
              {detail.resolutionNote && (
                <>
                  <dt>裁决说明</dt>
                  <dd>{detail.resolutionNote}</dd>
                </>
              )}
            </dl>
          )}
        </section>
      )}
    </section>
  );
}

export interface OwnAppealsWorkspaceProps {
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  active: boolean;
  refreshToken: number;
}

export function OwnAppealsWorkspace({
  port,
  snapshot,
  active,
  refreshToken,
}: OwnAppealsWorkspaceProps) {
  const authorId = snapshot.author?.id ?? '';
  const authenticated = snapshot.isAuthenticated && snapshot.status === 'ready' && snapshot.author !== null;
  const [filter, setFilter] = useState<AppealCaseState | null>(null);
  const [page, setPage] = useState<OwnAppealPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OwnAppealDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<Error | null>(null);
  const listController = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);

  const loadList = useCallback(async (more: boolean, nextFilter: AppealCaseState | null) => {
    if (!authenticated) return;
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    const cursor = more ? page?.nextCursor ?? null : null;
    if (more && !cursor) return;
    setLoading(true);
    setLoadingMore(more);
    setError(null);
    try {
      const received = await listOwnAppeals(port, {
        expectedAuthorId: authorId,
        expectedEpoch: snapshot.epoch,
        state: nextFilter,
        cursor,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setPage(prev => (more && prev ? { ...received, items: [...prev.items, ...received.items] } : received));
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(mapAppealError(caught));
    } finally {
      if (listController.current === controller) {
        listController.current = null;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [authenticated, authorId, page?.nextCursor, port, snapshot.epoch]);

  useEffect(() => {
    if (!active || !authenticated) return;
    void loadList(false, filter);
    return () => {
      listController.current?.abort();
      detailController.current?.abort();
    };
  }, [active, authenticated, authorId, snapshot.epoch, filter, refreshToken]);

  const handleSelectDetail = useCallback(async (appealId: string) => {
    if (!authenticated) return;
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setSelectedId(appealId);
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const received = await getOwnAppealDetail(port, appealId, {
        expectedAuthorId: authorId,
        expectedEpoch: snapshot.epoch,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setDetail(received);
    } catch (caught) {
      if (controller.signal.aborted) return;
      setDetailError(mapAppealError(caught));
    } finally {
      if (detailController.current === controller) {
        detailController.current = null;
        setDetailLoading(false);
      }
    }
  }, [authenticated, authorId, port, snapshot.epoch]);

  if (!authenticated) {
    return (
      <section className="community-own-appeals" aria-labelledby="community-own-appeals-title">
        <h4 id="community-own-appeals-title">我的申诉记录</h4>
        <div role="status"><p>当前账号状态已变化，请重新连接账号后查看申诉记录。</p></div>
      </section>
    );
  }

  return (
    <OwnAppealsWorkspaceView
      page={page}
      filter={filter}
      loading={loading}
      loadingMore={loadingMore}
      error={error}
      selectedId={selectedId}
      detail={detail}
      detailLoading={detailLoading}
      detailError={detailError}
      onFilterChange={next => {
        setSelectedId(null);
        setDetail(null);
        setDetailError(null);
        setFilter(next);
      }}
      onRefresh={() => { void loadList(false, filter); }}
      onLoadMore={() => { if (!loading) void loadList(true, filter); }}
      onSelectDetail={appealId => { void handleSelectDetail(appealId); }}
      onCloseDetail={() => {
        detailController.current?.abort();
        setSelectedId(null);
        setDetail(null);
        setDetailError(null);
      }}
    />
  );
}
