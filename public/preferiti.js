/* Configuratore voli — voli preferiti dell'utente: elenco, apertura della ricerca d'origine, rimozione. */
(function(){
"use strict";
const $=id=>document.getElementById(id), esc=UI.esc;
let rows=[];

async function load(){
  try{
    ({favorites:rows}=await UI.api("/api/favorites"));
    render();
  }catch(ex){ if(VF.loginIfExpired(ex)) return; $("fav-list").innerHTML=`<div class="empty"><b>Preferiti non disponibili</b>${esc(ex.message)}</div>`; }
}

function render(){
  $("fav-hint").textContent=rows.length?`${rows.length} ${rows.length===1?"volo":"voli"}`:"";
  if(!rows.length){ $("fav-list").innerHTML=`<div class="empty"><b>Nessun volo preferito</b>Nei risultati di una <a href="/">ricerca</a> premi ☆ accanto al prezzo per salvare un volo qui.</div>`; return; }
  $("fav-list").innerHTML=rows.map(favHtml).join("");
  $("fav-list").querySelectorAll("[data-remove]").forEach(b=>b.addEventListener("click",()=>remove(b.dataset.remove)));
}

function favHtml(f){
  const r=f.request, o=f.offer, n=r.adults+r.children;
  const pax=`${n} ${n===1?"passeggero":"passeggeri"}`;
  const source=f.provider.testData?'<span class="pill amber" data-tip="Dati di prova: compagnie e prezzi inventati">prova</span>':esc(f.provider.label);
  return `<article class="offer">
  <div class="fav-head">
    <b>${esc(r.origin)} → ${esc(r.destination)}${r.returnDate?" → "+esc(r.origin):""}</b>
    <span class="muted">${esc(pax)} · ${esc(VF.CABIN[r.cabin]||r.cabin)} · prezzo del ${esc(UI.dateTime(f.searchedAt))} · ${source}</span>
  </div>
  <div class="legs">${o.slices.map(legHtml).join("")}</div>
  <div class="price">
    <div class="amt">${VF.money(o.totalCents,o.currency)}</div>
    <div class="pp">${n>1?`${VF.money(Math.round(o.totalCents/n),o.currency)} in media a passeggero`:"totale"}</div>
    <div class="acts"><a class="btn sm" href="/?s=${encodeURIComponent(f.searchId)}">Apri la ricerca</a><button type="button" class="sm ghost" data-remove="${esc(f.id)}">Togli</button></div>
  </div>
</article>`;
}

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

async function remove(id){
  const f=rows.find(x=>x.id===id); if(!f) return;
  const ok=await UI.modal({title:"Togliere dai preferiti?", tone:"danger",
    body:`<p>${esc(f.request.origin)} → ${esc(f.request.destination)} · ${esc(f.offer.carrierName)} · ${VF.money(f.offer.totalCents,f.offer.currency)}</p><p class="muted">La ricerca resta nello storico: potrai salvarlo di nuovo da lì.</p>`,
    actions:[{label:"Annulla",value:false},{label:"Togli",value:true,danger:true}]});
  if(ok!==true) return;
  try{ await UI.api(`/api/favorites/${encodeURIComponent(id)}`,{method:"DELETE"}); }
  catch(ex){ if(VF.loginIfExpired(ex)) return; if(ex.status!==404){ UI.toast(ex.message); return; } }
  rows=rows.filter(x=>x.id!==id); render(); UI.toast("Tolto dai preferiti");
}

VF.provider(); VF.me();
load();
})();
