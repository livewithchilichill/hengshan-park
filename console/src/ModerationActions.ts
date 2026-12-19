import { createElement } from 'react';
import type { AdminIdentity, ModerationItem } from '@lwcc/contracts/v2';
import { canAccess } from './host-ports.ts';


const actions = { approve: '批准该修订', reject: '驳回该修订', flag: '标记有害内容', hide: '隐藏公开内容', restore: '恢复公开' };
export type ReviewAction = keyof typeof actions;

export function ModerationActions({ identity, item, onAction, busy = false }: {
  identity: AdminIdentity; item: ModerationItem; onAction?: (action: ReviewAction) => void; busy?: boolean;
}) {
  return createElement('div', { className: 'actions' }, Object.entries(actions).map(([action, label]) =>
    canAccess(identity, 'moderation', action, item)
      ? createElement('button', { key: action, className: 'button', type: 'button', disabled: !onAction || busy,
        onClick: () => { if (!busy && onAction && canAccess(identity, 'moderation', action, item)) onAction(action as ReviewAction); },
        'aria-describedby': onAction ? undefined : 'approval-disabled', 'data-admin-action': action }, label)
      : null));
}
