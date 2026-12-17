/**
 * Styles of the portal app (one `<style>` element: the page CSP allows inline
 * styles, not inline scripts). Mobile first, light theme; the colours come
 * from `--primary`, `--on-primary`, `--accent` set from the workspace colour.
 */
export const STYLES = `
.pt{--text:#111827;--muted:#4b5563;--line:#e5e7eb;--soft:#f3f4f6;--card:#fff;--danger:#b91c1c;--ok:#047857;min-height:100vh;display:flex;flex-direction:column;font-size:16px;line-height:1.5;color:var(--text);-webkit-text-size-adjust:100%}
.pt *,.pt *::before,.pt *::after{box-sizing:border-box}
.pt a{color:var(--accent);text-underline-offset:2px}
.pt button,.pt input,.pt select{font:inherit;color:inherit}
.pt :focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.pt-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.pt-skip{position:absolute;left:8px;top:-60px;z-index:30;background:var(--card);color:var(--text);padding:8px 14px;border-radius:8px;border:2px solid var(--accent)}
.pt-skip:focus{top:8px}
.pt-head{background:var(--card);border-bottom:1px solid var(--line)}
.pt-head-in{max-width:1040px;margin:0 auto;padding:10px 16px;display:flex;align-items:center;gap:12px;justify-content:space-between;min-height:60px}
.pt-brand{display:flex;align-items:center;gap:10px;min-width:0;color:var(--text)!important;text-decoration:none;font-weight:650;font-size:17px}
.pt-brand img{display:block;max-height:36px;max-width:150px;object-fit:contain}
.pt-brand span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt-nav{display:flex;gap:2px;flex-shrink:0}
.pt-nav a{display:block;padding:8px 10px;border-radius:8px;color:var(--text);text-decoration:none;font-size:15px;white-space:nowrap}
.pt-nav a:hover{background:var(--soft)}
.pt-nav a[aria-current=page]{background:var(--soft);font-weight:600}
.pt-main{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:20px 16px 56px}
.pt-main:focus{outline:none}
.pt-narrow{max-width:460px;margin:12px auto 0}
.pt h1{font-size:24px;line-height:1.25;margin:0 0 8px;word-break:break-word;overflow-wrap:anywhere}
.pt h1:focus{outline:none}
.pt h2{font-size:19px;line-height:1.3;margin:0 0 10px;word-break:break-word;overflow-wrap:anywhere}
.pt h3{font-size:16px;margin:0 0 6px}
.pt p{margin:0 0 12px}
.pt-muted{color:var(--muted)}
.pt-small{font-size:14px}
.pt-pre{white-space:pre-line}
.pt-crumbs{display:flex;flex-wrap:wrap;gap:6px;font-size:14px;color:var(--muted);margin:0 0 10px;padding:0;list-style:none}
.pt-crumbs li+li::before{content:'/';margin-right:6px;color:#9ca3af}
.pt-crumbs a{color:var(--muted)}
.pt-panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px}
.pt-panel+.pt-panel{margin-top:16px}
.pt-field{display:block;margin:0 0 14px}
.pt-field span{display:block;font-weight:600;font-size:14px;margin:0 0 4px}
.pt-input,.pt-select{display:block;width:100%;min-height:44px;padding:9px 12px;border:1px solid #6b7280;border-radius:10px;background:#fff}
.pt-input[aria-invalid=true]{border-color:var(--danger)}
.pt-hint{font-size:13px;color:var(--muted);margin:4px 0 0}
.pt-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:9px 18px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--text);font-weight:600;cursor:pointer;text-decoration:none;transition:background-color .15s,box-shadow .15s}
.pt-btn:hover{background:var(--soft)}
.pt-btn.primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.pt-btn.primary:hover{box-shadow:inset 0 0 0 100px rgba(0,0,0,.08)}
.pt-btn.block{width:100%}
.pt-btn:disabled,.pt-btn[aria-disabled=true],.pt-link[aria-disabled=true]{opacity:.6;cursor:default}
.pt-link{background:none;border:0;padding:6px 0;color:var(--accent);text-decoration:underline;text-underline-offset:2px;cursor:pointer;min-height:44px}
.pt-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:6px}
.pt-alert{border-radius:10px;padding:12px 14px;margin:0 0 14px;font-size:15px;border:1px solid}
.pt-alert.err{background:#fef2f2;border-color:#fecaca;color:#7f1d1d}
.pt-alert.ok{background:#ecfdf5;border-color:#a7f3d0;color:#064e3b}
.pt-alert.info{background:var(--soft);border-color:var(--line)}
.pt-state{text-align:center;padding:48px 16px}
.pt-state h1{font-size:21px}
.pt-spin{display:inline-block;width:18px;height:18px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:pt-spin .8s linear infinite;vertical-align:-3px}
@keyframes pt-spin{to{transform:rotate(360deg)}}
.pt-skel{background:linear-gradient(90deg,#eceef1 25%,#f5f6f8 50%,#eceef1 75%);background-size:200% 100%;animation:pt-shine 1.4s ease infinite;border-radius:10px}
@keyframes pt-shine{to{background-position:-200% 0}}
.pt-section{margin:28px 0 0}
.pt-section:first-of-type{margin-top:16px}
.pt-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));margin:12px 0 0;padding:0;list-style:none}
.pt-card{display:flex;flex-direction:column;height:100%;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;color:var(--text)!important;text-decoration:none;transition:box-shadow .15s,transform .15s}
.pt-card:hover{box-shadow:0 6px 18px rgba(17,24,39,.1)}
.pt-cover{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:var(--soft)}
.pt-cover.empty{display:flex;align-items:center;justify-content:center;background:var(--primary);color:var(--on-primary);font-size:40px;font-weight:700}
.pt-card-body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:6px;flex:1}
.pt-card-body h3{font-size:17px;line-height:1.3;word-break:break-word;overflow-wrap:anywhere}
.pt-clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;color:var(--muted);font-size:14px;margin:0}
.pt-meta{font-size:14px;color:var(--muted);margin-top:auto}
.pt-hero{display:grid;gap:16px;margin:0 0 8px}
.pt-hero img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:14px;background:var(--soft)}
.pt-module{margin:22px 0 0}
.pt-lessons{list-style:none;margin:8px 0 0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.pt-lessons li+li{border-top:1px solid var(--line)}
.pt-lessons a{display:flex;gap:12px;align-items:center;padding:13px 16px;color:var(--text)!important;text-decoration:none;min-height:52px}
.pt-lessons a:hover{background:var(--soft)}
.pt-num{flex-shrink:0;width:28px;height:28px;border-radius:50%;background:var(--soft);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;color:var(--muted)}
.pt-num.done{background:var(--ok);color:#fff}
.pt-num.started{box-shadow:inset 0 0 0 2px var(--accent);color:var(--text)}
.pt-lesson-title{flex:1;min-width:0;word-break:break-word;overflow-wrap:anywhere}
.pt-progress{display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--muted)}
.pt-bar{display:block;height:6px;border-radius:99px;background:var(--line);overflow:hidden}
.pt-bar>span{display:block;height:100%;background:var(--primary);border-radius:inherit}
.pt-complete{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin:24px 0 0}
.pt-done{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:9px 14px;border-radius:10px;background:#ecfdf5;color:var(--ok);font-weight:600}
.pt-resume{display:flex;flex-wrap:wrap;gap:0 12px;align-items:center;margin:8px 0 0;font-size:14px;color:var(--muted)}
.pt-resume .pt-link{min-height:36px}
.pt-lesson-meta{flex-shrink:0;font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}
.pt-player{margin:12px 0 0}
.pt-video{display:block;width:100%;max-height:75vh;background:#000;border-radius:12px}
.pt-player-bar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin:10px 0 0;font-size:14px}
.pt-player-bar label{display:flex;align-items:center;gap:8px}
.pt-player-bar .pt-select{width:auto;min-height:38px;padding:6px 10px}
.pt-processing{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;aspect-ratio:16/9;background:#1f2937;color:#f9fafb;border-radius:12px;padding:16px}
.pt-processing p{color:#d1d5db;margin:0;max-width:420px}
.pt-chapters{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:2px}
.pt-chapters button{display:flex;gap:12px;width:100%;text-align:left;background:none;border:0;border-radius:8px;padding:8px 10px;cursor:pointer;min-height:40px}
.pt-chapters button:hover{background:var(--soft)}
.pt-chapters time{color:var(--muted);font-variant-numeric:tabular-nums;flex-shrink:0}
.pt-content{margin:20px 0 0;word-break:break-word;overflow-wrap:anywhere}
.pt-content img{max-width:100%;height:auto;border-radius:8px}
.pt-content pre{overflow:auto;background:var(--soft);padding:12px;border-radius:8px;font-size:14px}
.pt-content blockquote{margin:0 0 12px;padding:4px 16px;border-left:3px solid var(--line);color:var(--muted)}
.pt-content p[align=center]{text-align:center}.pt-content p[align=right]{text-align:right}.pt-content p[align=justify]{text-align:justify}
.pt-content ul[data-type=taskList]{list-style:none;padding-left:4px}
.pt-content .task-item::before{content:'\\2610';margin-right:8px}
.pt-content .task-done::before{content:'\\2611'}
.pt-files{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}
.pt-files a{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--text)!important;text-decoration:none;min-height:52px}
.pt-files a:hover{background:var(--soft)}
.pt-file-name{flex:1;min-width:0;word-break:break-word;overflow-wrap:anywhere}
.pt-file-size{flex-shrink:0;font-size:13px;color:var(--muted)}
.pt-pager{display:grid;gap:10px;margin:32px 0 0}
.pt-pager a{display:block;padding:12px 16px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--text)!important;text-decoration:none}
.pt-pager a:hover{background:var(--soft)}
.pt-pager small{display:block;color:var(--muted);font-size:13px}
.pt-pager .next{text-align:right}
.pt-turnstile{min-height:65px;margin:0 0 14px}
@media (min-width:640px){
.pt-head-in,.pt-main{padding-left:24px;padding-right:24px}
.pt-main{padding-top:28px;padding-bottom:64px}
.pt h1{font-size:28px}
.pt-pager{grid-template-columns:1fr 1fr}
.pt-pager .next{grid-column:2}
.pt-hero.has-cover{grid-template-columns:minmax(0,2fr) minmax(0,3fr);align-items:start}
}
@media (prefers-reduced-motion:reduce){.pt *,.pt *::before,.pt *::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;
