import type { VideoReadyConfig } from '@amable/api-types';

const PLAY_SIZE = { small: 60, medium: 84, large: 112 } as const;

/** Styles of one player: the look of its settings as variables, then the fixed rules. */
export function playerStyles({ definition, width, height }: VideoReadyConfig): string {
  const { appearance } = definition;
  const vars = [
    `--brand:${appearance.primary}`,
    `--on-brand:${appearance.on_primary}`,
    `--bar:${appearance.bar}`,
    `--controls:${appearance.controls}`,
    `--radius:${String(appearance.radius)}px`,
    `--play:${String(PLAY_SIZE[appearance.play_size])}px`,
    `--ratio:${String(width)}/${String(height)}`,
    `--veil:${appearance.overlay === 'dark' ? 'rgba(6,7,12,.5)' : 'rgba(255,255,255,.55)'}`,
    // A vertical video never gets taller than the window.
    `--widest:${width < height ? `calc(88vh*${String(width)}/${String(height)})` : 'none'}`,
  ];
  return `:host{${vars.join(';')}}${RULES}`;
}

/** Before the settings are known, and for the messages instead of the video. */
export const NOTICE_STYLES = () =>
  `:host{--brand:#fff;--on-brand:#16171d;--radius:12px;--ratio:16/9;--widest:none}${RULES}`;

