/* Configuratore voli — storico delle ricerche e andamento del prezzo minimo su una tratta. */
(function(){
"use strict";
const $=id=>document.getElementById(id), esc=UI.esc;
const o=VF.airportField($("h-origin")), d=VF.airportField($("h-destination"));
UI.enhance($("route-form"));
let me=null; const scope=VF.seg($("scope"),()=>load());

async function load(){
  const qs=new URLSearchParams({limit:"100"});
  if(me&&me.seesAll&&scope.value==="mine") qs.set("mine","1");
  if(o.code) qs.set("origin",o.code); if(d.code) qs.set("destination",d.code);
  $("list-body").innerHTML=`<div class="panel-body"><div class="skeleton"></div></div>`;
  try{
    const {searches}=await UI.api(`/api/searches?${qs}`);
    $("list-hint").textContent=o.code||d.code?`${o.code||"qualsiasi"} → ${d.code||"qualsiasi"}`:"ultime 100";
    renderList(searches);
  }catch(ex){ if(VF.loginIfExpired(ex)) return; $("list-body").innerHTML=`<div class="empty"><b>Storico non disponibile</b>${esc(ex.message)}</div>`; }
  if(o.code&&d.code) loadTrend(); else $("trend").hidden=true;
}

function renderList(rows){
  if(!rows.length){ $("list-body").innerHTML=`<div class="empty"><b>Nessuna ricerca</b>Le ricerche fatte dalla pagina Ricerca compaiono qui.</div>`; return; }
  const who=me&&me.seesAll&&scope.value!=="mine";
  $("list-body").innerHTML=`<table class="tbl"><thead><tr><th>Cercata il</th>${who?"<th>Da chi</th>":""}<th>Tratta</th><th>Date</th><th>Passeggeri</th><th>Classe</th><th class="n">Voli</th><th class="n">Prezzo minimo</th><th>Fonte</th></tr></thead><tbody>
${rows.map(s=>{ const r=s.request;
  return `<tr class="clickable" data-id="${esc(s.id)}" tabindex="0">
  <td>${esc(UI.dateTime(s.createdAt))}</td>${who?`<td>${s.mine?"<b>tu</b>":esc(s.by||"—")}</td>`:""}
  <td><a class="strong" href="/?s=${encodeURIComponent(s.id)}">${esc(r.origin)} → ${esc(r.destination)}</a>${r.returnDate?' <span class="muted">a/r</span>':""}</td>
  <td>${esc(VF.dayLong(r.departDate))}${r.returnDate?" – "+esc(VF.dayLong(r.returnDate)):""}</td>
  <td>${r.adults+r.children}</td><td>${esc(VF.CABIN[r.cabin]||r.cabin)}</td>
  <td class="n">${s.error?'<span class="pill warn" data-tip="'+esc(s.error)+'">errore</span>':s.offerCount}</td>
  <td class="n">${s.minPriceCents!=null?VF.money(s.minPriceCents,s.currency):"—"}</td>
  <td>${s.testData?'<span class="pill amber" data-tip="Dati di prova: compagnie e prezzi inventati">prova</span>':esc(s.providerLabel||s.provider)}</td></tr>`; }).join("")}
</tbody></table>`;
  $("list-body").querySelectorAll("tr.clickable").forEach(tr=>{
    const go=()=>{ location.href=`/?s=${encodeURIComponent(tr.dataset.id)}`; };
    tr.addEventListener("click",e=>{ if(!e.target.closest("a")) go(); });
    tr.addEventListener("keydown",e=>{ if(e.key==="Enter") go(); }); });
}

async function loadTrend(){
  const cabin=$("h-cabin").value;
  const {points}=await UI.api(`/api/history?${new URLSearchParams({origin:o.code,destination:d.code,cabin})}`);
  $("trend").hidden=false; $("trend-hint").textContent=`${o.code} → ${d.code} · ${VF.CABIN[cabin]}`;
  if(!points.length){ $("trend-body").innerHTML=`<div class="empty"><b>Nessun prezzo su questa tratta</b>Fai qualche ricerca in ${esc(VF.CABIN[cabin])}: qui vedrai come cambia il minimo nel tempo.</div>`; return; }
  const max=Math.max(...points.map(p=>p.minPriceCents)), min=Math.min(...points.map(p=>p.minPriceCents));
  $("trend-body").innerHTML=`<table class="tbl trend"><thead><tr><th>Partenza</th><th>Ritorno</th><th>Cercato il</th><th class="n">Prezzo minimo</th><th></th></tr></thead><tbody>
${points.map((p,i)=>`<tr><td>${esc(VF.dayLong(p.departDate))}</td><td>${p.returnDate?esc(VF.dayLong(p.returnDate)):"solo andata"}</td><td>${esc(VF.dayLong(p.searchedOn))}</td><td class="n">${VF.money(p.minPriceCents,p.currency)}</td><td class="barcell"><div class="bar${p.minPriceCents===min?" low":""}" data-i="${i}"></div></td></tr>`).join("")}
</tbody></table><p class="note panel-body">Il prezzo minimo è per l'intero gruppo di passeggeri della ricerca: confronta righe con gli stessi passeggeri.</p>`;
  // larghezze via CSSOM: la CSP non ammette style="" nel markup
  $("trend-body").querySelectorAll(".bar").forEach(b=>{ b.style.width=`${Math.max(2,Math.round(points[Number(b.dataset.i)].minPriceCents/max*100))}%`; });
}

$("route-form").addEventListener("submit",e=>{ e.preventDefault(); load(); });
$("h-reset").addEventListener("click",()=>{ o.set(null); d.set(null); load(); });
VF.provider();
(async()=>{ me=await VF.me(); if(me&&me.seesAll) $("scope").hidden=false; load(); })();
})();
