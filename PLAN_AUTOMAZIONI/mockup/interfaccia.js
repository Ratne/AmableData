'use strict';

// Each example is paired with predefined local behavior. Source is displayed as text.
const sources = {
  total: { label: 'Ordine · Totale in euro', value: 750 },
  paid: { label: 'Ordine · Pagato', value: true },
  clock: { label: 'Esecuzione · Data UTC', value: '2026-03-29T01:00:00Z' },
  email: { label: 'Contatto · Email', value: 'marta@example.invalid' },
  previous: { label: 'Richiesta HTTP · Importo', value: 125 },
};
const examples = {
  priority: {
    title: 'Calcola priorità',
    code: [
      'const punti = inputData.importo >= 500 ? 70 : 30;',
      'const vip = inputData.pagato && punti >= 70;',
      '',
      'return {',
      '  punti,',
      '  priorita: vip ? "Alta" : "Normale",',
      '  assegnaVenditore: vip',
      '};',
    ].join('\n'),
    inputs: [['importo', 'total'], ['pagato', 'paid']],
    output: { punti: 70, priorita: 'Alta', assegnaVenditore: true },
    branch: 'assegnaVenditore',
    predicate: 'true',
  },
  rome: {
    title: 'Orario di Roma',
    code: [
      'const roma = time.now("Europe/Rome");',
      '',
      'return {',
      '  ora: roma.hour,',
      '  minuti: roma.minute,',
      '  aperto: roma.hour >= 9 && roma.hour < 18',
      '};',
    ].join('\n'),
    inputs: [],
    output: { ora: 3, minuti: 0, aperto: false },
    branch: 'aperto',
    predicate: 'true',
  },
  http: {
    title: 'Verifica email',
    code: [
      'const r = await fetch("https://crm.example.invalid/verifica", {',
      '  method: "POST",',
      '  body: JSON.stringify({ email: inputData.email })',
      '});',
      'if (!r.ok) throw new Error("Verifica non riuscita");',
      'const risposta = await r.json();',
      'return { valida: risposta.valida, motivi: risposta.motivi };',
    ].join('\n'),
    inputs: [['email', 'email']],
    output: { valida: true, motivi: ['Indirizzo valido'] },
    branch: 'valida',
    predicate: 'true',
  },
  decimal: {
    title: 'Calcola sconto',
    code: [
      'const Decimal = require("decimal.js");',
      'const prezzo = new Decimal(inputData.importo);',
      '',
      'return {',
      '  totale: prezzo.times("0.80").toFixed(2)',
      '};',
    ].join('\n'),
    inputs: [['importo', 'total']],
    output: { totale: '600.00' },
    branch: 'totale',
    predicate: '600.00',
  },
};
const $ = (selector) => document.querySelector(selector);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const icon = (name) => `<svg class="icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><use href="#i-${name}"/></svg>`;
const type = (value) => Array.isArray(value) ? 'Lista' : ({ number:'Numero', boolean:'Booleano', string:'Testo', object:'Oggetto' })[typeof value];
const print = (v) => typeof v === 'string' ? v : JSON.stringify(v);
const button = (action, label, name, style = '') => `<button type="button" class="${style}" data-action="${action}">${name ? icon(name) : ''}${esc(label)}</button>`;
const choices = (values, selected) => Object.entries(values).map(([v, text]) => `<option value="${esc(v)}" ${selected === v ? 'selected' : ''}>${esc(text)}</option>`).join('');
const admin = () => $('#role').value === 'admin';
const modal = $('#modal');
const libraries = [{ name:'decimal.js', version:'10.6.0', enabled:true }];
const targets = [{ name:'Verifica email', url:'https://crm.example.invalid/verifica', method:'POST', credential:'Bearer di esempio', enabled:true }];
let screen = 'script';
let tab = 'code';
let resultTab = 'result';
let sample = 'priority';
let code, inputs, outputs, nodeName, result, tested, lastError, branch;
let clock = '2026-03-29T01:00:00Z';
let fixtureStatus = 200;
let contactActive = true;
let version = 0;
let modified = true;
let toastTimer;
let wide = false;