const RULES = `:host{display:block;position:relative}
:host([hidden]){display:none}
*{box-sizing:border-box}
.av-root{container-type:inline-size;font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
.av-stage{position:relative;display:grid;width:100%;max-width:var(--widest);margin:0 auto;aspect-ratio:var(--ratio);isolation:isolate;border-radius:var(--radius);background:#0c0d12;color:#fff;outline-offset:3px;-webkit-tap-highlight-color:transparent}
.av-stage>*{grid-area:1/1}
.av-stage:focus{outline:none}.av-stage:focus-visible{outline:3px solid var(--brand)}
.av-media{position:absolute;inset:0;overflow:hidden;border-radius:inherit;cursor:pointer}
.av-media video{display:block;width:100%;height:100%;object-fit:contain;background:#0c0d12}
.av-idle .av-media video{object-fit:cover}
button,select,input{font:inherit;color:inherit}
button{cursor:pointer}
button:focus-visible,a:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid #fff;outline-offset:2px;box-shadow:0 0 0 6px rgba(0,0,0,.45)}
.av-veil{position:relative;z-index:4;display:grid;place-items:center;padding:16px;border:0;border-radius:inherit;background:var(--veil);cursor:pointer;text-align:center;width:100%}
.av-clear{background:transparent}
.av-prompt{display:grid;justify-items:center;gap:4px;max-width:92%;padding:18px 28px;border-radius:14px;background:var(--brand);color:var(--on-brand);box-shadow:0 10px 40px rgba(0,0,0,.45)}
.av-prompt svg{width:34px;height:34px}
.av-prompt b{font-size:20px;line-height:1.2}
.av-prompt span{font-size:14px;font-weight:600;opacity:.88}
.av-big{display:grid;place-items:center;width:var(--play);height:var(--play);max-width:30cqi;max-height:30cqi;padding:0;border:0;border-radius:50%;background:var(--brand);color:var(--on-brand);box-shadow:0 10px 40px rgba(0,0,0,.45);transition:transform .15s}
.av-veil:hover .av-big{transform:scale(1.06)}
.av-big svg{width:48%;height:48%}
.av-card{display:grid;justify-items:center;gap:10px;width:min(440px,100%);padding:20px 22px;border-radius:14px;background:#fff;color:#16171d;box-shadow:0 14px 50px rgba(0,0,0,.4);cursor:default}
.av-card img{display:block;max-width:100%;max-height:38cqi;border-radius:8px}
.av-card b{font-size:19px;line-height:1.25}
.av-card p{margin:0;font-size:14px;color:#565964}
.av-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:2px}
.av-row>*{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:9px 18px;border:1px solid #d3d5dc;border-radius:9px;background:#fff;color:#16171d;font-size:15px;font-weight:700;text-decoration:none}
.av-row>:hover{border-color:#8d909c}
.av-row>.av-main{border-color:transparent;background:var(--brand);color:var(--on-brand)}
.av-row>.av-main:hover{filter:brightness(1.06)}
.av-spin{position:absolute;z-index:3;left:50%;top:50%;width:46px;height:46px;margin:-23px;border:4px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:av-spin .9s linear infinite;pointer-events:none}
@keyframes av-spin{to{transform:rotate(1turn)}}
.av-note{position:absolute;z-index:5;left:12px;top:12px;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 14px;border-radius:10px;background:rgba(12,13,18,.86);font-size:14px}
.av-note button{min-height:32px;padding:4px 12px;border:0;border-radius:7px;background:rgba(255,255,255,.18);font-weight:700}
.av-caption{position:absolute;z-index:2;left:6%;right:6%;bottom:22px;text-align:center;pointer-events:none;transition:bottom .2s}
.av-active .av-caption{bottom:66px}
.av-caption span{display:inline;padding:3px 9px;border-radius:5px;background:rgba(0,0,0,.76);box-decoration-break:clone;-webkit-box-decoration-break:clone;white-space:pre-line;font-size:clamp(14px,2.9cqi,26px);line-height:1.5}
.av-controls{position:absolute;z-index:6;left:0;right:0;bottom:0;border-radius:0 0 var(--radius) var(--radius);overflow:hidden;pointer-events:none}
.av-controls::before{content:"";position:absolute;inset:0;background:linear-gradient(transparent,var(--controls) 85%);opacity:0;transition:opacity .2s}
.av-controls>*{position:relative}
.av-active .av-controls::before,.av-controls:focus-within::before{opacity:1}
.av-tools{display:flex;align-items:center;gap:4px;padding:18px 8px 6px;opacity:0;transition:opacity .2s}
.av-active .av-tools{opacity:1;pointer-events:auto}
.av-tools:focus-within{opacity:1;pointer-events:auto}
.av-tools button,.av-pick{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:40px;height:40px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:#fff;font-size:13px;font-weight:700;font-variant-numeric:tabular-nums}
.av-tools button:hover,.av-pick:hover{background:rgba(255,255,255,.18)}
.av-tools svg{width:22px;height:22px}
.av-pick select{position:absolute;inset:0;width:100%;opacity:0;cursor:pointer;font-size:16px}
.av-pick select option{color:#111}
.av-pick:focus-within{outline:3px solid #fff;outline-offset:-3px}
.av-time{padding:0 6px;font-size:13px;font-variant-numeric:tabular-nums}
.av-gap{flex:1}
.av-volume{width:84px;height:24px;margin:0 6px 0 0;accent-color:#fff;cursor:pointer}
.av-bar{height:6px;background:rgba(255,255,255,.2)}
.av-bar i{display:block;height:100%;background:var(--bar);transition:width .25s linear}
.av-seek{-webkit-appearance:none;appearance:none;display:block;width:100%;height:18px;margin:-10px 0 0;padding:0;background:linear-gradient(var(--bar),var(--bar)) 0 100%/var(--at) 6px no-repeat,linear-gradient(rgba(255,255,255,.28),rgba(255,255,255,.28)) 0 100%/100% 6px no-repeat;cursor:pointer;pointer-events:auto}
.av-seek::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:var(--bar);transform:translateY(4px)}
.av-seek::-moz-range-thumb{width:14px;height:14px;border:0;border-radius:50%;background:var(--bar);transform:translateY(4px)}
.av-cta{z-index:5}
.av-cta[hidden]{display:none}
.av-below{width:100%;max-width:var(--widest);margin:0 auto}
.av-cta.av-below{padding-top:18px;animation:av-in .45s}
.av-cta.av-overlay_bottom{position:relative;align-self:end;justify-self:center;width:min(560px,94%);margin-bottom:60px;animation:av-in .35s}
.av-cta.av-overlay_center{position:relative;place-self:center;width:min(520px,94%);margin:16px 0 60px;animation:av-in .35s}
.av-cta[data-type=form].av-overlay_bottom,.av-cta[data-type=form].av-overlay_center{padding:20px;border-radius:14px;background:#fff;color:#16171d;box-shadow:0 14px 50px rgba(0,0,0,.4)}
@keyframes av-in{from{opacity:0;transform:translateY(12px)}}
.av-count{margin:0 0 10px;text-align:center;font-size:14px;font-weight:700}
.av-count b{font-size:18px;font-variant-numeric:tabular-nums}
.av-overlay_bottom>.av-count,.av-overlay_center>.av-count{text-shadow:0 1px 6px rgba(0,0,0,.8)}
[data-type=form]>.av-count{text-shadow:none!important}
.av-button{display:block;width:100%;padding:16px 22px;border:0;border-radius:12px;text-align:center;text-decoration:none;font-size:19px;font-weight:800;line-height:1.25;box-shadow:0 10px 28px rgba(0,0,0,.2);transition:filter .15s,transform .15s}
.av-button.av-large{padding:20px 26px;font-size:22px}
.av-button small{display:block;margin-top:3px;font-size:13px;font-weight:600;opacity:.88}
.av-button:hover{filter:brightness(1.07);transform:translateY(-1px)}
.av-frame{display:block;width:100%;border:0}
.av-placeholder{margin:0;padding:26px 16px;border:2px dashed #b9bcc6;border-radius:12px;text-align:center;font-weight:600}
.av-chapters{list-style:none;margin:16px 0 0;padding:0;display:grid;gap:2px}
.av-chapters>li>*{display:flex;gap:12px;align-items:baseline;width:100%;min-height:44px;padding:10px 12px;border:0;border-radius:8px;background:transparent;text-align:left}
.av-chapters button:hover{background:rgba(127,127,127,.14)}
.av-chapters time{font-variant-numeric:tabular-nums;font-weight:700;opacity:.7}
.av-chapters [aria-current]{background:rgba(127,127,127,.14);font-weight:700}
.av-message{place-self:center;max-width:34em;padding:24px;text-align:center}
.av-message p{margin:0 0 12px}
:host([data-av-theatre]){position:fixed!important;inset:0!important;z-index:2147482000!important;width:100vw!important;max-width:none!important;height:100vh!important;height:100dvh!important;margin:0!important}
:host([data-av-full]) [data-av-box]{height:100%}
:host([data-av-full]) .av-root{display:flex;flex-direction:column;height:100%;background:#000;color:#fff;overflow:auto}
:host([data-av-full]) .av-stage{flex:1 1 auto;min-height:55%;max-width:none;aspect-ratio:auto;border-radius:0}
:host([data-av-full]) .av-chapters{display:none}
:host([data-av-full]) .av-cta.av-below{padding:14px 16px;max-width:760px}
@container (max-width:520px){.av-volume,.av-time{display:none}.av-prompt{padding:13px 18px}.av-prompt b{font-size:16px}.av-prompt span{font-size:13px}.av-card{padding:14px 16px;gap:7px}.av-card b{font-size:16px}.av-button.av-large,.av-button{font-size:18px;padding:16px 18px}}
@media (hover:none){.av-volume{display:none}}
@media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important}.av-spin{animation-duration:2s!important}}`;

