import { useEffect, useRef, useState } from 'react';
import type { OwnPost, PerformancePolicy, PostWriteIntent, PostWriteReceipt } from '@lwcc/contracts';
import { authClient } from '../../lib/auth';
import { CommunityError, communityClient } from './client';
import { CoverOptionGroups } from './CoverOptionGroups';
import { createPostWriter, postingPolicyMessage, writeStatusMessage } from './post-write';
import type { CoverSpecDraft, CoverTemplate } from './cover-spec';
import {
  COVER_SUBTITLE_MAX_LENGTH, COVER_TEMPLATES,
  COVER_TITLE_MAX_LENGTH, POST_BODY_MAX_LENGTH, createCoverSpecDraft, validateCoverForPost, validatePostBody, coverPreviewSeed as sharedCoverPreviewSeed,
} from './cover-spec';

const templateNames: Record<CoverTemplate, string> = {
  'moon-note': '弯月便签',
  'moon-orbit': '轨道回声',
  'tour-ticket': '巡演票根',
};

function characterCount(value: string | null) { return value === null ? 0 : Array.from(value).length; }

export function coverPreviewSeed(performanceId: string): string {
  return sharedCoverPreviewSeed(performanceId);
}

function CoverPreview({ cover }: { cover: CoverSpecDraft }) {
  return <div className={`community-cover community-cover-editor-preview is-${cover.palette} is-template-${cover.template} align-${cover.align}`}
    data-aspect={cover.aspect} aria-hidden="true">
    <span className="community-cover-motif" />
    <span className="community-cover-label">LIVE WITH CHILICHILL</span>
    <div className="community-cover-copy">
      <p className="community-cover-title">{cover.title || '这一晚，值得记住。'}</p>
      {cover.subtitle && <p className="community-cover-subtitle">{cover.subtitle}</p>}
    </div>
    <span className="community-cover-foot">LIVE NOTE · {String(cover.seed.length).padStart(2, '0')}</span>
  </div>;
}

export interface CoverComposerServices {
  policy: typeof communityClient.policy;
  createCommunityPost: typeof authClient.createCommunityPost;
  updateCommunityPost: typeof authClient.updateCommunityPost;
}
const defaultServices: CoverComposerServices = {
  policy: communityClient.policy,
  createCommunityPost: authClient.createCommunityPost,
  updateCommunityPost: authClient.updateCommunityPost,
};

export interface CoverComposerProps {
  performanceId: string;
  performanceLabel: string;
  authenticated: boolean;
  identityLoading: boolean;
  identityError: string | null;
  displayName: string | null;
  userId: string | null;
  accountUrl: string;
  onClose: () => void;
  initialDraft?: OwnPost;
  onSaved?: (receipt: PostWriteReceipt) => void;
  services?: CoverComposerServices;
}