function loadExample(key) {
  sample = key;
  const e = examples[key];
  nodeName = e.title;
  code = e.code;
  inputs = e.inputs.map(([name, source]) => ({ name, source, value:sources[source].value }));
  outputs = Object.entries(e.output).map(([name,value]) => ({ name, type:type(value), optional:false }));
  branch = { field:e.branch, value:e.predicate, useContact:false };
  result = null;
  tested = false;
  lastError = '';
  tab = 'code';
  resultTab = 'result';
  modified = true;
}

function toast(message) {
  clearTimeout(toastTimer);
  $('#notice').textContent = message;
  toastTimer = setTimeout(() => { $('#notice').textContent=''; }, 2600);
}

function invalidate() {
  result = null;
  tested = false;
  lastError = '';
  modified = true;
}

function heading(name, title, caption) {
  return `<div class="heading"><span class="tile">${icon(name)}</span><div><h2>${esc(title)}</h2><p>${esc(caption)}</p></div></div>`;
}
function cardHead(name, title, end = '') {
  return `<header class="panel-head"><div class="pane-title">${icon(name)}<h3>${esc(title)}</h3></div>${end}</header>`;
}
function tabs(name, selected, groups) {
  return `<div class="tabs" role="group" aria-label="${esc(name)}">${Object.entries(groups).map(([v,text]) => `<button type="button" data-action="${v}" aria-pressed="${v===selected}">${esc(text)}</button>`).join('')}</div>`;
}
function fieldInput(name, label, value, inputType='text') {
  return `<label class="field">${esc(label)}<input name="${name}" type="${inputType}" value="${esc(value)}" required></label>`;
}
function highlight(source) {
  const tokens = source.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\b(?:await|const|return|if|throw|new|true|false)\b|\b\d+(?:\.\d+)?\b|[^\s"'/$\w]+|\w+|\s+|./g) ?? [];
  return tokens.map(token=>{
    const cls = /^["']/.test(token) ? 'tok-string' : /^\d/.test(token) ? 'tok-number' : /^(await|const|return|if|throw|new|true|false)$/.test(token) ? 'tok-keyword' : '';
    return cls ? `<span class="${cls}">${esc(token)}</span>` : esc(token);
  }).join('') + '\n';
}
function editor() {
  const toolbar = `<div class="toolbar"><label for="example">Esempio</label><select id="example">${choices(Object.fromEntries(Object.entries(examples).map(([k,v])=>[k,v.title])),sample)}</select>
    <button type="button" class="icon-only end" data-action="wide" title="${wide?'Riduci editor':'Espandi editor'}" aria-label="${wide?'Riduci editor':'Espandi editor'}">${icon(wide?'Minimize2':'Maximize2')}</button></div>`;
  return toolbar + `<div class="code-wrap"><pre id="lines" aria-hidden="true">${code.split('\n').map((_,i)=>i+1).join('\n')}</pre><div class="code-input"><pre id="highlight" aria-hidden="true">${highlight(code)}</pre><textarea id="code" wrap="off" autocomplete="off" spellcheck="false" aria-label="Codice JavaScript">${esc(code)}</textarea></div></div>
    <div class="card-foot">${button('run','Prova codice','Play','primary')}${code!==examples[sample].code ? button('restore-code','Ripristina esempio','RotateCcw'):''}<span class="hint">Prova con dati di esempio</span></div>`;
}
function inputEditor() {
  return `<div class="pad map-table form"><label class="field">Etichetta del passo<input id="step-name" value="${esc(nodeName)}" maxlength="80"></label>
    ${inputs.map((input,i) => `<div class="entry"><label class="field">Nome<input aria-label="Nome input ${i+1}" data-input-name="${i}" value="${esc(input.name)}" maxlength="48"></label><label class="field">Sorgente<select aria-label="Sorgente input ${i+1}" data-source="${i}">${choices(Object.fromEntries(Object.entries(sources).map(([id,f])=>[id,f.label])),input.source)}</select></label>
    <button type="button" data-action="delete-input" data-index="${i}" class="icon-only" aria-label="Rimuovi input ${i+1}">${icon('Trash2')}</button></div>`).join('')}
    <div>${button('add-input','Aggiungi input','Plus')}</div></div>`;
}
function outputEditor() {
  return `<div class="pad form"><p class="hint">La Decisione e i passi successivi usano questi campi.</p>
    ${outputs.map((o,i) => `<div class="mrow"><div class="fill"><code>${esc(o.name)}</code></div><label class="field"><span class="sr">Tipo di ${esc(o.name)}</span><select data-output-type="${i}">${choices({Numero:'Numero',Testo:'Testo',Booleano:'Booleano',Lista:'Lista',Oggetto:'Oggetto'},o.type)}</select></label><label class="check"><input type="checkbox" data-optional="${i}" ${o.optional?'checked':''}> Facoltativo</label></div>`).join('')}
    <div>${button('decision','Apri Decisione','ArrowRight')}</div></div>`;
}
function resultPanel() {
  let body;
  if (lastError) body = `<div class="pad"><p class="alert" role="alert">${esc(lastError)}</p></div>`;
  else if (!tested) body = '<p class="pad hint">Avvia la prova per visualizzare il risultato.</p>';
  else if (resultTab==='result') body = `<table class="results"><thead><tr><th>Campo</th><th>Tipo</th><th>Valore</th></tr></thead><tbody>${Object.entries(result).map(([k,v])=>`<tr><td><code>${esc(k)}</code></td><td>${type(v)}</td><td>${esc(print(v))}</td></tr>`).join('')}</tbody></table>`;
  else if (resultTab==='console') body = '<p class="pad hint">Nessun messaggio di console per questo esempio.</p>';
  else body = sample==='http' ? `<div class="pad"><strong>POST</strong> <code>/verifica</code><p class="hint">Risposta simulata · HTTP ${fixtureStatus}</p></div>` : '<p class="pad hint">Nessuna richiesta HTTP in questo esempio.</p>';
  return `<section class="card" aria-label="Esito della prova">${cardHead('FlaskConical','Prova codice',tested && !lastError ? '<span class="badge ok">Prova riuscita</span>' : '<span class="badge">Simulazione</span>')}
    ${tabs('Dettagli della prova',resultTab,{result:'Risultato',console:'Console',requests:'Richieste HTTP'})}${body}</section>`;
}
function specimen() {
  const items = inputs.map(x=>`<div><code>${esc(x.name)}</code><small>${esc(sources[x.source].label)}</small><b>${esc(print(x.value))}</b></div>`);
  if (sample==='rome') items.push(`<div><small>Istante UTC</small><code>${esc(clock)}</code></div>`);
  if (sample==='http') items.push(`<div><small>Risposta simulata</small><b>HTTP ${fixtureStatus}</b></div>`);
  return `<section class="card">${cardHead('Database','Dati di prova')}<div class="specimen">${items.join('')||'<div>Dati vuoti</div>'}</div><div class="card-foot">${button('edit-sample','Modifica dati','Pencil')}</div></section>`;
}
function selectBranch() {
  if (!result || !Object.hasOwn(result,branch.field)) return null;
  const value=result[branch.field];
  const matches=Array.isArray(value) ? value.includes(branch.value) : String(value)===branch.value;
  return matches && (!branch.useContact || contactActive) ? 'Priorità' : 'Altrimenti';
}
function scriptScreen() {
  return heading('Braces','Esegui JavaScript',nodeName) + `<div class="layout"><div class="cards">
    <section class="card">${tabs('Configurazione del passo',tab,{code:'Codice',inputs:'Input ('+inputs.length+')',outputs:'Output ('+outputs.length+')'})}${tab==='code'?editor():tab==='inputs'?inputEditor():outputEditor()}</section>
    ${resultPanel()}</div><div class="cards supplement">${specimen()}
    <section class="card">${cardHead('CornerDownRight','Passo successivo')}<div class="pad form"><div><strong>Assegna al team</strong><p class="hint">Decisione · 2 rami</p></div>
    ${tested && !lastError ? `<div class="hint">Ramo della prova<br><b class="good">${esc(selectBranch()??'Campo assente')}</b></div>`:''}
    <div>${button('decision','Apri Decisione','ArrowRight')}</div></div></section></div></div>`;
}
function decisionScreen() {
  const picked = outputs.find(x=>x.name===branch.field);
  const op = picked?.type==='Lista'?'contiene':'è uguale a';
  return heading('GitBranch','Assegna al team','Decisione') + `<div class="layout"><div class="cards">
    <section class="card">${cardHead('ListFilter','Condizioni del ramo Priorità')}<div class="pad form">
    <label class="field">Risultato del passo<select id="decision-field">${choices(Object.fromEntries(outputs.map(o=>[o.name,nodeName+' → '+o.name])),branch.field)}</select></label>
    <label class="field">${esc((picked?.type??'Testo')+' · '+op)}<input id="decision-value" value="${esc(branch.value)}"></label>
    <label class="check"><input id="condition-contact" type="checkbox" ${branch.useContact?'checked':''}> E il contatto è un cliente attivo</label></div></section>
    <div class="actions">${button('test-branch','Prova Decisione','Play','primary')}${button('script','Torna al codice','Braces')}</div>
    <div id="branch-result" aria-live="polite"></div></div>
    <section class="card supplement">${cardHead('GitBranch','Rami')}<ul class="section-list"><li><div class="fill"><b>Priorità</b><small>Crea task per il venditore</small></div></li><li><div class="fill"><b>Altrimenti</b><small>Aggiungi nota al contatto</small></div></li></ul></section></div>`;
}
function resourceScreen() {
  const libs=screen==='libraries', list=libs?libraries:targets;
  const title=libs?'Librerie JavaScript':'Destinazioni HTTP';
  const name=libs?'Package':'Globe';
  return heading(name,title,'Impostazioni · Automazioni')+`<section class="card">${cardHead(name,title,admin()?button('add-resource',libs?'Installa libreria':'Aggiungi destinazione','Plus','primary'):'<span class="badge">Sola lettura</span>')}
    <ul class="section-list">${list.map((x,i)=>`<li><span class="tile">${icon(name)}</span><div class="fill"><b>${esc(x.name)}</b><small>${esc(libs?'Versione '+x.version:x.method+' '+x.url+' · '+x.credential)}</small></div><span class="badge ${x.enabled?'ok':'bad'}">${x.enabled?'Autorizzata':'Revocata'}</span>
    ${admin()?`<button type="button" data-action="toggle-resource" data-index="${i}">${x.enabled?'Revoca':'Autorizza'}</button>`:''}</li>`).join('')}</ul></section>`;
}
function render() {
  document.body.classList.toggle('wide-editor',wide && screen==='script');
  $('#mobile-screen').value=screen;
  $('#nav-step').textContent=nodeName;
  $('#draft-badge').textContent=modified||version===0?'Bozza':'Versione '+version;
  $('#nav').querySelectorAll('[data-screen]').forEach(n=>{
    n.classList.toggle('active',n.dataset.screen===screen);
    if(n.dataset.screen===screen) n.setAttribute('aria-current','page');
    else n.removeAttribute('aria-current');
  });
  $('#content').innerHTML=screen==='script'?scriptScreen():screen==='decision'?decisionScreen():resourceScreen();
}
function navigate(id) {
  screen=id;
  wide=false;
  render();
  $('#content').focus({preventScroll:true});
  if (window.innerWidth<681) window.scrollTo(0,0);
}
function openDialog(title, fields, action, confirmText) {
  $('#modal-body').innerHTML=`<form id="modal-form" data-action="${action}"><header class="panel-head"><h2 id="modal-heading">${esc(title)}</h2><button type="button" class="icon-only" data-action="cancel" aria-label="Chiudi">${icon('X')}</button></header><div class="pad form">${fields}<p id="form-error" class="alert" hidden></p></div>
    <div class="actions">${button('cancel','Annulla')}<button class="primary" type="submit">${esc(confirmText)}</button></div></form>`;
  modal.showModal();
}
function sampleDialog() {
  const inputFields=inputs.map((x,i)=>{
    const label=esc(x.name);
    if (typeof sources[x.source].value === 'boolean') return `<label class="field">${label}<select name="value${i}">${choices({true:'Vero',false:'Falso'},String(x.value))}</select></label>`;
    return fieldInput('value'+i,x.name,x.value,typeof sources[x.source].value==='number'?'number':'text');
  });
  if (sample==='rome') inputFields.push(`<label class="field">Istante UTC<select name="clock">${choices({'2026-03-29T00:59:00Z':'29/03/2026 00:59 UTC','2026-03-29T01:00:00Z':'29/03/2026 01:00 UTC','2026-10-25T01:00:00Z':'25/10/2026 01:00 UTC','2026-12-24T11:30:00Z':'24/12/2026 11:30 UTC'},clock)}</select></label>`);
  if (sample==='http') inputFields.push(`<label class="field">Risposta HTTP di esempio<select name="status">${choices({200:'200 · Verifica riuscita',503:'503 · Servizio indisponibile'},String(fixtureStatus))}</select></label>`);
  inputFields.push(`<label class="check"><input name="active" type="checkbox" ${contactActive?'checked':''}> Contatto · Cliente attivo</label>`);
  openDialog('Dati di prova',inputFields.join(''),'save-sample','Salva dati');
}
function computeSample() {
  if (code!==examples[sample].code) throw new Error('Hai modificato lo script. Ripristina l’esempio per riprodurre la prova dimostrativa.');
  if (inputs.some(x=>!/^[$A-Z_a-z][$\w]*$/.test(x.name)) || new Set(inputs.map(x=>x.name)).size!==inputs.length) throw new Error('Ogni input deve avere un nome JavaScript valido e univoco.');
  const data=Object.fromEntries(inputs.map(x=>[x.name,x.value]));
  for(const [name,source] of examples[sample].inputs) {
    if (!Object.hasOwn(data,name)||typeof data[name]!==typeof sources[source].value) throw new Error('Controlla nome e tipo dell’input '+name+'.');
  }
  if(sample==='http'){
    if(!targets.some(t=>t.enabled && t.method==='POST' && t.url==='https://crm.example.invalid/verifica')) throw new Error('Destinazione revocata. Riattiva Verifica email nelle impostazioni.');
    if(fixtureStatus!==200) throw new Error('Verifica non riuscita · HTTP '+fixtureStatus+' simulato');
    return {valida: true,motivi:['Indirizzo valido']};
  }
  if(sample==='rome'){
    const parts=Object.fromEntries(new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(clock)).map(p=>[p.type,p.value]));
    const ora=Number(parts.hour);
    return {ora,minuti:Number(parts.minute),aperto:ora>=9 && ora<18};
  }
  if(sample==='decimal'){
    if(!libraries.some(x=>x.name==='decimal.js' && x.version==='10.6.0' && x.enabled)) throw new Error('La versione 10.6.0 di decimal.js è revocata.');
    // Demo uses integer cents for the example. Live execution uses the approved package.
    return {totale:(Math.round(Math.round(data.importo*100)*0.8)/100).toFixed(2)};
  }
  const punti=data.importo>=500?70:30;
  const vip=data.pagato && punti>=70;
  return {punti,priorita:vip?'Alta':'Normale',assegnaVenditore:vip};
}
function run() {
  lastError='';
  result=null;
  try { result=validatedSample();tested=true; }
  catch(error) { tested=false;lastError=String(error.message); }
}
function validatedSample() {
  const value=computeSample();
  for(const field of outputs) {
    if(Object.hasOwn(value,field.name) ? type(value[field.name])!==field.type : !field.optional)
      throw new Error('Output incompatibile con il tipo dichiarato per '+field.name+' ('+field.type+').');
  }
  return value;
}
function resourceDialog() {
  if(!admin()) return;
  if(screen==='libraries'){
    openDialog('Installa libreria','<p class="hint">Il mockup simula l’installazione con il catalogo di esempio.</p><label class="field">Pacchetto e versione<select name="package"><option>libphonenumber-js@1.12.33</option><option>decimal.js@10.6.0</option></select></label>','save-resource','Installa');
  } else {
    openDialog('Aggiungi destinazione',fieldInput('name','Nome','Gestionale demo')+fieldInput('url','URL HTTPS','https://gestionale.example.invalid/clienti','url')+
      '<label class="field">Metodo<select name="method"><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></label><label class="field">Credenziale<select name="credential"><option>Nessuna</option><option>Bearer di esempio</option></select></label>','save-resource','Salva destinazione');
  }
}
function submitForm(event) {
  event.preventDefault();
  const data=new FormData(event.target);
  const action=event.target.dataset.action;
  try {
    if(action==='save-sample'){
      const values=inputs.map((x,i)=>{
        const value=data.get('value'+i);
        if(typeof sources[x.source].value==='number') {
          if(!Number.isFinite(Number(value))) throw new Error('Inserisci un numero valido.');
          return Number(value);
        }
        return typeof sources[x.source].value==='boolean'? value==='true':String(value);
      });
      inputs.forEach((x,i)=>{x.value=values[i]});
      contactActive=data.has('active');
      if(data.has('clock'))clock=String(data.get('clock'));
      if(data.has('status'))fixtureStatus=Number(data.get('status'));
      invalidate();
    } else if(action==='save-resource' && admin()){
      if(screen==='libraries'){
        const [name,version]=String(data.get('package')).split('@');
        if(libraries.some(x=>x.name===name && x.version===version)) throw new Error('Questa versione è già nel catalogo.');
        libraries.push({name,version,enabled:true});
      } else {
        const name=String(data.get('name')).trim(),url=new URL(String(data.get('url')));
        if (!name || url.protocol!=='https:' || !url.hostname.endsWith('.example.invalid') || url.username || url.password || url.port || url.search || url.hash) throw new Error('Per la prova usa un URL HTTPS del dominio example.invalid senza credenziali o query.');
        const method=String(data.get('method'));
        if(targets.some(t=>t.url===url.href && t.method===method)) throw new Error('Destinazione già configurata.');
        targets.push({name,url:url.href,method,credential:String(data.get('credential')),enabled:true});
      }
    } else if(action.startsWith('toggle-') && admin()){
      const list=screen==='libraries'?libraries:targets;
      const item=list[Number(action.slice(7))];
      item.enabled=!item.enabled;
      invalidate();
    } else if(action==='publish-demo'){
      version++; modified=false;
    }
  } catch(error) {
    const target=$('#form-error');target.hidden=false;target.textContent=String(error.message);return;
  }
  modal.close();render();
  toast(action==='publish-demo'?'Versione '+version+' pubblicata nel mockup':'Modifica salvata nel mockup');
}

document.addEventListener('click',event=>{
  const btn=event.target.closest('button');
  if(!btn)return;
  if (btn.dataset.screen) return navigate(btn.dataset.screen);
  const action=btn.dataset.action;
  if(btn.id==='theme'){
    const dark=document.documentElement.classList.toggle('dark');
    btn.innerHTML=icon(dark?'Sun':'Moon');btn.title=dark?'Attiva tema chiaro':'Attiva tema scuro';btn.setAttribute('aria-label',btn.title);return;
  }
  if(btn.id==='publish'){
    // An editable source that cannot be exercised is never marked published by this demo.
    try { validatedSample(); } catch(error){return toast(String(error.message));}
    return openDialog('Pubblica automazione',`<p>Pubblica la versione ${version+1} di <strong>Qualifica ordini</strong> in questa anteprima.</p>`,'publish-demo','Pubblica versione');
  }
  if(action==='cancel')return modal.close();
  if(action==='decision'||action==='script')return navigate(action);
  if(action==='wide'){wide=!wide;render();$('#code')?.focus();return;}
  if(['code','inputs','outputs'].includes(action)){tab=action;render();$('#content [data-action="'+action+'"]').focus();return;}
  if(['result','console','requests'].includes(action)){resultTab=action;render();$('#content [data-action="'+action+'"]').focus();return;}
  if(action==='edit-sample')return sampleDialog();
  if(action==='run'){run();resultTab='result';render();$('#content [data-action="run"]').focus();toast(tested?'Prova completata':'Controlla l’esito della prova');return;}
  if(action==='restore-code'){code=examples[sample].code;invalidate();render();return;}
  if(action==='test-branch'){
    run();
    const out=$('#branch-result');out.className=lastError?'alert':'card pad';
    out.textContent=lastError || ('Ramo selezionato · '+(selectBranch()??'Campo assente'));return;
  }
  if(action==='add-input'){
    let n=1;while(inputs.some(i=>i.name==='campo'+n)) n++;
    inputs.push({name:'campo'+n,source:'total',value:sources.total.value});invalidate();render();
    $('#content [data-input-name="'+(inputs.length-1)+'"]').focus();return;
  }
  if(action==='delete-input'){inputs.splice(Number(btn.dataset.index),1);invalidate();render();return;}
  if(action==='add-resource')return resourceDialog();
  if(action==='toggle-resource' && admin()){
    const item=(screen==='libraries'?libraries:targets)[Number(btn.dataset.index)];
    openDialog(item.enabled?'Revoca autorizzazione':'Autorizza risorsa',`<p>${item.enabled?'Sospendi l’utilizzo di':'Rendi disponibile'} <strong>${esc(item.name)}</strong> in questa anteprima.</p>`,'toggle-'+btn.dataset.index,item.enabled?'Revoca':'Autorizza');
  }
});
document.addEventListener('change',event=>{
  const input=event.target;
  if(input.id==='role'){modal.close();render();return;}
  if(input.id==='mobile-screen')return navigate(input.value);
  if(input.id==='example'){loadExample(input.value);render();return;}
  if(input.id==='step-name'){nodeName=input.value.trim()||examples[sample].title;modified=true;render();return;}
  if(input.hasAttribute('data-source')){
    const field=inputs[Number(input.dataset.source)];
    field.source=input.value;field.value=sources[input.value].value;
    invalidate();render();return;
  }
  if(input.hasAttribute('data-input-name')){inputs[Number(input.dataset.inputName)].name=input.value.trim();invalidate();render();return;}
  if(input.hasAttribute('data-optional')){outputs[Number(input.dataset.optional)].optional=input.checked;modified=true;return;}
  if(input.hasAttribute('data-output-type')){outputs[Number(input.dataset.outputType)].type=input.value;invalidate();render();return;}
  if(input.id==='decision-field'){
    branch.field=input.value;branch.value=String(examples[sample].output[input.value]);
    if(Array.isArray(examples[sample].output[input.value]))branch.value=examples[sample].output[input.value][0];
    modified=true;render();return;
  }
  if(input.id==='decision-value'){branch.value=input.value;modified=true;}
  if(input.id==='condition-contact'){branch.useContact=input.checked;modified=true;}
  if(input.id==='decision-value'||input.id==='condition-contact')$('#branch-result').replaceChildren();
});
document.addEventListener('input',event=>{
  if(event.target.id==='code'){
    const hadDefault=code===examples[sample].code;
    code=event.target.value;invalidate();
    $('#lines').textContent=code.split('\n').map((_,i)=>i+1).join('\n');
    $('#highlight').innerHTML=highlight(code);
    if(hadDefault || code===examples[sample].code){
      const start=event.target.selectionStart,end=event.target.selectionEnd;
      render();$('#code').focus();$('#code').setSelectionRange(start,end);
    }
  }
});
document.addEventListener('scroll',event=>{
  if(event.target.id==='code'){
    $('#highlight').scrollLeft=event.target.scrollLeft;
    $('#highlight').scrollTop=event.target.scrollTop;
    $('#lines').scrollTop=event.target.scrollTop;
  }
},true);
modal.addEventListener('submit',submitForm);
document.querySelectorAll('[data-icon]').forEach(el=>{
  const glyph=icon(el.dataset.icon);
  el.insertAdjacentHTML('afterbegin',glyph);
});
loadExample('priority');
render();
