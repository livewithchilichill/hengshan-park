# @lwcc/hengshan-park-console move notes

Copied from `project-60/dashboard/src` without deleting the dashboard copies.
`AdminApiError`, `canAccess`, `readCapabilities`, and `continuityHeaders` are read from `consoleHost()` in `src/host-ports.ts`.
Dashboard module types come from `@lwcc/console-sdk`. Contract imports are unchanged.

## Left in the dashboard

These files were not copied. The package does not import them.

- `project-60/dashboard/src/api.ts`
- `project-60/dashboard/src/authorization.ts`
- `project-60/dashboard/src/session.ts`
- `project-60/dashboard/src/modules/control/runtime.ts`

`performancePolicies` and `moderationPolicies` load `PerformancePoliciesModuleView` and `ModerationPoliciesModuleView`. Those views render `PolicyWorkspace` and `GlobalPolicyWorkspace`, which mount `ControlCommandPanel`. Both modules still declare `site-policy-command`.

`src/modules/moderation/view.tsx` was copied without the recovery panel. It still renders `ReviewWorkspace`. It does not mount `ControlCommandPanel`, and the moderation runtime does not call `sharedControlRuntime`.

## Local replacements

- `src/host-ports.ts` — `consoleHost()` seam, plus the injected session methods (`verifyForCommand`, `check`, `getSnapshot`, `subscribe`) that transports already call. The session implementation stays in the dashboard.
- `src/admin-parse.ts` — `abortable`, `object`, and the moderation/policy response parsers. They throw `consoleHost().AdminApiError` and call the existing contract parsers. `api.ts` itself was not copied.
- `src/motion-actions.ts` — `motion:policy:update` and `motion:credit:grant`.
- `src/site-policy-runtime.ts` — package-local memoization for the two policy modules. It does not import `modules/control/runtime.ts`. Its `WeakMap` is not the dashboard map used by users/audit.
- `src/control-controller.ts`, `src/control-transport.ts`, `src/control-domain.ts`, `src/ControlCommandPanel.tsx`, and `src/control.css` — policy command controller and its step-up panel.
- `src/private-command-transport.ts` and `src/console-settings-transport.ts` — copied because the site transports (and the named settings transport) call them. Other dashboard modules still import the originals.

## Public exports

`hengshanSiteModules`: `performancePolicies`, `moderation`, `moderationPolicies`, `reports`, `commentModeration`, `appeals`, `mediaOps`, `motionQuota`.

`lwccContext`: the `lwcc` context and its eight slots, typed in this package.
