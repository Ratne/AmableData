/**
 * Panel over the whole page for a checkout or a video of a gallery. The
 * content stays in the document (not in the shadow root): the other scripts
 * find it there. Not a modal `<dialog>`: the bank check of a card opens its
 * own window on the page and would end up behind it.
 */
const CSS = `:host{position:fixed!important;inset:0!important;z-index:2147483000!important;display:block!important}
.back{position:absolute;inset:0;background:rgba(8,9,14,.72)}
.panel{position:absolute;inset:0;overflow:auto;display:grid;place-items:center;padding:56px 16px 24px;box-sizing:border-box}
.box{width:100%;max-width:var(--w);box-sizing:border-box}
.box.card{background:#fff;color:#111827;border-radius:14px;padding:24px;box-shadow:0 24px 80px rgba(0,0,0,.4)}
button{position:fixed;top:12px;right:12px;width:44px;height:44px;border:0;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;cursor:pointer;display:grid;place-items:center}
button:hover{background:rgba(255,255,255,.28)}button:focus-visible{outline:3px solid #fff;outline-offset:2px}
svg{width:20px;height:20px}`;

/** Panels open now, the last one on top: a checkout opens over the video of a gallery. */
const stack: Array<() => void> = [];
let overflow = '';

/** The element with the focus, also inside a widget. */
function focusedElement(): Element | null {
  let found = document.activeElement;
  while (found?.shadowRoot?.activeElement) found = found.shadowRoot.activeElement;
  return found;
}

export function openDialog(
  content: HTMLElement,
  options: { label: string; close: string; width: string; card: boolean; onClose: () => void },
): () => void {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS}</style><div class="back"></div><div class="panel" role="dialog" aria-modal="true" tabindex="-1"><div class="box"><slot></slot></div></div><button type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button>`;
  const panel = root.querySelector<HTMLElement>('.panel');
  const box = root.querySelector<HTMLElement>('.box');
  const button = root.querySelector('button');
  host.style.setProperty('--w', options.width);
  panel?.setAttribute('aria-label', options.label);
  box?.classList.toggle('card', options.card);
  button?.setAttribute('aria-label', options.close);
  host.appendChild(content);
  const focused = focusedElement();
  // Not what is added later: the bank check of a card.
  const behind = [...document.body.children].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && !el.inert,
  );
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    document.removeEventListener('keydown', onKey);
    stack.splice(stack.indexOf(close), 1);
    if (stack.length === 0) document.documentElement.style.overflow = overflow;
    options.onClose();
    host.remove();
    for (const el of behind) el.inert = false;
    if (focused instanceof HTMLElement) focused.focus();
  };
  const onKey = (event: KeyboardEvent) => {
    // One key closes one panel.
    if (event.key !== 'Escape' || stack[stack.length - 1] !== close) return;
    event.stopImmediatePropagation();
    close();
  };
  document.addEventListener('keydown', onKey);
  button?.addEventListener('click', close);
  // Around the box only: a click inside it arrives with the content as its target.
  panel?.addEventListener('click', (event) => {
    if (event.target === panel) close();
  });
  if (stack.length === 0) ({ overflow } = document.documentElement.style);
  stack.push(close);
  document.documentElement.style.overflow = 'hidden';
  for (const el of behind) el.inert = true;
  document.body.appendChild(host);
  button?.focus();
  return close;
}
