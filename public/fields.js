/* Configuratore voli — componenti dei campi (window.VF), sopra il kit ui/ui.js.
 * Niente controlli del sistema: il calendario sostituisce <input type=date>, i suggerimenti degli aeroporti
 * sostituiscono <datalist>, il contatore sostituisce le frecce dei campi numerici. */
(function(){
"use strict";
const esc=UI.esc;
let uid=0; const nid=p=>`vf-${p}-${++uid}`;

// ───────────── formati ─────────────
const pad=n=>String(n).padStart(2,"0");
const isoDay=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parseDay=s=>{ const [y,m,d]=s.split("-").map(Number); return new Date(y,m-1,d); };
const addDays=(s,n)=>{ const d=parseDay(s); d.setDate(d.getDate()+n); return isoDay(d); };
const today=()=>isoDay(new Date());
const money=(cents,cur,digits)=>new Intl.NumberFormat("it-IT",{style:"currency",currency:cur||"EUR",minimumFractionDigits:digits??0,maximumFractionDigits:digits??0}).format((cents||0)/100);
const dur=min=>{ const h=Math.floor(min/60), m=min%60; return h?`${h} h${m?` ${m} min`:""}`:`${m} min`; };
/** "2027-01-15T07:10:00" → "07:10" (ora locale dell'aeroporto, già così dal fornitore) */
const time=iso=>iso.slice(11,16);
const dayLong=s=>parseDay(s.slice(0,10)).toLocaleDateString("it-IT",{weekday:"short",day:"numeric",month:"short"});
const dayMed=s=>parseDay(s.slice(0,10)).toLocaleDateString("it-IT",{weekday:"short",day:"numeric",month:"short",year:"numeric"});
const dayFull=s=>parseDay(s.slice(0,10)).toLocaleDateString("it-IT",{weekday:"short",day:"numeric",month:"long",year:"numeric"});
/** giorni tra due orari ISO (per «+1» sull'arrivo) */
const dayShift=(a,b)=>Math.round((parseDay(b.slice(0,10))-parseDay(a.slice(0,10)))/86400000);
const CABIN={economy:"Economy",premium_economy:"Premium economy",business:"Business",first:"Prima"};

// ───────────── pulsanti segmentati ─────────────
/** .seg con button[data-v]: un solo valore premuto. */
function seg(el,onChange){
  const btns=[...el.querySelectorAll("button")];
  const api={ get value(){ const b=btns.find(x=>x.getAttribute("aria-pressed")==="true"); return b?b.dataset.v:null; },
    set(v,silent){ btns.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.v===String(v)))); if(!silent&&onChange) onChange(api.value); } };
  btns.forEach(b=>b.addEventListener("click",()=>api.set(b.dataset.v)));
  return api;
}

// ───────────── contatore ─────────────
function stepper(el,value,onChange){
  const min=Number(el.dataset.min||0), max=Number(el.dataset.max||9), label=el.closest(".field")?.querySelector("span")?.textContent.trim()||"";
  el.innerHTML=`<button type="button" aria-label="Meno ${esc(label)}">−</button><output aria-live="polite"></output><button type="button" aria-label="Più ${esc(label)}">+</button>`;
  const [minus,plus]=el.querySelectorAll("button"), out=el.querySelector("output");
  let v=value;
  const api={ get value(){ return v; }, set(n,silent){ v=Math.max(min,Math.min(max,n)); out.textContent=v; minus.disabled=v<=min; plus.disabled=v>=max; if(!silent&&onChange) onChange(v); } };
  minus.addEventListener("click",()=>api.set(v-1)); plus.addEventListener("click",()=>api.set(v+1));
  api.set(v,true); return api;
}

// ───────────── campo aeroporto con suggerimenti ─────────────
/**
 * VF.airportField(input, {onChange}) → {code, airport, set(airport|null)}.
 * Mentre si scrive chiede /api/airports e mostra una lista (frecce, Invio, Esc); senza scelta, un codice di 3 lettere
 * scritto a mano vale come codice IATA.
 */
