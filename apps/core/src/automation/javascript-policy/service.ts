import {
  isAutomationJson,
  type AutomationJson,
  type RuntimePreviewInput,
  type StepOf,
} from '@amable/api-types';
import type { SecretBox } from '@amable/auth/security';
import { first, type SqlDb } from '../../crm/db/sql';
import { CrmError, invalid } from '../../crm/errors';
import type { Env } from '../../env';
import { AutomationDataError, checkedOutput } from '../execution-data';
import { runAutomationJavaScript, ScriptError } from '../javascript-runtime';
import type { AutomationExecution, GatewayRequest } from '../ports';
import { StepFailure } from '../steps';
import { AutomationPolicyHold } from './errors';
import { publicResolver } from './dns';
import { executeGatewayCall } from './gateway';
import { assertLibraries, loadLibraries } from './libraries';
import { authorizedDestination, getDestinationRow, reserveUsage, runtimeSettings } from './policy';
import { checkHttpRestore } from './restore';

type JsStep = StepOf<'javascript'>;
type InputData = Record<string, AutomationJson>;
type LiveExecution = AutomationExecution & { step: JsStep; inputData: InputData };

export class TenantJavaScript {
  private active = 0;
  constructor(
    private readonly db: SqlDb,
    private readonly env: Env,
    private readonly tenant: string,
    private readonly box: () => Promise<SecretBox | null>,
  ) {}
  get capabilities() {
    return {
      available: !!(this.env.AUTOMATION_JS && this.env.AUTH_ENCRYPTION_KEY),
      builder_available: !!this.env.AUTOMATION_PACKAGES,
    };
  }
  private checkStep(step: JsStep) {
    const settings = runtimeSettings(this.db, this.capabilities);
    if (!settings.enabled || !settings.enforce_http || !settings.available)
      throw new AutomationPolicyHold('policy');
    assertLibraries(this.db, step.libraries ?? []);
    if ((step.destination_ids ?? []).some((id) => !getDestinationRow(this.db, id)?.enabled))
      throw new AutomationPolicyHold('policy');
    return settings;
  }
  private async slot<T>(step: JsStep, author: string | null, work: () => Promise<T>) {
    const settings = this.checkStep(step);
    if (this.active >= 2) throw new AutomationPolicyHold('capacity');
    const now = Date.now();
    this.db.transaction(() => {
      if (author) reserveUsage(this.db, 'preview:' + author, 10, 60000, now);
      reserveUsage(this.db, 'runs', settings.daily_limit, 86400000, now);
    });
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
    }
  }
  private async deps() {
    return {
      db: this.db,
      writeBucket: this.env.FILES,
      resolver: publicResolver(),
      box: await this.box(),
      now: Date.now,
      fetchFn: (url: string, init: RequestInit) => fetch(url, init),
      checkRestore: () => checkHttpRestore(this.env.FILES, this.tenant),
    };
  }
  async http(meta: AutomationExecution, request: GatewayRequest) {
    return executeGatewayCall(await this.deps(), meta, request, {
      source: 'http',
      ordinal: 0,
      ...(meta.destinationId ? { allowed: [meta.destinationId] } : {}),
      ...(meta.timeoutMs ? { timeoutMs: meta.timeoutMs } : {}),
    });
  }
  async run(meta: LiveExecution) {
    return this.slot(meta.step, null, async () => {
      await meta.assertOutbound();
      const deps = await this.deps();
      await deps.checkRestore();
      const step = meta.step;
      const libraries = await loadLibraries(
        this.db,
        this.env.FILES,
        this.tenant,
        step.libraries ?? [],
      );
      const assertOutbound = async () => {
        await meta.assertOutbound();
        this.checkStep(step);
      };
      await assertOutbound();
      try {
        const result = await runAutomationJavaScript(
          this.env.AUTOMATION_JS!,
          this.tenant,
          { code: step.code, inputData: meta.inputData, now: meta.now, libraries },
          (req, ordinal, signal) =>
            executeGatewayCall(deps, { ...meta, assertOutbound }, req, {
              source: 'javascript',
              ordinal: ordinal - 1,
              allowed: step.destination_ids ?? [],
              signal,
            }),
        );
        await assertOutbound();
        const skipped = first(
          this.db,
          "SELECT 1 FROM eng_http_calls WHERE execution_key=? AND is_write=1 AND ordinal>=? AND (dispatched=1 OR state IN ('sending','unknown','diverged'))",
          meta.key,
          result.requests,
        );
        if (skipped) {
          this.db.run(
            "UPDATE eng_http_calls SET state='diverged' WHERE execution_key=? AND ordinal>=? AND is_write=1 AND (state='done' OR (state='retryable' AND dispatched=1))",
            meta.key,
            result.requests,
          );
          throw new AutomationPolicyHold('reconciliation');
        }
        return { output: checkedOutput(result.output, step.outputs) };
      } catch (error) {
        // The guest deadline can win while a transport callback is still unwinding.
        // Fence the outstanding claim before parking so late I/O cannot hide the operation.
        this.db.run(
          "UPDATE eng_http_calls SET state='unknown',claim=? WHERE execution_key=? AND is_write=1 AND state='sending'",
          crypto.randomUUID(),
          meta.key,
        );
        if (
          first(
            this.db,
            "SELECT 1 FROM eng_http_calls WHERE execution_key=? AND is_write=1 AND state IN ('sending','unknown','diverged')",
            meta.key,
          )
        )
          throw new AutomationPolicyHold('reconciliation');
        if (error instanceof ScriptError) throw new StepFailure(error.code, true);
        throw error;
      }
    });
  }
  async preview(author: string, raw: RuntimePreviewInput, contact: InputData) {
    try {
      return await this.slot(raw.step, author, async () => {
        const start = Date.now(),
          now = raw.now ? Date.parse(raw.now) : start;
        const inputData: InputData = Object.create(null);
        for (const [alias, source] of Object.entries(raw.step.inputs)) {
          const manual = Object.hasOwn(raw.inputData, alias) ? raw.inputData[alias] : undefined;
          const value =
            source.type === 'literal'
              ? source.value
              : source.type === 'clock'
                ? new Date(now).toISOString()
                : source.type === 'contact' && raw.contact_id
                  ? contact[source.field]
                  : manual !== undefined
                    ? manual
                    : source.type === 'output' || source.type === 'event'
                      ? source.fallback
                      : undefined;
          if (!isAutomationJson(value))
            throw invalid('inputData.' + alias, 'Provide a sample value for this input.');
          inputData[alias] = value;
        }
        const libraries = await loadLibraries(
          this.db,
          this.env.FILES,
          this.tenant,
          raw.step.libraries ?? [],
        );
        this.checkStep(raw.step);
        const result = await runAutomationJavaScript(
          this.env.AUTOMATION_JS!,
          this.tenant,
          { code: raw.step.code, inputData, now, libraries, preview: true },
          async (req) => {
            this.checkStep(raw.step);
            if (
              !authorizedDestination(
                this.db,
                req.url,
                req.method,
                raw.step.destination_ids ?? [],
              ) ||
              Object.keys(req.headers).some(
                (key) => !['accept', 'content-type'].includes(key.toLowerCase()),
              )
            )
              throw invalid('fixtures', 'This request is outside the authorized destination.');
            const f = raw.fixtures?.find((f) => f.url === req.url && f.method === req.method);
            if (!f) throw invalid('fixtures', 'Add a sample response for this request.');
            return {
              status: f.status,
              body: f.body,
              ...(f.content_type ? { headers: { 'content-type': f.content_type } } : {}),
            };
          },
        );
        this.checkStep(raw.step);
        return {
          ...result,
          output: checkedOutput(result.output, raw.step.outputs),
          elapsed_ms: Date.now() - start,
        };
      });
    } catch (error) {
      if (error instanceof ScriptError)
        throw invalid(
          'code',
          error.previewDetail ? error.code + ' ' + error.previewDetail : error.code,
        );
      if (error instanceof AutomationDataError) throw invalid('outputs', error.message);
      if (error instanceof AutomationPolicyHold)
        throw new CrmError(
          'conflict',
          error.reason === 'capacity'
            ? 'Preview quota reached.'
            : 'The JavaScript runtime or a selected permission is unavailable.',
        );
      throw error;
    }
  }
}