export const GALLERY_STYLES = `:host{display:block}*{box-sizing:border-box}
.ag{container-type:inline-size;font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.ag-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(260px,100%),1fr));gap:20px}
.ag-list{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
.ag-list ol{list-style:none;margin:0;padding:0;display:grid;gap:4px;align-content:start;max-height:70vh;overflow:auto}
button{display:block;width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:12px}
button:focus-visible{outline:3px solid #6b7cff;outline-offset:3px}
.ag-thumb{position:relative;display:grid;place-items:center;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:#0c0d12;color:#fff}
.ag-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .25s}
button:hover .ag-thumb img{transform:scale(1.04)}
.ag-thumb svg{position:relative;width:54px;height:54px;padding:15px;border-radius:50%;background:rgba(10,11,16,.66)}
.ag-thumb time{position:absolute;right:8px;bottom:8px;padding:2px 7px;border-radius:5px;background:rgba(10,11,16,.78);font-size:12px;font-variant-numeric:tabular-nums}
.ag b{display:block;margin-top:10px;font-weight:650}
.ag-list li button{display:grid;grid-template-columns:128px minmax(0,1fr);gap:12px;align-items:center;padding:6px}
.ag-list li button:hover,.ag-list [aria-current]{background:rgba(127,127,127,.15)}
.ag-list li b{margin:0;font-size:15px}
.ag-list li svg{width:30px;height:30px;padding:8px}
.ag-list .ag-thumb{border-radius:8px}
@container (min-width:820px){.ag-list{grid-template-columns:minmax(0,1fr) 320px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;
