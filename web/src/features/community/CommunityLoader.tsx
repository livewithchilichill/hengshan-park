import { useEffect, useState } from 'react';
import type { ComponentProps } from 'react';
import type { CommunityPanel } from './CommunityPanel';
import { CommunityPlaceholder } from './CommunityPlaceholder';

export function CommunityLoader(props: ComponentProps<typeof CommunityPanel>) {
  const [Panel, setPanel] = useState<typeof CommunityPanel | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void import('./CommunityPanel').then(
      (module) => { if (!cancelled) setPanel(() => module.CommunityPanel); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [attempt]);

  if (Panel) return <Panel {...props} />;
  return <CommunityPlaceholder active={props.active} surface={props.surface} headingRef={props.headingRef}
    failed={failed} onRetry={() => setAttempt((value) => value + 1)} />;
}
