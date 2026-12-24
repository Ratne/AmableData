import type { z } from 'zod';
import type {
  AutomationDestinationWrite,
  AutomationJson,
  RuntimePreviewInput,
  libraryRefSchema,
  runtimeAdoptSchema,
  runtimeLibraryToggleSchema,
  runtimeReconcileSchema,
  runtimeSettingsPatchSchema,
} from '@amable/api-types';
import type { SecretBox } from '@amable/auth/security';
import { ZodError } from 'zod';
import type { SqlDb } from '../../crm/db/sql';
import { CrmError } from '../../crm/errors';
import type { CrmResult } from '../../crm/ops';
import type { Env } from '../../env';
import type { AutomationEngine } from '../engine';
import { adoptHeader, reconcileCall, runtimeHolds, runtimeInventory } from './inventory';
import { scheduleLibrary, toggleLibrary } from './libraries';
import { runtimeCatalog, changeRuntimeSettings, saveDestination } from './policy';
import { approveHttpRestore, pendingHttpRestore } from './restore';
import type { TenantJavaScript } from './service';

export type RuntimeCommand =
  | { op: 'catalog' }
  | { op: 'settings'; data: z.infer<typeof runtimeSettingsPatchSchema> }
  | { op: 'destination'; id: string; data: AutomationDestinationWrite }
  | { op: 'library'; data: z.infer<typeof libraryRefSchema> }
  | { op: 'toggle'; data: z.infer<typeof runtimeLibraryToggleSchema> }
  | {
      op: 'preview';
      author: string;
      data: RuntimePreviewInput;
      contact: Record<string, AutomationJson>;
    }
  | { op: 'inventory' | 'holds'; page: number; limit: number }
  | { op: 'adopt'; data: z.infer<typeof runtimeAdoptSchema> }
  | { op: 'reconcile'; data: z.infer<typeof runtimeReconcileSchema> }
  | { op: 'restore'; tag: string };

export async function executeRuntimeCommand(
  db: SqlDb,
  env: Env,
  tenant: string,
  runtime: TenantJavaScript,
  engine: AutomationEngine,
  getBox: () => Promise<SecretBox | null>,
  cmd: RuntimeCommand,
): Promise<CrmResult<unknown>> {
  try {
    let value: unknown;
    switch (cmd.op) {
      case 'catalog':
        return { ok: true, value: runtimeCatalog(db, runtime.capabilities) };
      case 'settings':
        value = changeRuntimeSettings(db, cmd.data, runtime.capabilities);
        break;
      case 'destination':
        value = await saveDestination(db, tenant, cmd.id, cmd.data, await getBox());
        break;
      case 'library':
        value = await scheduleLibrary(db, env, tenant, cmd.data);
        break;
      case 'toggle':
        value = toggleLibrary(db, cmd.data, cmd.data.enabled);
        break;
      case 'preview':
        return { ok: true, value: await runtime.preview(cmd.author, cmd.data, cmd.contact) };
      case 'inventory':
        return { ok: true, value: runtimeInventory(db, cmd.page, cmd.limit) };
      case 'holds':
        return {
          ok: true,
          value: {
            ...runtimeHolds(db, cmd.page, cmd.limit),
            restore_review: await pendingHttpRestore(env.FILES, tenant),
          },
        };
      case 'adopt':
        value = await adoptHeader(db, tenant, await getBox(), cmd.data);
        break;
      case 'reconcile':
        value = await reconcileCall(
          db,
          tenant,
          await getBox(),
          cmd.data,
          (key) => engine.resumeReconciledCall(key),
          (key) => engine.cancelReconciledPosition(key),
          env.FILES,
        );
        break;
      case 'restore':
        await approveHttpRestore(env.FILES, tenant, cmd.tag);
        value = { approved: true };
        break;
    }
    engine.recheckAutomationPolicy();
    await engine.arm();
    return { ok: true, value };
  } catch (error) {
    if (error instanceof CrmError) return { ok: false, error: error.toShape() };
    if (error instanceof ZodError)
      return {
        ok: false,
        error: new CrmError('validation_failed', 'Invalid automation settings.').toShape(),
      };
    throw error;
  }
}
