/* Configuratore voli — pagina di ricerca: modulo, risultati, filtri, confronto. */
(function(){
"use strict";
const $=id=>document.getElementById(id), esc=UI.esc;
const MAX_COMPARE=4;
const BADGE={best:["ok","Migliore"],cheapest:["info","Più economico"],fastest:["info","Più veloce"]};

// ───────────── modulo ─────────────
const trip=VF.seg($("trip-type"),v=>{ ret.disabled=v!=="round"; $("return-wrap").classList.toggle("off",v!=="round"); });
const stops=VF.seg($("stops"));
const adults=VF.stepper($("adults"),1), children=VF.stepper($("children"),0);
const origin=VF.airportField($("origin"),{onChange:()=>clearErr()});
const destination=VF.airportField($("destination"),{onChange:()=>clearErr()});
const depart=VF.dateField($("depart"),{onChange:v=>{ clearErr(); if(v&&ret.value&&ret.value<v) ret.set(VF.addDays(v,7),true); }});
const ret=VF.dateField($("return"),{min:()=>depart.value||VF.today(), rangeStart:()=>depart.value, onChange:()=>clearErr()});
UI.enhance($("search-form"));
depart.set(VF.addDays(VF.today(),14),true); ret.set(VF.addDays(VF.today(),21),true);

$("swap").addEventListener("click",()=>{ const a=origin.airport, b=destination.airport; origin.set(b); destination.set(a); });

const err=$("form-err");
function clearErr(){ err.hidden=true; }
function showErr(msg,input){ err.textContent=msg; err.hidden=false; if(input){ input.setAttribute("aria-invalid","true"); input.focus(); } }

function readForm(){
  if(!origin.code){ showErr("Scegli l'aeroporto di partenza dai suggerimenti.",$("origin")); return null; }
  if(!destination.code){ showErr("Scegli l'aeroporto di arrivo dai suggerimenti.",$("destination")); return null; }
  if(origin.code===destination.code){ showErr("Partenza e arrivo coincidono.",$("destination")); return null; }
  if(!depart.value){ showErr("Scegli la data di andata."); return null; }
  const round=trip.value==="round";
  if(round&&!ret.value){ showErr("Scegli la data di ritorno, o passa a «Solo andata»."); return null; }
  return { origin:origin.code, destination:destination.code, departDate:depart.value, returnDate:round?ret.value:null,
    adults:adults.value, children:children.value, cabin:$("cabin").value, maxStops:stops.value===""?null:Number(stops.value) };
}

function fillForm(r,airports){
  const find=c=>airports[c]||{code:c,city:c,name:"",country:""};
  origin.set(find(r.origin)); destination.set(find(r.destination));
  depart.set(r.departDate,true); trip.set(r.returnDate?"round":"oneway");
  if(r.returnDate) ret.set(r.returnDate,true);
  adults.set(r.adults,true); children.set(r.children,true); $("cabin").value=r.cabin;
  stops.set(r.maxStops===null?"":String(r.maxStops),true);
}

// ───────────── ricerca ─────────────
let current=null; // {id, request, offers, provider}
const view={sort:"best", hiddenCarriers:new Set(), bag:false, refund:false, picked:new Set()};
/** preferiti della ricerca aperta: id del volo → id del preferito */
const favs=new Map();

$("search-form").addEventListener("submit",async e=>{
  e.preventDefault(); clearErr(); const req=readForm(); if(!req) return;
  const go=$("go"); go.disabled=true; go.textContent="Ricerca in corso…";
  showLoading();
  try{
    const res=await UI.api("/api/searches",{method:"POST",body:req});
    history.replaceState(null,"",`/?s=${encodeURIComponent(res.id)}`);
    show(res);
  }catch(ex){
    if(VF.loginIfExpired(ex)) return;
    if(ex.status===400&&ex.data&&ex.data.errors){ $("results").hidden=true; UI.errorModal(ex,"Controlla i dati della ricerca"); }
    else showProblem(ex.message);
  }finally{ go.disabled=false; go.textContent="Cerca voli"; }
});

function showLoading(){
  $("results").hidden=false; $("res-title").textContent="Ricerca in corso…"; $("res-meta").textContent=""; $("res-count").textContent="";
  $("offer-list").innerHTML=Array.from({length:4},()=>`<div class="offer"><span></span><div class="legs"><div class="skeleton"></div><div class="skeleton"></div></div><div class="skeleton"></div></div>`).join("");
}
function showProblem(msg){
  $("results").hidden=false; $("res-title").textContent="Ricerca non riuscita"; $("res-meta").textContent="";
  $("offer-list").innerHTML=`<div class="banner warn"><h2>Il fornitore non ha dato risultati</h2><p>${esc(msg)}</p></div>`;
}

function show(res){
  current=res; view.hiddenCarriers.clear(); view.picked.clear(); updateCompareBar();
  const r=res.request;
  $("res-title").textContent=`${r.origin} → ${r.destination}${r.returnDate?" → "+r.origin:""}`;
  $("res-meta").textContent=`${VF.dayLong(r.departDate)}${r.returnDate?" – "+VF.dayLong(r.returnDate):""} · ${pax(r)} · ${VF.CABIN[r.cabin]} · cercato il ${UI.dateTime(res.createdAt)}${res.by?" da "+res.by:""} · ${res.provider.label}`;
  filterAvailability();
  render();
  loadFavs(res.id);
}

/**
 * Filtri come configuratore: dopo ogni scelta il server chiede a un solver SAT (DPLL, src/flights/filters.ts) quali
 * opzioni degli altri filtri portano ancora ad almeno un volo; quelle che darebbero zero risultati si spengono.
 * Un filtro già acceso resta sempre attivo, così si può togliere. Se il fornitore non dà il dato, lo si dice.
 */
let options=null, optionsSeq=0;
async function filterAvailability(){
  if(!current) return;
  const seq=++optionsSeq, names=[...new Set(current.offers.map(o=>o.carrierName))];
  const body={carriers:view.hiddenCarriers.size?names.filter(n=>!view.hiddenCarriers.has(n)):null, bag:view.bag, refund:view.refund};
  let r;
  try{ r=await UI.api(`/api/searches/${encodeURIComponent(current.id)}/filters`,{method:"POST",body}); }
  catch(ex){ VF.loginIfExpired(ex); return; } // senza risposta i filtri restano tutti utilizzabili
  if(seq!==optionsSeq) return; // nel frattempo è cambiato qualcosa: vale la risposta più recente
  options=r;
  let again=false;
  const set=(id,key,opt,missing,empty)=>{
    const cb=$(id), label=cb.closest("label"), note=label.querySelector(".na");
    // dato che il fornitore non dà (nuova ricerca con il filtro rimasto acceso): il filtro si toglie
    if(!opt.known&&view[key]){ view[key]=false; cb.checked=false; render(); again=true; }
    const off=!opt.available&&!view[key];
    cb.disabled=off; label.classList.toggle("disabled",off);
    if(!off){ delete label.dataset.tip; note?.remove(); return; }
    label.dataset.tip=opt.known?empty:missing;
    const text=opt.known?" · nessun volo con gli altri filtri":" · non disponibile";
    if(note) note.textContent=text; else label.insertAdjacentHTML("beforeend",`<span class="na">${esc(text)}</span>`);
  };
  set("f-bag","bag",r.bag,"Il fornitore dei voli non indica il bagaglio in stiva per questi risultati.","Con i filtri scelti nessun volo ha il bagaglio in stiva.");
  set("f-refund","refund",r.refund,"Il fornitore dei voli non indica se queste tariffe sono rimborsabili.","Con i filtri scelti nessun volo ha una tariffa rimborsabile.");
  $("res-count").dataset.tip=`Filtri verificati da un solver SAT (DPLL): ${r.stats.variables} variabili, ${r.stats.clauses} clausole, ${r.stats.decisions} scelte, ${r.stats.conflicts} ritorni indietro.`;
  if(again) filterAvailability(); // gli altri filtri vanno ricalcolati senza quello tolto
}
const pax=r=>{ const p=[`${r.adults} ${r.adults===1?"adulto":"adulti"}`]; if(r.children) p.push(`${r.children} ${r.children===1?"bambino":"bambini"}`); return p.join(", "); };

// ───────────── elenco ─────────────
const SORTS={
  best:(a,b)=>a.score-b.score,
  price:(a,b)=>a.totalCents-b.totalCents||a.score-b.score,
  duration:(a,b)=>a.totalDurationMin-b.totalDurationMin||a.totalCents-b.totalCents,
  depart:(a,b)=>a.slices[0].departAt.localeCompare(b.slices[0].departAt)||a.totalCents-b.totalCents,
};
function visible(){
  return current.offers.filter(o=>!view.hiddenCarriers.has(o.carrierName)&&(!view.bag||(o.baggage.checked||0)>0)&&(!view.refund||o.refundable===true)).sort(SORTS[view.sort]);
}
function render(){
  if(!current) return;
  const list=visible(), all=current.offers.length;
  $("res-count").textContent=list.length===all?`${all} voli`:`${list.length} di ${all} voli`;
  const box=$("offer-list");
  if(!all){ box.innerHTML=`<div class="empty"><b>Nessun volo trovato</b>Prova altre date, togli il limite sugli scali o cambia classe.</div>`; return; }
  if(!list.length){ box.innerHTML=`<div class="empty"><b>Nessun volo con questi filtri</b>Togli qualche filtro per vedere gli altri ${all} voli.</div>`; return; }
  const n=current.request.adults+current.request.children;
  box.innerHTML=list.map(o=>offerHtml(o,n)).join("");
  box.querySelectorAll(".offer").forEach(el=>{
    const id=el.dataset.id, cb=el.querySelector("input[type=checkbox]");
    el.querySelector(".fav").addEventListener("click",e=>toggleFav(id,e.currentTarget));
    cb.addEventListener("change",()=>{
      if(cb.checked&&view.picked.size>=MAX_COMPARE){ cb.checked=false; UI.toast(`Puoi confrontare al massimo ${MAX_COMPARE} voli`); return; }
      if(cb.checked) view.picked.add(id); else view.picked.delete(id);
      el.classList.toggle("picked",cb.checked); updateCompareBar(); }); });
}

function offerHtml(o,n){
  const id=o.providerOfferId, picked=view.picked.has(id), did=`seg-${cssId(id)}`;
  const badges=o.badges.map(b=>`<span class="pill ${BADGE[b][0]}">${BADGE[b][1]}</span>`).join("");
  const meta=[o.baggage.checked==null?"bagaglio: vedi tariffa":o.baggage.checked?`${o.baggage.checked} ${o.baggage.checked===1?"bagaglio":"bagagli"} in stiva`:"solo bagaglio a mano", o.refundable===true?"rimborsabile":o.refundable===false?"non rimborsabile":""].filter(Boolean).join(" · ");
  return `<article class="offer${picked?" picked":""}" data-id="${esc(id)}">
  <input type="checkbox" aria-label="Confronta questo volo" ${picked?"checked":""}>
  <div class="legs">${o.slices.map(s=>legHtml(s,o)).join("")}</div>
  <div class="price">
    <button type="button" class="fav" ${favAttrs(favs.has(id))}>${favs.has(id)?"★":"☆"}</button>
    <div class="amt">${VF.money(o.totalCents,o.currency)}</div>
    <div class="pp">${n>1?`${VF.money(Math.round(o.totalCents/n),o.currency)} in media a passeggero`:"totale"}</div>
    ${badges?`<div class="tags">${badges}</div>`:""}
    <div class="meta">${esc(meta)}</div>
  </div>
  <div class="more"><button type="button" class="ghost" data-toggle="${did}" aria-expanded="false">Dettagli voli</button>
    <div id="${did}" class="segs" hidden>${o.slices.map((s,i)=>segsHtml(s,i,o.slices.length)).join("")}</div></div>
</article>`;
}
const cssId=s=>s.replace(/[^a-zA-Z0-9_-]/g,"_");

function legHtml(s){
  const shift=VF.dayShift(s.departAt,s.arriveAt), via=s.segments.slice(0,-1).map(g=>g.to).join(", ");
  const flights=s.segments.map(g=>g.flightNumber).join(" · "), names=[...new Set(s.segments.map(g=>g.carrierName))].join(", ");
  return `<div class="leg">
    <div class="carrier">${esc(names)}<small>${esc(VF.dayLong(s.departAt))} · ${esc(flights)}</small></div>
    <div class="t">${esc(VF.time(s.departAt))}<small>${esc(s.from)}</small></div>
    <div class="line">${esc(VF.dur(s.durationMin))}<br><span class="stops${s.stops?"":" direct"}">${s.stops?`${s.stops} ${s.stops===1?"scalo":"scali"} · ${esc(via)}`:"Diretto"}</span></div>
    <div class="t end">${esc(VF.time(s.arriveAt))}${shift?`<sup>+${shift}</sup>`:""}<small>${esc(s.to)}</small></div>
  </div>`;
}
function segsHtml(s,i,count){
  const head=`<b>${count>1?(i===0?"Andata":"Ritorno"):"Volo"} · ${esc(VF.dayFull(s.departAt))}</b>`;
  const rows=s.segments.map((g,j)=>{
    const lay=j>0?Math.round((Date.parse(g.departAt)-Date.parse(s.segments[j-1].arriveAt))/60000):0;
    return `${j>0?`<div class="lay">Scalo a ${esc(g.from)} · ${esc(VF.dur(lay))}</div>`:""}<div class="seg-row"><span>${esc(VF.time(g.departAt))} → ${esc(VF.time(g.arriveAt))}</span><span>${esc(g.from)} → ${esc(g.to)} · ${esc(g.carrierName)} ${esc(g.flightNumber)}</span><span>${esc(VF.dur(g.durationMin))}</span></div>`; }).join("");
  return head+rows;
}

// ───────────── preferiti ─────────────
const favLabel=on=>on?"Togli dai preferiti":"Aggiungi ai preferiti";
function favAttrs(on){ return `aria-pressed="${on}" aria-label="${favLabel(on)}" data-tip="${favLabel(on)}"`; }
function paintFav(btn,on){ btn.setAttribute("aria-pressed",String(on)); btn.setAttribute("aria-label",favLabel(on)); btn.dataset.tip=favLabel(on); btn.textContent=on?"★":"☆"; }
async function loadFavs(searchId){
  favs.clear();
  try{
    const {favorites}=await UI.api(`/api/favorites?searchId=${encodeURIComponent(searchId)}`);
    if(!current||current.id!==searchId) return; // nel frattempo è stata aperta un'altra ricerca
    favorites.forEach(f=>favs.set(f.offer.providerOfferId,f.id));
    if(favs.size) render();
  }catch(ex){ VF.loginIfExpired(ex); }
}
async function toggleFav(offerId,btn){
  btn.disabled=true;
  try{
    if(favs.has(offerId)){
      await UI.api(`/api/favorites/${encodeURIComponent(favs.get(offerId))}`,{method:"DELETE"});
      favs.delete(offerId); UI.toast("Tolto dai preferiti");
    }else{
      const r=await UI.api("/api/favorites",{method:"POST",body:{searchId:current.id,offerId}});
      favs.set(offerId,r.id); UI.toast("Aggiunto ai preferiti");
    }
  }catch(ex){
    if(VF.loginIfExpired(ex)) return;
    if(ex.status===404&&favs.has(offerId)) favs.delete(offerId); // già tolto da un'altra scheda
    UI.toast(ex.message);
  }finally{ btn.disabled=false; paintFav(btn,favs.has(offerId)); }
}

// ───────────── ordinamento e filtri ─────────────
VF.seg($("sort"),v=>{ view.sort=v; render(); });
$("f-bag").addEventListener("change",e=>{ view.bag=e.target.checked; render(); filterAvailability(); });
$("f-refund").addEventListener("change",e=>{ view.refund=e.target.checked; render(); filterAvailability(); });
$("carrier-filter").addEventListener("click",async()=>{
  if(!current) return;
  const names=[...new Set(current.offers.map(o=>o.carrierName))].sort((a,b)=>a.localeCompare(b,"it"));
  const body=document.createElement("div");
  body.innerHTML=`<p>Mostra solo i voli di queste compagnie.</p><div class="carrier-list">${names.map((n,i)=>{ const none=options&&options.carriers.some(c=>c.name===n&&!c.available); return `<label class="check"><input type="checkbox" data-n="${i}" ${view.hiddenCarriers.has(n)?"":"checked"}> ${esc(n)}${none?' <span class="na muted">· nessun volo con gli altri filtri</span>':""}</label>`; }).join("")}</div>`;
  const ok=await UI.modal({title:"Compagnie", body, actions:[{label:"Annulla",value:false},{label:"Applica",value:true,primary:true}]});
  if(ok!==true) return;
  view.hiddenCarriers=new Set(names.filter((_,i)=>!body.querySelector(`[data-n="${i}"]`).checked));
  $("carrier-filter").textContent=view.hiddenCarriers.size?`Compagnie (${names.length-view.hiddenCarriers.size} di ${names.length})`:"Compagnie";
  render();
  filterAvailability();
});

// ───────────── confronto ─────────────
function updateCompareBar(){
  const n=view.picked.size; $("compare-bar").hidden=n===0;
  $("compare-count").textContent=n===1?"1 volo selezionato · scegline almeno un altro":`${n} voli selezionati`;
  $("compare-open").disabled=n<2;
}
$("compare-clear").addEventListener("click",()=>{ view.picked.clear(); updateCompareBar(); render(); });
$("compare-open").addEventListener("click",()=>{
  const offers=current.offers.filter(o=>view.picked.has(o.providerOfferId)), n=current.request.adults+current.request.children;
  /** riga: valori, e quale vince (min/max) se ha senso */
  const row=(label,vals,win,num)=>{ let best=null;
    if(win&&num){ const xs=offers.map(num).filter(x=>x!=null); if(xs.length) best=win==="min"?Math.min(...xs):Math.max(...xs); }
    const unique=best!=null&&offers.filter(o=>num(o)===best).length<offers.length;
    return `<tr><th scope="row">${esc(label)}</th>${offers.map((o,i)=>`<td class="${unique&&num(o)===best?"win":""}">${vals[i]}</td>`).join("")}</tr>`; };
  const legTxt=s=>s?`${esc(VF.dayLong(s.departAt))}<br>${esc(VF.time(s.departAt))} → ${esc(VF.time(s.arriveAt))}${VF.dayShift(s.departAt,s.arriveAt)?" (+"+VF.dayShift(s.departAt,s.arriveAt)+")":""}<br><span class="muted">${esc(VF.dur(s.durationMin))} · ${s.stops?s.stops+" scal"+(s.stops===1?"o":"i"):"diretto"}</span>`:"—";
  const html=`<div class="tblwrap"><table class="cmp"><thead><tr><th></th>${offers.map(o=>`<th>${esc(o.carrierName)}<br><span class="muted">${esc(o.slices[0].segments.map(g=>g.flightNumber).join(" · "))}</span></th>`).join("")}</tr></thead><tbody>
${row("Prezzo totale",offers.map(o=>VF.money(o.totalCents,o.currency,2)),"min",o=>o.totalCents)}
${n>1?row("In media a passeggero",offers.map(o=>VF.money(Math.round(o.totalCents/n),o.currency,2)),"min",o=>o.totalCents):""}
${row("Durata totale",offers.map(o=>VF.dur(o.totalDurationMin)),"min",o=>o.totalDurationMin)}
${row("Scali",offers.map(o=>String(o.totalStops)),"min",o=>o.totalStops)}
${row("Andata",offers.map(o=>legTxt(o.slices[0])))}
${current.request.returnDate?row("Ritorno",offers.map(o=>legTxt(o.slices[1]))):""}
${offers.some(o=>o.baggage.checked!=null)?row("Bagaglio in stiva",offers.map(o=>o.baggage.checked==null?"n.d.":String(o.baggage.checked)),"max",o=>o.baggage.checked):""}
${offers.some(o=>o.refundable!=null)?row("Rimborsabile",offers.map(o=>o.refundable==null?"n.d.":o.refundable?"Sì":"No"),"max",o=>o.refundable==null?null:o.refundable?1:0):""}
${row("Indice di convenienza",offers.map(o=>`${Math.round((1-o.score)*100)}/100`),"max",o=>Math.round((1-o.score)*100))}
</tbody></table></div><p class="note">Indice di convenienza: 60% prezzo, 30% durata, 10% scali, rispetto a tutti i voli della ricerca (100 = il più economico, il più veloce e con meno scali insieme). ✓ = il valore migliore tra quelli confrontati.</p>`;
  UI.modal({title:"Confronto voli", body:html, size:"xl", actions:[{label:"Chiudi",value:true,primary:true}]});
});

// ───────────── avvio: ricerca salvata in ?s= ─────────────
(async()=>{
  await Promise.all([VF.provider(), VF.me()]);
  const id=new URLSearchParams(location.search).get("s"); if(!id) { $("origin").focus(); return; }
  showLoading();
  try{
    const res=await UI.api(`/api/searches/${encodeURIComponent(id)}`);
    const codes=[res.request.origin,res.request.destination], airports={};
    await Promise.all(codes.map(async c=>{ const r=await UI.api(`/api/airports?q=${c}`); const a=r.airports.find(x=>x.code===c); if(a) airports[c]=a; }));
    fillForm(res.request,airports);
    if(res.error) showProblem(res.error); else show(res);
  }catch(ex){ if(VF.loginIfExpired(ex)) return; $("results").hidden=true; UI.toast(ex.status===404?"Ricerca non trovata":"Impossibile aprire la ricerca"); history.replaceState(null,"","/"); }
})();
})();
