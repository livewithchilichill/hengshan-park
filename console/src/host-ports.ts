import type { AdminCapability, AdminIdentity } from '@lwcc/contracts/v2';
import { consoleHost } from '@lwcc/console-sdk';
import type {
  ConsoleAdminClient,
  ConsoleApiError,
  ConsoleApiErrorClass,
  ConsoleCommandContext,
  ConsoleHost,
} from '@lwcc/console-sdk';

// 注册表创建前由 dashboard 调用 configureConsoleHost。这里的类、能力表与连续性头
// 都在调用点读取宿主，避免在模块求值时绑定另一份 AdminApiError。
export type AdminApiError = ConsoleApiError;
export type AdminClient = ConsoleAdminClient;
export type CommandSessionContext = ConsoleCommandContext;

export type AdminSessionSnapshot =
  | { status: 'loading'; identity: null; error: null; epoch: number }
  | { status: 'ready'; identity: AdminIdentity; error: null; epoch: number }
  | { status: 'login' | 'forbidden' | 'unavailable'; identity: null; error: AdminApiError; epoch: number };

// 注入的会话比 ConsoleAdminSession 宽：站点 transport 会调用 verifyForCommand / check。
// 实现仍在 dashboard 的 session；本包只描述调用面，不复制 session.ts。
export interface AdminSession {
  readContext(): Promise<CommandSessionContext>;
  verifyForCommand(signal?: AbortSignal): Promise<CommandSessionContext>;
  invalidate(error: AdminApiError): void;
  getSnapshot(): AdminSessionSnapshot;
  subscribe(listener: () => void): () => void;
  check(): Promise<AdminIdentity>;
}

interface AdminApiErrorConstructor {
  new (
    statusCode: number,
    code: string,
    message: string,
    requestId?: string | null,
    detailCode?: string,
  ): AdminApiError;
  prototype: AdminApiError;
}

export const AdminApiError = new Proxy(function AdminApiError() {}, {
  construct(_target, args: ConstructorParameters<ConsoleApiErrorClass>) {
    return new (consoleHost().AdminApiError)(...args);
  },
  get(target, property, receiver) {
    if (property === Symbol.hasInstance) {
      return (value: unknown) => value instanceof consoleHost().AdminApiError;
    }
    if (property === 'prototype') return consoleHost().AdminApiError.prototype;
    return Reflect.get(target, property, receiver);
  },
}) as unknown as AdminApiErrorConstructor;

export function canAccess(
  value: unknown,
  resource: string | undefined,
  action: string,
  target?: unknown,
  modules?: Parameters<ConsoleHost['canAccess']>[4],
): boolean {
  return consoleHost().canAccess(value, resource, action, target, modules);
}

export function continuityHeaders(context: CommandSessionContext): Record<string, string> {
  return consoleHost().continuityHeaders(context);
}

export const readCapabilities: { readonly [id: string]: readonly AdminCapability[] } = new Proxy(
  Object.create(null) as { readonly [id: string]: readonly AdminCapability[] },
  {
    get(_target, property) {
      if (typeof property !== 'string') return undefined;
      const values = consoleHost().readCapabilities[property];
      if (values === undefined) throw new Error(`Console host has no read capabilities for ${property}.`);
      return values as readonly AdminCapability[];
    },
  },
);