function airportField(input,opts){
  const o=opts||{}; let chosen=null, items=[], cur=-1, pop=null, timer=0, seq=0;
  input.setAttribute("role","combobox"); input.setAttribute("aria-autocomplete","list"); input.setAttribute("aria-expanded","false");
  const label=a=>`${a.city} · ${a.name} (${a.code})`;
  function close(){ if(!pop) return; pop.remove(); pop=null; cur=-1; input.setAttribute("aria-expanded","false"); input.removeAttribute("aria-activedescendant"); window.removeEventListener("scroll",onScroll,true); }
  const onScroll=e=>{ if(!pop||!pop.contains(e.target)) close(); };
  function render(){
    if(!items.length||document.activeElement!==input){ close(); return; }
    if(!pop){ pop=document.createElement("ul"); pop.className="ui-popup airports"; pop.id=nid("ap"); pop.setAttribute("role","listbox"); document.body.appendChild(pop);
      input.setAttribute("aria-controls",pop.id); input.setAttribute("aria-expanded","true"); window.addEventListener("scroll",onScroll,true); }
    pop.innerHTML=items.map((a,i)=>`<li role="option" id="${pop.id}-${i}" aria-selected="${i===cur}" class="${i===cur?"active":""}"><span class="code">${esc(a.code)}</span><span>${esc(a.city)}<small>${esc(a.name)} · ${esc(a.country)}</small></span></li>`).join("");
    pop.querySelectorAll("li").forEach((li,i)=>{ li.addEventListener("pointerdown",e=>{ e.preventDefault(); pick(i); }); li.addEventListener("pointermove",()=>{ if(cur!==i){ cur=i; render(); } }); });
    const r=input.getBoundingClientRect(); pop.style.minWidth=`${r.width}px`; pop.style.left=`${r.left}px`; pop.style.top=`${r.bottom+4}px`;
    if(cur>=0){ input.setAttribute("aria-activedescendant",`${pop.id}-${cur}`); pop.children[cur]?.scrollIntoView({block:"nearest"}); } else input.removeAttribute("aria-activedescendant");
  }
  function pick(i){ const a=items[i]; if(!a) return; api.set(a); close(); if(o.onChange) o.onChange(a); }
  async function lookup(){ const q=input.value.trim(), my=++seq; if(!q){ items=[]; render(); return; }
    try{ const r=await UI.api(`/api/airports?q=${encodeURIComponent(q)}`); if(my!==seq) return; items=r.airports; cur=items.length?0:-1; render(); }catch(e){ items=[]; render(); } }
  input.addEventListener("input",()=>{ chosen=null; input.removeAttribute("aria-invalid"); clearTimeout(timer); timer=setTimeout(lookup,120); });
  input.addEventListener("focus",()=>{ if(!chosen&&input.value.trim()) lookup(); else input.select(); });
  input.addEventListener("blur",()=>{ close(); const t=input.value.trim().toUpperCase();
    if(!chosen&&/^[A-Z]{3}$/.test(t)){ chosen={code:t,city:t,name:"",country:""}; if(o.onChange) o.onChange(chosen); } });
  input.addEventListener("keydown",e=>{
    if(!pop){ if(e.key==="ArrowDown"&&input.value.trim()){ e.preventDefault(); lookup(); } return; }
    if(e.key==="ArrowDown"){ e.preventDefault(); cur=Math.min(items.length-1,cur+1); render(); }
    else if(e.key==="ArrowUp"){ e.preventDefault(); cur=Math.max(0,cur-1); render(); }
    else if(e.key==="Enter"){ e.preventDefault(); pick(cur); }
    else if(e.key==="Escape"){ e.preventDefault(); e.stopPropagation(); close(); }
    else if(e.key==="Tab"&&cur>=0){ pick(cur); } });
  const api={ get code(){ return chosen?chosen.code:null; }, get airport(){ return chosen; },
    set(a){ chosen=a; input.value=a?(a.name?label(a):a.code):""; input.removeAttribute("aria-invalid"); } };
  return api;
}

