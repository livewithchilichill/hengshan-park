import type { RefObject } from 'react';
import { MorphBlob } from './NoteFeedback';

export function CommunityPlaceholder({ active, surface = 'drawer', headingRef, failed = false, onRetry }: {
  active: boolean;
  surface?: 'drawer' | 'standalone';
  headingRef: RefObject<HTMLHeadingElement | null>;
  failed?: boolean;
  onRetry?: () => void;
}) {
  const message = failed ? '笔记加载失败' : '正在打开笔记…';
  return <div id="community-reading-panel"
    className={`community-content${surface === 'standalone' ? ' community-content--standalone' : ''}`}
    inert={!active} aria-hidden={!active}>
    <div className="community-viewport">
      <div className={`community-feed-feedback ${failed ? 'community-unavailable' : 'is-loading'}`}>
        {active && <MorphBlob kind={failed ? 'error' : 'loading'} label={message} />}
        <div role="status"><h2 ref={headingRef} tabIndex={-1}>{message}</h2></div>
        {failed && <button type="button" onClick={onRetry}>重试加载</button>}
      </div>
    </div>
  </div>;
}
