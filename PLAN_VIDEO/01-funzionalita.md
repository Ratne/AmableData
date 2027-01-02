# Specifica funzionale

Comportamento atteso di ogni funzionalità, con i default proposti. "Spettatore" = chiave anonima in localStorage (`av:viewer`), creata al primo incontro con un player dell'installazione. Tutti i testi mostrati dal player sono configurabili e localizzati (default inglese per le pagine pubbliche, override per video).

## 1. Riproduzione

### Smart Autoplay
- Opzioni per video: `muto con overlay` (default, il pattern VSL), `tenta con audio`, `spento`.
- `muto con overlay`: il video parte muto e in loop di riproduzione normale; sopra compare l'overlay con il messaggio tipo "Il video è già iniziato · Clicca per ascoltare" (testo e colori configurabili). Al click: audio attivo e riproduzione **dall'inizio** (configurabile: "riparti da zero" o "continua da dov'è").
- `tenta con audio`: prova `play()` con audio; se il browser blocca, ricade su `muto con overlay`; se blocca anche muto, mostra il pulsante play grande.
- L'overlay copre tutta l'area video ed è un unico bottone accessibile (`aria-label`).
- L'autoplay muto non genera l'evento `play` nelle statistiche (conta come `preview_muted`), vedi [05-analytics.md](05-analytics.md).