// ───────────── calendario ─────────────
let openCal=null;
function closeCal(focusBtn){ if(!openCal) return; const c=openCal; openCal=null; c.el.remove(); c.btn.setAttribute("aria-expanded","false");
  document.removeEventListener("pointerdown",c.outside,true); window.removeEventListener("scroll",c.onScroll,true); if(focusBtn) c.btn.focus(); }
/**
 * VF.dateField(button, {min, rangeStart, placeholder, onChange}) → {value, set(iso|null), disabled}.
 * min() e rangeStart() sono funzioni (es. il ritorno non prima dell'andata, con l'intervallo evidenziato).
 * Tastiera: frecce (giorno/settimana), PagSu/PagGiù (mese), Invio sceglie, Esc chiude.
 */
function dateField(btn,opts){
  const o=opts||{}; let value=null;
  btn.setAttribute("aria-haspopup","dialog"); btn.setAttribute("aria-expanded","false");
  const show=()=>{ btn.innerHTML=value?`<span>${esc(dayMed(value))}</span>`:`<span class="ph">${esc(o.placeholder||"Scegli la data")}</span>`; };
  function open(){
    closeCal(false); const min=(o.min&&o.min())||today(); let focus=value&&value>=min?value:min; let month=focus.slice(0,7);
    const el=document.createElement("div"); el.className="cal"; el.setAttribute("role","dialog"); el.setAttribute("aria-label",btn.getAttribute("aria-label")||btn.closest(".field")?.querySelector("span")?.textContent||"Data"); el.tabIndex=-1;
    function draw(){
      const [y,m]=month.split("-").map(Number), first=new Date(y,m-1,1), lead=(first.getDay()+6)%7, days=new Date(y,m,0).getDate();
      const start=o.rangeStart&&o.rangeStart(), t=today();
      let cells=""; for(let i=0;i<lead;i++) cells+="<span></span>";
      for(let d=1;d<=days;d++){ const iso=`${month}-${pad(d)}`, dis=iso<min;
        const cls=[iso===t?"today":"", iso===focus?"focus":"", start&&value&&iso>start&&iso<value?"in-range":""].filter(Boolean).join(" ");
        cells+=`<button type="button" data-d="${iso}" class="${cls}" aria-selected="${iso===value||iso===start}" ${dis?"disabled":""} tabindex="-1" aria-label="${esc(dayFull(iso))}">${d}</button>`; }
      const prevOk=`${month}-01`>min.slice(0,7)+"-01";
      el.innerHTML=`<header><button type="button" class="ghost sm" data-nav="-1" aria-label="Mese precedente" ${prevOk?"":"disabled"}>‹</button><b>${esc(first.toLocaleDateString("it-IT",{month:"long",year:"numeric"}))}</b><button type="button" class="ghost sm" data-nav="1" aria-label="Mese successivo">›</button></header>
<div class="dow">${["lu","ma","me","gi","ve","sa","do"].map(x=>`<span>${x}</span>`).join("")}</div><div class="days">${cells}</div>`;
    }
    const shiftMonth=n=>{ const [y,m]=month.split("-").map(Number); const d=new Date(y,m-1+n,1); month=`${d.getFullYear()}-${pad(d.getMonth()+1)}`; };
    const moveFocus=n=>{ const f=addDays(focus,n); if(f<min) return; focus=f; month=f.slice(0,7); draw(); };
    function choose(iso){ value=iso; show(); closeCal(true); if(o.onChange) o.onChange(value); }
    el.addEventListener("click",e=>{ const b=e.target.closest("button"); if(!b||b.disabled) return;
      if(b.dataset.nav){ shiftMonth(Number(b.dataset.nav)); draw(); return; } if(b.dataset.d) choose(b.dataset.d); });
    el.addEventListener("keydown",e=>{
      const k={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];
      if(k){ e.preventDefault(); moveFocus(k); }
      else if(e.key==="PageUp"||e.key==="PageDown"){ e.preventDefault(); const [y,m,d]=focus.split("-").map(Number); const n=new Date(y,m-1+(e.key==="PageUp"?-1:1),1); const last=new Date(n.getFullYear(),n.getMonth()+1,0).getDate(); const f=isoDay(new Date(n.getFullYear(),n.getMonth(),Math.min(d,last))); if(f>=min){ focus=f; month=f.slice(0,7); draw(); } }
      else if(e.key==="Enter"||e.key===" "){ if(e.target.closest("[data-nav]")) return; e.preventDefault(); choose(focus); }
      else if(e.key==="Escape"){ e.preventDefault(); e.stopPropagation(); closeCal(true); }
      else if(e.key==="Tab"){ closeCal(false); } });
    draw(); document.body.appendChild(el);
    const r=btn.getBoundingClientRect(), h=el.offsetHeight, w=el.offsetWidth;
    el.style.left=`${Math.max(8,Math.min(r.left,window.innerWidth-w-8))}px`;
    el.style.top=window.innerHeight-r.bottom<h+12&&r.top>h?`${r.top-h-4}px`:`${r.bottom+4}px`;
    const outside=e=>{ if(!el.contains(e.target)&&!btn.contains(e.target)) closeCal(false); };
    const onScroll=e=>{ if(!el.contains(e.target)) closeCal(false); };
    document.addEventListener("pointerdown",outside,true); window.addEventListener("scroll",onScroll,true);
    btn.setAttribute("aria-expanded","true"); openCal={el,btn,outside,onScroll}; el.focus();
  }
  btn.addEventListener("click",()=>{ if(openCal&&openCal.btn===btn) closeCal(true); else open(); });
  btn.addEventListener("keydown",e=>{ if(e.key==="ArrowDown"){ e.preventDefault(); open(); } });
  const api={ get value(){ return value; }, set(v,silent){ value=v||null; show(); if(!silent&&o.onChange) o.onChange(value); },
    get disabled(){ return btn.disabled; }, set disabled(d){ btn.disabled=!!d; } };
  show(); return api;
}

