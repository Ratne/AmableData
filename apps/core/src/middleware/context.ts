import type { ApiKeyKind } from '@amable/auth';
import type { Permission, Role } from '@amable/core';
import type { AuthServices } from '../auth/services';
import type { Env } from '../env';

interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly locale: string;
  readonly theme: string;
  readonly lastTenantId: string | null;
}

interface AuthSession {
  /** Public id (device list); never the token or its hash. */
  readonly publicId: string;
  /** Internal: hash of the session token (row key). */
  readonly hash: string;
  readonly stepUpAt: number | null;
}

interface AuthApiKey {
  readonly id: string;
  readonly name: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly createdBy: string;
  readonly kind: ApiKeyKind;
  readonly policy: string | null;
  readonly expiresAt: number | null;
}

/** A marketplace app acting through its install's access token. */
export interface AuthApp {
  readonly installId: string;
  readonly appId: string;
  readonly appName: string;
  readonly source: 'catalog' | 'private';
  readonly tenantId: string;
  /** Granted scopes; empty while the app only cleans up after an uninstall. */
  readonly scopes: readonly string[];
  readonly apiVersion: string;
  /** Uninstalled, inside the cleanup window: only its own data is reachable. */
  readonly cleanup: boolean;
}

export type AuthContext =
  | {
      readonly kind: 'session';
      readonly user: AuthUser;
      readonly session: AuthSession;
      readonly apiKey: null;
      readonly app?: undefined;
    }
  | {
      readonly kind: 'api_key';
      readonly user: AuthUser;
      readonly session: null;
      readonly apiKey: AuthApiKey;
      readonly app?: undefined;
    }
  | {
      readonly kind: 'app';
      readonly user: AuthUser;
      readonly session: null;
      readonly apiKey: null;
      readonly app: AuthApp;
    };

export interface TenantContext {
  readonly tenant: { readonly id: string; readonly slug: string; readonly name: string };
  readonly mcpDisabledAt: number | null;
  /** Role of the user (for API keys: of the key's creator). */
  readonly role: Role;
  /** Sales feature flag for the bound tenant, read from its TenantDb. */
  readonly salesWorkspaceEnabled: boolean;
  /** Effective permissions (for API keys: scopes ∩ creator role). */
  readonly permissions: ReadonlySet<Permission>;
  can(permission: Permission): boolean;
}

/** Hono environment of the core worker. Use `new Hono<AppEnv>()` for every router. */
export type AppEnv = {
  Bindings: Env;
  Variables: {
    schemaVersion: number;
    requestId: string;
    services: AuthServices;
    mcpDispatch?: true;
    suppressOutbound?: true;
    idempotentResponseEncryption?: 'read' | 'read_write';
    auth: AuthContext | undefined;
    tenant: TenantContext | undefined;
  };
};
