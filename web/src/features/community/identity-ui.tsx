// S6 Passport SSO-only identity UI: main-site community dock only exposes
// direct Passport SSO login entry and signed-in Passport account settings link.
// All OAuth providers, password/WebAuthn login, and account binding management
// live exclusively in Passport (passport.livewith.cc).
import type { FeedScope } from '@lwcc/contracts';
import { passportLoginHrefForScope, passportSettingsHref } from '../../lib/passport-link';

export function PassportSsoEntry({ passportHref, passportScope }: {
  passportHref?: string | null;
  passportScope?: FeedScope;
}) {
  const resolvedPassportHref = passportHref === undefined ? passportLoginHrefForScope(passportScope) : passportHref;
  return <section className="identity-passport-sso" aria-label="Passport 统一登录">
    {resolvedPassportHref
      ? <a className="identity-passport-entry" href={resolvedPassportHref}>使用 Passport 统一登录</a>
      : <p role="status">Passport 统一登录入口尚未配置，暂时无法登录。</p>}
  </section>;
}

export function PassportAccountSection({ passportHref = passportSettingsHref }: { passportHref?: string | null }) {
  return <section className="identity-bindings passport-account-section" aria-labelledby="passport-account-title">
    <h4 id="passport-account-title">账户与登录设置</h4>
    <p>昵称与头像、密码与通行密钥、关联平台等账户管理统一在 Passport 进行，本站不再重复提供。</p>
    {passportHref
      ? <a className="identity-passport-entry" href={passportHref}>账户与登录设置 → Passport</a>
      : <p role="status">Passport 入口尚未配置，账户与登录设置暂不可用。</p>}
  </section>;
}