// ───────────── sessione ─────────────
/** Sessione scaduta (401): di nuovo al login, che poi riporta a questa pagina. true se ha reindirizzato. */
function loginIfExpired(ex){ if(!ex||ex.status!==401) return false; location.href=`/auth/login?next=${encodeURIComponent(location.pathname+location.search)}`; return true; }
/** Chi è collegato: nome e ruolo nell'intestazione. */
async function me(){
  try{ const m=await UI.api("/api/me"); const el=document.getElementById("me");
    if(el) el.innerHTML=`<b>${esc(m.name||m.email)}</b>${m.roleLabel?" · "+esc(m.roleLabel):""}`;
    const out=document.getElementById("logout"); if(out&&m.devAuth) out.hidden=true;
    return m; }catch(ex){ loginIfExpired(ex); return null; }
}

// ───────────── fornitore (pillola in alto e piè di pagina) ─────────────
async function provider(){
  try{ const p=await UI.api("/api/provider");
    const pill=document.getElementById("provider-pill"); if(pill){ pill.textContent=p.label; pill.className=`pill ${p.testData?"amber":"ok"}`; pill.dataset.tip=p.testData?"Prezzi e compagnie non reali: servono per provare il configuratore.":"Prezzi dal fornitore, validi al momento della ricerca."; }
    const foot=document.getElementById("foot-provider"); if(foot) foot.textContent=`Dati: ${p.label}`;
    const hint=document.getElementById("test-hint"); if(hint) hint.hidden=!p.testData;
    return p; }catch(ex){ loginIfExpired(ex); return null; }
}

window.VF={money, dur, time, dayLong, dayFull, dayShift, today, addDays, CABIN, seg, stepper, airportField, dateField, provider, me, loginIfExpired};
})();
