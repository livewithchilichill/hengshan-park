import { useEffect, useRef, useState } from 'react';
import type { FeedScope } from '@lwcc/contracts';
import type { CommunitySessionPort } from '../lib/community-session-v2';
import { CommunityPlaceholder } from '../features/community/CommunityPlaceholder';
import { CommunityLoader } from '../features/community/CommunityLoader';
import { DockEscapeProvider } from '../features/community/dock-escape';
import { restoreDockFocus } from '../features/community/focus';
import '../features/community/community.css';

interface TerminalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: FeedScope;
  scopeLabel?: string | null;
  scopeCityId?: string | null;
  scopeCityLabel?: string | null;
  onScopeChange: (scope: FeedScope) => void;
  communityOpenRequest?: number;
  feedClient?: Pick<typeof import('../features/community/client').communityClient, 'feed'>;
  commentsClient?: import('../features/community/comments-client').CommentsClient;
  sessionPort?: CommunitySessionPort;
}

export function Terminal({ open, onOpenChange, scope, scopeLabel, scopeCityId, scopeCityLabel, onScopeChange,
  communityOpenRequest = 0, feedClient, commentsClient, sessionPort }: TerminalProps) {
  const [hasOpened, setHasOpened] = useState(open);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => { if (open) setHasOpened(true); }, [open]);

  useEffect(() => {
    let frame = 0;
    if (open) {
      if (!wasOpenRef.current) previousFocusRef.current = document.activeElement === document.body ? null : document.activeElement;
      frame = window.requestAnimationFrame(() => {
        headingRef.current?.focus({ preventScroll: true });
      });
    } else if (wasOpenRef.current) restoreDockFocus(previousFocusRef.current, launcherRef.current);
    wasOpenRef.current = open;
    return () => window.cancelAnimationFrame(frame);
  }, [open, communityOpenRequest]);

  return <DockEscapeProvider open={open} onClose={() => onOpenChange(false)} panelRef={dockRef}>
    <section ref={dockRef} className={`terminal-dock community-dock${open ? ' is-open' : ''}`} aria-label="现地笔记">
      <div className="terminal-frame">
        <button ref={launcherRef} className="terminal-launcher" type="button" onClick={() => onOpenChange(!open)} aria-expanded={open}
          aria-controls="live-terminal-panel" aria-label={open ? '收起现地笔记' : '打开现地笔记'}>
          <span className="traffic-lights" aria-hidden="true"><span className="traffic-light is-red" /><span className="traffic-light is-yellow" /><span className="traffic-light is-green" /></span>
          <span className="terminal-window-title">chilichill / 现地笔记</span>
          <span className="terminal-launcher-hint">{open ? 'ESC' : '打开现地笔记'}</span>
        </button>
        <div id="live-terminal-panel" className="terminal-panel" aria-hidden={!open} inert={!open}>
          {open || hasOpened ? <CommunityLoader active={open}
            scope={scope} scopeLabel={scopeLabel} scopeCityId={scopeCityId} scopeCityLabel={scopeCityLabel}
            onScopeChange={onScopeChange} headingRef={headingRef} feedClient={feedClient} commentsClient={commentsClient}
            sessionPort={sessionPort} />
            : <CommunityPlaceholder active={false} headingRef={headingRef} />}
        </div>
      </div>
    </section>
  </DockEscapeProvider>;
}

export default Terminal;
