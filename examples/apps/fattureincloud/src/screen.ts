import { createAppBridge } from '@amable/app-bridge';
import type { Company, Catalog } from './catalog';
import type { Settings } from './config';
import rates from './rates.json';
import { translate, type Label } from './text';

const bridge = createAppBridge();
const root = document.querySelector('main')!;
const status = document.querySelector('#status')!;
const query = new URLSearchParams(location.search);
const language = (locale: string) => locale.toLowerCase().split(/[-_]/)[0] ?? 'en';
let locale = language(query.get('locale') ?? 'en');
const t = (key: Label) => translate(locale, key);
const tabs = ['connection', 'payments', 'taxes', 'documents'] as const;
let tab: (typeof tabs)[number] = 'connection';
type State = {
  company?: Company;
  revision?: string;
  catalog?: Catalog;
  settings?: Settings;
  error?: Label;
  companies?: Company[];
};
let state: State = {};
let draft: Settings;
let busy = false;
let dirty = false;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
function button(text: string, click: () => void, style = '') {
  const b = el('button', text);
  b.type = 'button';
  b.onclick = click;
  b.className = style;
  return b;
}
function link(text: string, url: string) {
  const a = el('a', text);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function label(title: string, control: HTMLElement) {
  const l = el('label', title);
  l.append(control);
  return l;
}
function options(
  items: { id: number | string; name: string }[],
  selected?: number | string | null,
  placeholder = t('missing'),
) {
  const s = el('select');
  s.add(new Option(placeholder, ''));
  for (const item of items) s.add(new Option(item.name, String(item.id)));
  if (selected != null) {
    s.value = String(selected);
    if (s.selectedIndex < 0) {
      s.add(new Option(t('removed'), String(selected)));
      s.value = String(selected);
    }
  }
  return s;
}
const buttons = (...children: HTMLElement[]) => {
  const box = el('div');
  box.className = 'buttons';
  box.append(...children);
  return box;
};

function feedback(key?: Label, error = false) {
  status.className = error ? 'bad' : '';
  status.textContent = key ? t(key) : '';
  if (key && error) bridge.toast(t(key), 'error');
}
async function request(action?: Record<string, unknown>, choose?: (items: Company[]) => void) {
  if (busy) return;
  busy = true;
  root.inert = true;
  root.setAttribute('aria-busy', 'true');
  feedback('pending');
  try {
    const res = await fetch('../api/settings', {
      method: action ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + (await bridge.sessionToken()),
        'content-type': 'application/json',
      },
      body: JSON.stringify(action),
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    const result = (await res.json()) as State;
    if (!res.ok) {
      feedback(res.status === 401 ? 'forbidden' : (result.error ?? 'storage'), true);
      return;
    }
    feedback();
    if (result.companies && choose) {
      root.inert = false;
      choose(result.companies);
      return;
    }
    state = result;
    if (!state.catalog) tab = 'connection';
    if (state.settings) draft = structuredClone(state.settings);
    dirty = false;
    render();
    if (state.error) feedback(state.error, true);
    else if (action) {
      bridge.toast(t('saved'), 'success');
      feedback('saved');
    }
  } catch {
    feedback('storage', true);
  } finally {
    busy = false;
    root.inert = false;
    root.removeAttribute('aria-busy');
  }
}
function confirmDisconnect() {
  const dialog = el('dialog');
  dialog.append(
    el('h2', t('confirm')),
    buttons(
      button(t('cancel'), () => dialog.close()),
      button(
        t('remove'),
        () => {
          dialog.close();
          void request({ action: 'disconnect', revision: state.revision });
        },
        'danger',
      ),
    ),
  );
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
function saveSettings() {
  if (Object.values(draft.payments).some((p) => p.account === -1 || !p.code)) {
    feedback('incomplete', true);
    return;
  }
  void request({ action: 'save', revision: state.revision, settings: draft });
}
function connection(panel: HTMLElement) {
  panel.append(el('p', t('intro')));
  if (state.company) {
    panel.append(el('strong', [state.company.name, state.company.vat].filter(Boolean).join(' · ')));
    if (state.catalog?.plan) panel.append(el('p', t('plan') + ' · ' + state.catalog.plan));
  }
  panel.append(
    el('p', t('guide')),
    link(
      t('docs'),
      'https://developers.fattureincloud.it/docs/authentication/manual-authentication/',
    ),
  );
  const token = el('input');
  token.type = 'password';
  token.autocomplete = 'off';
  token.maxLength = 2048;
  const result = el('div');
  result.className = 'choices';
  token.oninput = () => result.replaceChildren();
  const verify = button(
    t('verify'),
    () => {
      if (!token.value.trim()) {
        feedback('invalid', true);
        token.focus();
        return;
      }
      result.replaceChildren();
      void request({ action: 'verify', token: token.value }, (companies) => {
        const company = options(
          companies.map((c) => ({ id: c.id, name: [c.name, c.vat].filter(Boolean).join(' · ') })),
          null,
          t('choose'),
        );
        const confirm = button(
          t(state.company ? 'replace' : 'connect'),
          () => {
            if (company.value === '') return;
            void request({
              action: 'connect',
              company: Number(company.value),
              token: token.value,
              revision: state.revision ?? null,
            });
          },
          'primary',
        );
        confirm.disabled = true;
        company.onchange = () => {
          confirm.disabled =
            company.value === '' || (!!state.company && state.company.id !== Number(company.value));
          feedback(company.value && confirm.disabled ? 'company' : undefined, confirm.disabled);
        };
        result.replaceChildren(label(t('choose'), company), buttons(confirm));
        company.focus();
        if (!companies.length) feedback('permission', true);
      });
    },
    'primary',
  );
  panel.append(label(t('manual'), token), buttons(verify), result);
  if (state.company) {
    const reload = button(t('reload'), () => void request());
    reload.disabled = dirty;
    verify.disabled = dirty;
    panel.append(buttons(reload, button(t('remove'), confirmDisconnect, 'danger')));
    if (dirty) panel.append(button(t('save'), saveSettings, 'primary'));
  }
}
function payments(panel: HTMLElement, c: Catalog) {
  panel.append(el('p', t('paymentHint')));
  const codes = Array.from({ length: 23 }, (_, i) => {
    const code = 'MP' + String(i + 1).padStart(2, '0');
    return { id: code, name: code };
  });
  for (const key of [
    'card',
    'bank_transfer',
    'paypal',
    'cash',
    'check',
    'direct_debit',
    'other',
  ] as const) {
    const line = el('fieldset'),
      current = draft.payments[key];
    const method = options(c.methods, current?.method),
      account = options(c.accounts, current?.account === -1 ? null : current?.account),
      code = options(codes, current?.code || null);
    const update = () => {
      if (!method.value) {
        delete draft.payments[key];
        account.value = code.value = '';
      } else
        draft.payments[key] = {
          method: Number(method.value),
          account: account.value ? Number(account.value) : -1,
          code: code.value,
        };
      account.disabled = code.disabled = !method.value;
    };
    method.onchange = () => {
      const m = c.methods.find((x) => x.id === Number(method.value));
      code.value = m?.code ?? '';
      account.value = String(m?.account ?? '');
      update();
    };
    account.onchange = code.onchange = update;
    account.disabled = code.disabled = !method.value;
    line.append(
      el('legend'),
      label(t('method'), method),
      label(t('account'), account),
      label(t('code'), code),
    );
    line.firstElementChild!.textContent = t(key);
    panel.append(line);
  }
}
function taxes(panel: HTMLElement, c: Catalog) {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const rows = c.countries.map(({ id, name }) => {
    const [standard, ...reduced] = rates[id as keyof typeof rates] ?? [];
    return {
      id,
      name: names.of(id) ?? name,
      rate: standard === undefined ? null : Number(standard),
      reduced:
        reduced.length === 0
          ? '–'
          : [...new Set(reduced.flatMap((s) => String(s).split(' / ')).filter((s) => s !== '-'))]
              .map((s) => Number(s.replace(',', '.')).toLocaleString(locale) + '%')
              .join(' / '),
    };
  });
  rows.unshift(
    { id: 'EU_B2B', name: t('eu'), rate: 0, reduced: '–' },
    { id: 'EXTRA_B2B', name: t('nonEu'), rate: 0, reduced: '–' },
  );
  const scroll = el('div');
  scroll.className = 'scroll';
  const table = el('table'),
    head = table.createTHead().insertRow();
  for (const k of ['country', 'rate', 'reduced', 'tax'] as const) head.append(el('th', t(k)));
  const body = table.createTBody();
  for (const { id, name, rate, reduced } of rows) {
    const row = body.insertRow();
    row.append(el('th', name));
    const value = row.insertCell();
    value.textContent = rate === null ? t('configurable') : rate.toLocaleString(locale) + '%';
    value.dataset.title = t('rate');
    const other = row.insertCell();
    other.textContent = reduced;
    other.dataset.title = t('reduced');
    const vat = options(
      c.vats
        .filter((v) => (rate === null ? !['EU_B2B', 'EXTRA_B2B'].includes(id) : v.rate === rate))
        .map((v) => ({
          id: v.id,
          name: [v.description, v.nature].filter(Boolean).join(' · ') || String(v.id),
        })),
      draft.vat[id],
    );
    vat.setAttribute('aria-label', name + ' · ' + t('tax'));
    vat.onchange = () => {
      if (vat.value === '') delete draft.vat[id];
      else draft.vat[id] = Number(vat.value);
    };
    row.insertCell().append(vat);
  }
  scroll.append(table);
  const foreignRulesConfirmed = el('input');
  foreignRulesConfirmed.type = 'checkbox';
  foreignRulesConfirmed.checked = draft.foreignRulesConfirmed;
  foreignRulesConfirmed.onchange = () => {
    draft.foreignRulesConfirmed = foreignRulesConfirmed.checked;
  };
  panel.append(
    el('p', t('taxHint')),
    link(
      t('euSource'),
      'https://europa.eu/youreurope/business/finance-and-tax/vat/vat-rules-rates/index_en.htm',
    ),
    scroll,
    label(t('foreignRulesConfirmed'), foreignRulesConfirmed),
    el('p', t('foreignRulesHint')),
  );
  const sample = options(rows, 'IT');
  const output = el('output');
  sample.options[0]!.disabled = true;
  const preview = () => {
    const sampleRow = rows.find((r) => r.id === sample.value)!;
    const rate =
      sampleRow.rate ?? c.vats.find((vat) => vat.id === draft.vat[sampleRow.id])?.rate ?? 0;
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
    const net = Math.round((12200 * 10000) / (10000 + Math.round(rate * 100)));
    output.textContent =
      t('example') +
      ' ' +
      format.format(122) +
      ' · ' +
      t('net') +
      ' ' +
      format.format(net / 100) +
      ' · ' +
      rate.toLocaleString(locale) +
      '% ' +
      format.format((12200 - net) / 100);
  };
  sample.onchange = (event) => {
    event.stopPropagation();
    preview();
  };
  preview();
  panel.append(label(t('example') + ' · 122 €', sample), output);
}
function render() {
  document.documentElement.lang = locale;
  const header = el('header'),
    nav = el('nav'),
    panel = el('section');
  header.append(el('h1', 'fattureincloud'));
  if (state.company) header.append(el('span', state.company.name));
  for (const id of tabs) {
    const b = button(t(id), () => {
      if (tab === id) return;
      tab = id;
      feedback();
      render();
    });
    b.disabled = !state.catalog && id !== 'connection';
    b.setAttribute('aria-pressed', String(tab === id));
    nav.append(b);
  }
  panel.append(el('h2', t(tab)));
  if (tab === 'connection' || !state.catalog) connection(panel);
  else {
    const c = state.catalog;
    if (tab === 'payments') payments(panel, c);
    if (tab === 'taxes') taxes(panel, c);
    if (tab === 'documents') {
      const select = options(c.templates, draft.template, t('default'));
      select.onchange = () => {
        draft.template = select.value === '' ? null : Number(select.value);
      };
      const timezone = el('input');
      timezone.type = 'text';
      timezone.autocomplete = 'off';
      timezone.maxLength = 64;
      timezone.spellcheck = false;
      timezone.value = draft.issuerTimezone;
      timezone.onchange = () => {
        draft.issuerTimezone = timezone.value.trim();
      };
      const autoSend = el('input');
      autoSend.type = 'checkbox';
      autoSend.checked = draft.autoSendSdi;
      autoSend.disabled = c.eInvoice !== true;
      autoSend.onchange = () => {
        draft.autoSendSdi = autoSend.checked;
      };
      panel.append(
        label(t('template'), select),
        label(t('issuerTimezone'), timezone),
        el('p', t('issuerTimezoneHint')),
        label(t('autoSend'), autoSend),
        el('p', c.eInvoice === true ? t('autoSendHint') : t('disabled')),
      );
    }
    const footer = el('footer');
    const save = button(t('save'), saveSettings, 'primary');
    save.disabled = !dirty;
    panel.onchange = () => {
      dirty = true;
      save.disabled = false;
    };
    footer.append(save);
    panel.append(footer);
  }
  root.replaceChildren(header, nav, panel);
}
document.body.classList.toggle('dark', query.get('theme') === 'dark');
bridge.autoResize();
bridge.onContext((ctx) => {
  document.body.classList.toggle('dark', ctx.theme === 'dark');
  const languageCode = language(ctx.locale);
  if (languageCode !== locale) {
    locale = languageCode;
    render();
  }
});
render();
void request();