### Resume Play
- Opzioni: `spento`, `automatico`, `chiedi` (default `chiedi`).
- Posizione salvata in localStorage (`av:pos:<embedId>`, chiavi sempre sull'`embed_id` pubblico) ogni 5 s e a `pause`/`hidden`. Soglie: si propone la ripresa solo tra 10 s e 95% della durata; dopo una sostituzione la posizione viene riportata entro la nuova durata.
- `chiedi`: overlay con due scelte, "Riprendi da dove eri" / "Ricomincia". `automatico`: riprende e mostra per 4 s un toast "Ripreso dal minuto X · Ricomincia".
- Con Smart Autoplay attivo e posizione salvata, l'overlay di smutamento propone direttamente le due scelte.

### Smart Pause
- Opzione per video, default acceso. Su `visibilitychange` → pausa; al ritorno sulla scheda, overlay leggero "Sei ancora lì?" con ripresa al click, oppure ripresa automatica (configurabile). Non si attiva se il video è già in pausa manuale o finito.

### Rapid Engage Bar
- Barra di avanzamento non lineare: i primi minuti avanzano più in fretta. Curva ease-out con esponente configurabile tramite preset (`leggera`, `media`, `forte`) applicata all'intera durata reale, monotona e che termina al 100% con il video: nessun salto a fine curva (correzione del difetto della versione precedente, dove la curva era su 60 s fissi).
- Solo visuale: il tempo mostrato (se attivo) resta quello vero. Se la seeking bar è attiva per lo spettatore, la barra torna lineare e interattiva.

### ReVisit Seeking Bar
- Opzioni: `mai`, `sempre`, `ai ritorni` (default `mai` per i VSL).
- `ai ritorni`: la ricerca temporale si abilita quando lo spettatore ha già un progresso salvato da una sessione precedente (flag `av:ret:<embedId>` scritto al primo `hidden`/uscita dopo almeno 30 s di visione). Prima di allora barra non cliccabile.

### Focused Fullscreen
- Pulsante opzionale (default spento nei VSL). Usa Fullscreen API; su iPhone, dove il fullscreen nativo dell'elemento non è disponibile, passa a una modalità "teatro" fixed a tutto viewport. All'ingresso mette in primo piano solo video e CTA; all'uscita ripristina lo scroll.

### Personalizzazione controlli
- Interruttori singoli: play/pausa, riavvolgi 10 s, volume, tempo (vero), velocità, barra, fullscreen, sottotitoli, capitoli. I sottotitoli sono tracce WebVTT caricate sul video (tabella `video_files`). Preset "VSL" (tutto spento tranne play e volume) e "Completo". I controlli nativi del browser sono sempre disattivati (`controls` assente, `controlsList`, `disablePictureInPicture` configurabile).

### Thumbnail
- Poster di default: frame generato dalla pipeline (oggi al 10% della durata). In più: upload immagine (JPG/PNG/WebP, max 2 MiB, ridimensionata ai rung) o scelta del frame con lo scrubber ("Usa questo frame", estratto server-side dal sorgente).

### Player Themes
- Colore primario, colore barra, sfondo controlli, raggio angoli, dimensione pulsante play, stile overlay (chiaro/scuro). Salvabili come tema riusabile nell'installazione. Default: tema neutro scuro.

### White Label
- Nessun marchio nel player, sempre. Non esiste un'opzione da togliere.

### Chapters
- Elenco titolo + secondo di inizio. Visibili come menu a tendina o lista sotto il video (configurabile). Cliccare un capitolo è un seek consentito anche con seeking bar spenta solo se l'opzione "i capitoli permettono il salto" è attiva (default: spenta nei VSL, accesa nel preset Completo).

### Video Templates
- Un template = intera configurazione del player (riproduzione, aspetto, controlli) senza le CTA. Operazioni: salva da video, applica a video (sovrascrive con conferma), rinomina, elimina. Le CTA non fanno parte del template perché legate ai tempi del singolo video.

### Quick Embed Replace
- Il codice embed referenzia l'ID pubblico del video (`embed_id`, stabile). "Sostituisci video" carica un nuovo sorgente sullo stesso ID: stesso embed, stesse statistiche (marcate con la data di sostituzione), CTA conservate con avviso se i tempi superano la nuova durata. Il vecchio HLS resta attivo finché il nuovo non è `ready`, poi cambio atomico del manifest.

### Video Galleries (fase H)
- Raccolta ordinata di video con titolo. Embed della galleria: griglia di thumbnail che apre il player in dialog, oppure playlist verticale. Stesse statistiche per singolo video.

## 2. CTA e vendita

Dettaglio tecnico in [04-cta-e-moduli.md](04-cta-e-moduli.md).

### Timed CTA e Multiple CTA
- Ogni CTA ha: tipo (`pulsante`, `html`, `modulo`), inizio (hh:mm:ss), fine (opzionale, default: fino alla fine), posizione (`sotto il video`, `overlay basso`, `overlay centrale`), comparsa (`resta visibile`, `solo durante la finestra`), opzione "metti in pausa alla comparsa", "mostra anche dopo la fine del video".
- Più CTA: le finestre possono coesistere solo se in posizioni diverse; l'editor segnala i conflitti (correzione del difetto della versione precedente: CTA sovrapposte nella stessa posizione).
- Un seek in avanti mostra solo le CTA la cui finestra comprende il tempo corrente, non tutte quelle saltate.
- Una CTA già comparsa resta comparsa se lo spettatore torna indietro (configurabile per CTA: "una volta apparsa resta").

### Custom HTML CTA
- Blocco HTML/CSS libero renderizzato nella posizione scelta. Nell'editor: anteprima in iframe sandbox. Avviso chiaro: il codice gira sulla pagina che ospita il video. Permesso richiesto `videos:write`.

### Reveal Content
- Sulle pagine esterne: qualsiasi elemento con `data-amable-show-at="<embed_id>:<secondi>"` viene mostrato al raggiungimento del secondo; `data-amable-hide-at` per nascondere. Lo stato "già rivelato" persiste per spettatore (localStorage) così al ritorno la pagina è coerente; l'opzione per CTA/momento "rivela solo in diretta" lo disattiva.
- Sulle landing del builder: blocco "Mostra al minuto" che avvolge altri blocchi e genera gli stessi attributi.
- In alternativa, via JavaScript con `amableVideo` ([03-embed-e-script.md](03-embed-e-script.md)).

### Countdown Timer
- Elemento della CTA: conto alla rovescia `mm:ss` con scadenza relativa ("N minuti dalla comparsa", per spettatore, persistito) o assoluta (data/ora). Allo scadere: nasconde la CTA, mostra un testo, o redirect (configurabile).

### Video Expiration
- Data/ora di scadenza per video con fuso dell'installazione. Dopo la scadenza il server non serve più playlist né config: il player mostra il messaggio configurato ("Questo video non è più disponibile") o esegue il redirect. Verifica lato server, non solo client.

### Exit Thumbnail
- Alla pausa manuale (non a fine video, non allo Smart Pause): overlay con immagine, titolo, sottotitolo e pulsante opzionale. Il play riparte al click ovunque fuori dal pulsante. Configurabile per video.

### Shoppable (fase H)
- CTA tipo "prodotto": aggancia un'offerta/checkout del CRM e apre il checkout embed (`data-amable-checkout`) in dialog sopra il video o in una sezione della pagina. Nessuna integrazione Shopify: il negozio è il CRM.

### CTA Tracking
- Per ogni CTA: impression (prima comparsa per spettatore per sessione) e click, con tempo del video al momento del click. Le CTA hanno un `cta_id` stabile generato alla creazione: rinominare la CTA non spezza lo storico (correzione del difetto della versione precedente). Report nel dettaglio video e negli eventi del contatto quando identificato.

## 3. Identificazione dello spettatore

- Anonimo di default. Due livelli di collegamento a un contatto:
  - **Identità verificata** (attiva automazioni, tag, webhook ed eventi sulla scheda): link personalizzato firmato `?avk=` generato dalle email e automazioni del CRM (token HMAC con contatto e scadenza, variabile di unione «Link con video personalizzato»); invio della CTA modulo dal player; visitatore già identificato dal tracker sulle landing interne.
  - **Identità dichiarata**: `em`/`email` nell'URL (il pattern usato oggi). Di default serve solo ad attribuire le visioni al contatto **già esistente**, segnate come «dichiarate», senza far partire automazioni: chiunque può inoltrare un link con l'email di un altro. L'interruttore di workspace "considera affidabile il parametro em" ripristina il comportamento attuale attuale, a rischio dichiarato del titolare.
- I momenti/percentuali senza contatto restano nelle statistiche aggregate. I progressi arrivano dal client e restano dichiarativi: contano per le statistiche (con i tetti anti-frode), mai come prova.

## 4. Fuori perimetro (esplicito)

- DRM (Widevine/FairPlay): non previsto; la protezione è firma a scadenza + domini autorizzati.
- A/B test di video ("Split testing"): non richiesto, eventualmente dopo la fase H.
- Live streaming: no, solo VOD.
- Download del video dal player: no.
- App mobile: il player è web; dentro le app funziona nelle webview.
