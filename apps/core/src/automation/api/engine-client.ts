import type { Context } from 'hono';
import { CrmHttpError } from '../../crm/api/core';
import type { CrmResult } from '../../crm/ops';
import type { Engine } from '../../do/engine';
import type { Env } from '../../env';
import { getAuth, getTenant, type AppEnv } from '../../middleware';
import type { AutomationOpInput, AutomationOpName, AutomationOpOutput } from '../ops';

export function engineStub(env: Env, tenantId: string): DurableObjectStub<Engine> {
  return env.ENGINE.get(env.ENGINE.idFromName(tenantId));
}

export async function callEngine<K extends AutomationOpName>(
  c: Context<AppEnv>,
  op: K,
  input: AutomationOpInput<K>,
): Promise<AutomationOpOutput<K>> {
  const tenantId = getTenant(c).tenant.id;
  const result = (await engineStub(c.env, tenantId).automation(
    tenantId,
    op,
    { userId: getAuth(c).user.id, interactive: getAuth(c).kind === 'session' },
    input,
  )) as CrmResult<AutomationOpOutput<K>>;
  if (!result.ok) throw new CrmHttpError(result.error);
  return result.value;
}
