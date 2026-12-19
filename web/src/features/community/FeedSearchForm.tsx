import { useRef } from 'react';
import type { ReactNode } from 'react';
import { FEED_SEARCH_MAX_LENGTH } from '@lwcc/contracts';
import { shouldBlockSearchEnter } from './query';

export function FeedSearchForm({ draft, error, scopeLabel, scopeDescriptionId, onDraftChange, onCompositionChange, onSubmit, onClear, actions, clearAvailable }: {
  draft: string;
  error: string | null;
  scopeLabel?: string;
  scopeDescriptionId?: string;
  onDraftChange: (value: string) => void;
  onCompositionChange?: (composing: boolean) => void;
  onSubmit: () => void;
  onClear: () => void;
  actions?: ReactNode;
  clearAvailable?: boolean;
}) {
  const composingRef = useRef(false);
  const canClear = clearAvailable ?? draft.length > 0;
  const description = [scopeLabel && (scopeDescriptionId ?? 'community-search-scope'), error && 'community-search-error'].filter(Boolean).join(' ');
  return <div className="community-search-area">
    <div className="community-search-bar">
      <form className="community-search" role="search" aria-label="搜索笔记" data-community-search-form
        onSubmit={(event) => { event.preventDefault(); if (!composingRef.current) onSubmit(); }}>
        <label className="sr-only" htmlFor="community-feed-search">{scopeLabel ? '搜索笔记' : '搜索全站笔记'}</label>
        {scopeLabel && !scopeDescriptionId && <span id="community-search-scope" className="sr-only">范围：{scopeLabel}</span>}
        <div className="community-search-row">
          <svg className="community-search-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 4.5 4.5" /></svg>
          <input id="community-feed-search" data-community-action="search" type="search" value={draft}
            placeholder={scopeLabel ? '搜索笔记' : '搜索全站'} enterKeyHint="search"
            maxLength={FEED_SEARCH_MAX_LENGTH * 2} autoComplete="off" aria-invalid={!!error}
            aria-describedby={description || undefined}
            onChange={(event) => onDraftChange(event.target.value)}
            onCompositionStart={() => { composingRef.current = true; onCompositionChange?.(true); }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              onCompositionChange?.(false);
              onDraftChange(event.currentTarget.value);
            }}
            onBlur={(event) => {
              if (!composingRef.current) return;
              composingRef.current = false;
              onCompositionChange?.(false);
              onDraftChange(event.currentTarget.value);
            }}
            onKeyDown={(event) => { if (shouldBlockSearchEnter(event.nativeEvent, composingRef.current)) event.preventDefault(); }} />
          {canClear
            ? <button className="community-search-clear" type="button" onClick={onClear} aria-label="清空搜索" title="清空搜索">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m8 8 8 8m0-8-8 8" /></svg><span className="sr-only">清空</span>
            </button>
            : null}
          <button className="community-search-submit" type="submit" aria-label="搜索" title="搜索">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5" /></svg><span className="sr-only">搜索</span>
          </button>
        </div>
      </form>
      {actions && <div className="community-search-actions">{actions}</div>}
    </div>
    {error && <p id="community-search-error" className="community-search-error" role="alert">{error}</p>}
  </div>;
}