export function CoverComposer({ performanceId, performanceLabel, authenticated, identityLoading, identityError, displayName, userId,
  accountUrl, onClose, initialDraft, onSaved, services = defaultServices }: CoverComposerProps) {
  const [body, setBody] = useState(initialDraft?.body ?? '');
  const [cover, setCover] = useState(() => initialDraft?.cover ?? createCoverSpecDraft(coverPreviewSeed(performanceId)));
  const [validationError, setValidationError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(initialDraft?.status === 'pending_review');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [policy, setPolicy] = useState<PerformancePolicy | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const writerRef = useRef<ReturnType<typeof createPostWriter> | null>(null);
  if (!writerRef.current) writerRef.current = createPostWriter({
    create: (command, idempotencyKey) => services.createCommunityPost(command, {
      expectedUserId: userId ?? '', idempotencyKey, signal: controllerRef.current?.signal,
    }),
    update: (postId, command, idempotencyKey) => services.updateCommunityPost(postId, command, {
      expectedUserId: userId ?? '', idempotencyKey, signal: controllerRef.current?.signal,
    }),
  }, initialDraft ?? null);
  const bodyCount = characterCount(body);
  const titleCount = characterCount(cover.title);
  const subtitleCount = characterCount(cover.subtitle);
  const policyBlock = policy ? postingPolicyMessage(policy) : policyError || '正在读取这场公演的投稿政策。';

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => { controller.abort(); };
  }, []);
  useEffect(() => {
    if (!authenticated || !userId) return;
    const controller = new AbortController();
    setPolicy(null); setPolicyError(null);
    void services.policy(performanceId, controller.signal).then((value) => { if (!controller.signal.aborted) setPolicy(value); })
      .catch((error) => { if (!controller.signal.aborted) setPolicyError(error instanceof CommunityError ? error.displayMessage : '公演政策读取失败，请重试。'); });
    return () => { controller.abort(); };
  }, [authenticated, userId, performanceId, policyAttempt, services]);

  function updateCover(update: Partial<CoverSpecDraft>) {
    setCover((current) => ({ ...current, ...update }));
    setValidationError(null);
    setNotice(null);
  }

  async function save(intent: PostWriteIntent) {
    if (busy || pending || !userId || !authenticated) return;
    try {
      const validCover = validateCoverForPost(cover);
      const validBody = validatePostBody(body);
      setValidationError(null);
      setRequestId(undefined);
      setBusy(true); setNotice('正在确认公演政策并保存，请等待服务端回执。');
      const signal = controllerRef.current?.signal;
      const currentPolicy = await services.policy(performanceId, signal);
      if (signal?.aborted) return;
      setPolicy(currentPolicy); setPolicyError(null);
      const block = postingPolicyMessage(currentPolicy);
      if (block) throw new CommunityError(block, 'forbidden');
      const receipt = await writerRef.current!.write({ performanceId, body: validBody, cover: validCover,
        attachmentIds: [], expectedPolicyRevision: currentPolicy.revision, intent });
      if (signal?.aborted) return;
      setPending(receipt.status === 'pending_review');
      setUnconfirmed(false);
      setNotice(writeStatusMessage(intent, receipt));
      onSaved?.(receipt);
    } catch (error) {
      if (controllerRef.current?.signal.aborted) return;
      setNotice(null);
      setUnconfirmed(writerRef.current!.unconfirmed);
      setValidationError(error instanceof Error ? error.message : '保存失败，请检查正文和封面内容。');
      if (error instanceof CommunityError) setRequestId(error.requestId);
    } finally { if (!controllerRef.current?.signal.aborted) setBusy(false); }
  }

  async function confirmPreviousSave() {
    if (busy || !unconfirmed) return;
    const intent = writerRef.current!.pendingIntent;
    if (!intent) return;
    const signal = controllerRef.current?.signal;
    setBusy(true); setValidationError(null); setRequestId(undefined);
    setNotice('正在确认上次保存结果，原正文、政策版本和操作标识保持不变。');
    try {
      const receipt = await writerRef.current!.retry();
      if (signal?.aborted) return;
      setUnconfirmed(false); setPending(receipt.status === 'pending_review');
      setNotice(writeStatusMessage(intent, receipt)); onSaved?.(receipt);
    } catch (error) {
      if (signal?.aborted) return;
      setNotice(null); setUnconfirmed(writerRef.current!.unconfirmed);
      setValidationError(error instanceof Error ? error.message : '上次保存结果仍待确认，请重试。');
      if (error instanceof CommunityError) setRequestId(error.requestId);
    } finally { if (!signal?.aborted) setBusy(false); }
  }

  return <section className="community-composer" aria-labelledby="community-composer-title">
    <header className="community-composer-heading">
      <div>
        <span className="community-eyebrow">A NOTE FOR THIS LIVE</span>
        <h3 id="community-composer-title">写下这场公演</h3>
        <p>{performanceLabel} · 文字与封面属于同一条笔记。图片和视频上传稍后开放。</p>
      </div>
      <button type="button" className="community-composer-close" onClick={onClose}>收起编辑器</button>
    </header>

    {!authenticated ? <section className="community-composer-gate" aria-labelledby="community-composer-login-title">
      <h4 id="community-composer-login-title">先连接你的账号</h4>
      <p>{identityLoading ? '正在确认当前账号状态。' : identityError || '登录后可继续准备属于自己的笔记。'}</p>
      <a href={accountUrl}>查看我的内容</a>
    </section> : <>
      <div className="community-composer-identity" role="status">当前账号：{displayName || '已登录'} <span>正文与封面可复制</span></div>
      <form className="community-cover-form" onSubmit={(event) => { event.preventDefault(); void save('submit_for_review'); }}>
        <fieldset className="community-composer-controls" disabled={busy || pending || unconfirmed}>
        <div className="community-cover-editor-grid">
          <div className="community-cover-fields">
            <fieldset className="community-choice-field">
              <legend>封面模板</legend>
              <div className="community-choice-row" role="group" aria-label="封面模板">
                {COVER_TEMPLATES.map((template) => <button key={template} type="button" aria-pressed={cover.template === template}
                  className={cover.template === template ? 'is-selected' : ''}
                  onClick={() => updateCover({ template })}>{templateNames[template]}</button>)}
              </div>
            </fieldset>

            <label className="community-composer-field">
              <span>封面短句 <small>{titleCount}/{COVER_TITLE_MAX_LENGTH}</small></span>
              <input value={cover.title} maxLength={COVER_TITLE_MAX_LENGTH * 2} autoComplete="off" placeholder="例如：最后一首歌之后"
                onChange={(event) => updateCover({ title: event.target.value })} aria-describedby="community-cover-title-help" />
              <small id="community-cover-title-help">封面保留为真实文字，不会生成图片。</small>
            </label>

            <label className="community-composer-field">
              <span>副文案 <small>{subtitleCount}/{COVER_SUBTITLE_MAX_LENGTH}</small></span>
              <input value={cover.subtitle ?? ''} maxLength={COVER_SUBTITLE_MAX_LENGTH * 2} autoComplete="off" placeholder="可留空"
                onChange={(event) => updateCover({ subtitle: event.target.value })} />
            </label>

            <label className="community-composer-field">
              <span>附文 <small>{bodyCount}/{POST_BODY_MAX_LENGTH}</small></span>
              <textarea value={body} maxLength={POST_BODY_MAX_LENGTH * 2} rows={5} placeholder="写下你想留给这场公演的话…"
                onChange={(event) => { setBody(event.target.value); setValidationError(null); setNotice(null); }} />
            </label>

            <CoverOptionGroups
              cover={cover}
              disabled={busy || pending || unconfirmed}
              onChange={updateCover}
            />
          </div>

          <aside className="community-cover-preview" aria-label="封面实时预览">
            <span>实时预览 · {templateNames[cover.template]}</span>
            <CoverPreview cover={cover} />
            <small>预览中的文字与上方编辑框一致，可选择复制。</small>
          </aside>
        </div>
        </fieldset>

        <div className="community-composer-status" role={validationError ? 'alert' : 'status'} aria-live="polite">
          {validationError || notice || (pending ? '此版本正在审核，保持只读。' : policyBlock || '保存草稿仅本人可见；送交审核后，当前版本保持只读。')}
          {unconfirmed && <p>上次操作结果尚待确认。请确认原命令结果后再修改或提交新内容。</p>}
          {requestId && <small>请求编号：{requestId}</small>}
        </div>
        <div className="community-composer-actions">
          {policyError && <button type="button" className="community-composer-secondary" disabled={busy} onClick={() => setPolicyAttempt((value) => value + 1)}>重试读取政策</button>}
          <button type="button" className="community-composer-secondary" onClick={onClose}>取消</button>
          {unconfirmed && <button type="button" disabled={busy} onClick={() => { void confirmPreviousSave(); }}>确认上次保存结果</button>}
          <button type="button" disabled={busy || pending || unconfirmed || !!policyBlock || !userId} onClick={() => { void save('save_draft'); }}>{busy ? '正在保存…' : '保存草稿'}</button>
          <button type="submit" disabled={busy || pending || unconfirmed || !!policyBlock || !userId}>送交审核</button>
        </div>
      </form>
    </>}
  </section>;
}
