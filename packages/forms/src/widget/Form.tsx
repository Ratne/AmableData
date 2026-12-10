import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FORM_FILES_CONTENT_TYPE, isFileList } from '../constants';
import type { PublicFormConfig, SubmitPayloadInput, SubmitResult } from '../schema';
import type { WidgetStrings } from '../strings';
import { splitSteps, validateSubmission, visibleFieldKeys, type FieldErrorCode } from '../validate';
import { collectMeta, collectTracking, initialValues } from './capture';
import { FieldRow, type FieldFormContext } from './fields';
import { FileControl } from './file-control';
import { mountTurnstile, type TurnstileHandle } from './turnstile';

export interface FormProps {
  config: PublicFormConfig;
  strings: WidgetStrings;
  /** Origin serving the widget and the submit endpoint. */
  apiBase: string;
  /** Host element (attribution facts such as the landing page id). */
  host: Element;
  /** Builder preview: no network, submit only validates. */
  preview: boolean;
}

interface ErrorBody {
  error?: string;
  details?: Array<{ path?: string; message?: string }>;
}

/** Submit with files and upload progress (fetch cannot report it). */
function sendWithFiles(
  url: string,
  body: Blob,
  onProgress: (percent: number) => void,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('content-type', FORM_FILES_CONTENT_TYPE);
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded * 100) / e.total)));
    };
    xhr.onload = () => {
      let parsed: unknown = {};
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        // Non-JSON answer: handled as a generic error by the caller.
      }
      resolve({ status: xhr.status, body: parsed });
    };
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(body);
  });
}

/** Body of a submit with files (see `FORM_FILES_CONTENT_TYPE`); the browser reads the files lazily. */
function filesBody(payload: SubmitPayloadInput, files: ReadonlyArray<readonly [string, File]>): Blob {
  const header = new TextEncoder().encode(
    JSON.stringify({ payload, files: files.map(([field, file]) => ({ field, name: file.name, size: file.size })) }),
  );
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length);
  return new Blob([length, header, ...files.map(([, file]) => file)]);
}

function isFieldErrorCode(code: string, strings: WidgetStrings): code is FieldErrorCode {
  return Object.hasOwn(strings.fieldErrors, code);
}

export function Form({ config, strings, apiBase, host, preview }: FormProps) {
  const steps = useMemo(() => splitSteps(config.fields), [config.fields]);
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    initialValues(config.fields, location.search, config.visitor_country),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState('');
  const [stepIndex, setStepIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const mountedAt = useRef(Date.now());
  const hpRef = useRef<HTMLInputElement>(null);
  const turnstileBox = useRef<HTMLDivElement>(null);
  const turnstile = useRef<TurnstileHandle | null>(null);
  const rootRef = useRef<HTMLFormElement>(null);

  const lastStep = stepIndex >= steps.length - 1;
  const visible = visibleFieldKeys(config.fields, values);
  const step = steps[Math.min(stepIndex, steps.length - 1)] ?? { title: '', fields: [] };

  useEffect(() => {
    collectTracking();
  }, []);

  useEffect(() => {
    if (preview || !lastStep || config.turnstile_site_key === null || turnstileBox.current === null) {
      return undefined;
    }
    const handle = mountTurnstile(turnstileBox.current, config.turnstile_site_key);
    turnstile.current = handle;
    return () => {
      handle.remove();
      turnstile.current = null;
    };
  }, [preview, lastStep, config.turnstile_site_key]);

  const setValue = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  /** Several fields at once (an address suggestion fills its sibling fields). */
  const patchValues = (next: Record<string, unknown>) => {
    setValues((prev) => ({ ...prev, ...next }));
    setErrors((prev) => {
      const out = { ...prev };
      for (const key of Object.keys(next)) delete out[key];
      return out;
    });
  };

  const fieldForm: FieldFormContext = { config, apiBase, preview, values, patch: patchValues, FileControl };

  const localizedErrors = (codes: Record<string, string>, keys?: Set<string>) => {
    const out: Record<string, string> = {};
    for (const [key, code] of Object.entries(codes)) {
      if (keys !== undefined && !keys.has(key)) continue;
      out[key] = isFieldErrorCode(code, strings) ? strings.fieldErrors[code] : strings.fieldErrors.invalid_value;
    }
    return out;
  };

  const focusFirstError = () => {
    window.setTimeout(() => {
      const el = rootRef.current?.querySelector<HTMLElement>('[data-af-invalid] input, [data-af-invalid] textarea, [data-af-invalid] select, [data-af-invalid] button');
      el?.focus();
    }, 30);
  };

  /** Errors of the given fields only (the current step). */
  const check = (keys: Set<string>): boolean => {
    const result = validateSubmission(config, values);
    if (result.ok) return true;
    const stepErrors = localizedErrors(result.errors, keys);
    setErrors(stepErrors);
    if (Object.keys(stepErrors).length > 0) {
      focusFirstError();
      return false;
    }
    return true;
  };

  const goNext = () => {
    setAlert('');
    if (!check(new Set(step.fields.map((f) => f.key)))) return;
    setStepIndex((i) => Math.min(i + 1, steps.length - 1));
  };

  const onSubmit = async (event: Event) => {
    event.preventDefault();
    if (submitting) return;
    if (!lastStep) {
      goNext();
      return;
    }
    setAlert('');
    const result = validateSubmission(config, values);
    if (!result.ok) {
      const all = localizedErrors(result.errors);
      setErrors(all);
      const firstStep = steps.findIndex((s) => s.fields.some((f) => f.key in all));
      if (firstStep >= 0 && firstStep !== stepIndex) setStepIndex(firstStep);
      setAlert(strings.fixErrors);
      focusFirstError();
      return;
    }
    if (preview) {
      setDone(config.settings.success_message || strings.success);
      return;
    }
    // Files travel after the JSON payload in one body; the server rebuilds their values.
    const jsonValues: SubmitPayloadInput['values'] = {};
    const files: Array<[string, File]> = [];
    for (const [key, value] of Object.entries(result.values)) {
      if (!isFileList(value)) {
        jsonValues[key] = value;
        continue;
      }
      const raw = values[key];
      if (Array.isArray(raw)) for (const file of raw) if (file instanceof File) files.push([key, file]);
    }
    const payload: SubmitPayloadInput = {
      values: jsonValues,
      tracking: collectTracking(),
      meta: collectMeta(host),
      hp: hpRef.current?.value ?? '',
      elapsed_ms: Math.min(Date.now() - mountedAt.current, 86_400_000),
      turnstile_token: turnstile.current?.token() ?? '',
    };
    setSubmitting(true);
    try {
      const url = `${apiBase}/f/${encodeURIComponent(config.tenant)}/${encodeURIComponent(config.id)}`;
      let status: number;
      let body: Partial<SubmitResult> & ErrorBody;
      if (files.length === 0) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
          credentials: 'omit',
        });
        status = response.status;
        body = (await response.json().catch(() => ({}))) as Partial<SubmitResult> & ErrorBody;
      } else {
        setProgress(0);
        const answer = await sendWithFiles(url, filesBody(payload, files), setProgress);
        status = answer.status;
        body = (answer.body ?? {}) as Partial<SubmitResult> & ErrorBody;
      }
      if (status < 200 || status >= 300 || body.ok !== true) {
        turnstile.current?.reset();
        if (body.error === 'validation_failed' && body.details !== undefined) {
          const codes: Record<string, string> = {};
          for (const detail of body.details) {
            if (detail.path !== undefined) codes[detail.path] = detail.message ?? 'invalid_value';
          }
          setErrors(localizedErrors(codes));
          setAlert(strings.fixErrors);
        } else if (body.error === 'turnstile_failed') {
          setAlert(strings.turnstileFailed);
        } else if (body.error === 'domain_not_allowed') {
          setAlert(strings.domainNotAllowed);
        } else if (status === 404) {
          setAlert(strings.notFound);
        } else {
          setAlert(strings.genericError);
        }
        return;
      }
      // The page embedding the form (e.g. a quiz) hears the submission and may take over the redirect.
      const proceed = host.dispatchEvent(
        new CustomEvent('amable-form:submitted', {
          bubbles: true,
          composed: true,
          cancelable: true,
          detail: { form_id: config.id, submission_id: body.submission_id ?? '' },
        }),
      );
      if (proceed && body.success_mode === 'redirect' && body.redirect_url) {
        window.location.assign(body.redirect_url);
        return;
      }
      setDone(body.success_message || config.settings.success_message || strings.success);
    } catch {
      setAlert(strings.networkError);
    } finally {
      setSubmitting(false);
      setProgress(null);
    }
  };

  if (done !== null) {
    return (
      <div class="af-root">
        <div class="af-success" role="status">
          {done}
        </div>
      </div>
    );
  }

  return (
    <div class="af-root">
      <form ref={rootRef} class="af-form" onSubmit={(e) => void onSubmit(e)} noValidate>
        {preview ? <div class="af-notice">{strings.previewNotice}</div> : null}
        {steps.length > 1 ? (
          <div class="af-progress">
            {strings.step.replace('{n}', String(stepIndex + 1)).replace('{total}', String(steps.length))}
          </div>
        ) : null}
        {step.title ? <div class="af-step-title">{step.title}</div> : null}
        {step.fields.map((field) =>
          visible.has(field.key) ? (
            <FieldRow
              key={field.id}
              field={field}
              value={values[field.key]}
              error={errors[field.key]}
              strings={strings}
              onChange={(value) => setValue(field.key, value)}
              form={fieldForm}
            />
          ) : null,
        )}
        {lastStep && config.turnstile_site_key !== null && !preview ? (
          <div class="af-turnstile" ref={turnstileBox} />
        ) : null}
        {/* Meaningless name: "company_website" was filled by browser autofill. */}
        <input
          ref={hpRef}
          type="text"
          class="af-hp"
          tabIndex={-1}
          autoComplete="off"
          name="af_hp_x"
          aria-hidden="true"
        />
        {alert ? (
          <div class="af-alert" role="alert">
            {alert}
          </div>
        ) : null}
        <div class="af-actions">
          {stepIndex > 0 ? (
            <button
              type="button"
              class="af-button af-secondary"
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            >
              {config.settings.back_label || strings.back}
            </button>
          ) : null}
          <button type="submit" class="af-button" disabled={submitting}>
            {submitting
              ? progress !== null
                ? strings.uploading.replace('{percent}', String(progress))
                : strings.submitting
              : lastStep
                ? config.settings.submit_label || strings.submit
                : config.settings.next_label || strings.next}
          </button>
        </div>
      </form>
    </div>
  );
}
