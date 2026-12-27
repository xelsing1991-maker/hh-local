import {defaults,models,analyze,answer} from "./model.mjs";
import {searches,vacancyUrl,evaluate,companyKey,matchStatus,matchLabels} from "./hh.mjs";
import {setupPlanner} from "./planner.mjs";
import {setupNight} from "./night.mjs";
import {setupReports} from "./reports.mjs";
import {digest} from "./runner.mjs";
import * as db from "./archive.mjs";

const $=id=>document.getElementById(id);
const ext=location.protocol==="chrome-extension:";
const panel=ext && !/^#(?:run|editor)-/.test(location.hash);
const safe=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const damaged=new Set();
function decode(key,raw){
  try{return JSON.parse(raw||"null")}
  catch{damaged.add(key);return null}
}
function settingsFrom(saved){
  const next={...defaults};
  for(const [key,fallback] of Object.entries(defaults)){
    if(!Object.hasOwn(saved||{},key)) continue;
    if(typeof saved[key]!==typeof fallback){damaged.add("settings");continue}
    next[key]=saved[key];
  }
  return next;
}
const store=ext?chrome.storage.local:{
  async get(key){return {[key]:decode(key,localStorage.getItem(key))}},
  async set(data){for (const [k,v] of Object.entries(data)) localStorage.setItem(k,JSON.stringify(v))}
};
const read=async key=>key==="planApproved" && damaged.has("settings")?false:(await store.get(key))[key];
const manualJobs=new Map(),contexts=new Map(),versions=new WeakMap();
const manual=()=>[...manualJobs.values()];
const save=async v=>{
  if(v.run) return db.saveCard(v);
  await store.set({["job:"+v.id]:v});
  manualJobs.set(v.id,v);
};
let cfg=settingsFrom(await read("settings"));
function companyMap(list){
  const names=new Map();
  for(const name of Array.isArray(list)?list:[]){
    if(typeof name!=="string") continue;
    const value=name.replace(/\s+/g," ").trim(),key=companyKey(value);
    if(key && !names.has(key)) names.set(key,value);
  }
  return names;
}
let excluded=companyMap(await read("excludedCompanies"));
const companyOf=j=>j.a?.company || j.company || "";
const excludedJob=j=>excluded.has(companyKey(companyOf(j)));
let jobs=[],selected,controller,noticeTimer,allowedModels=[],rowLimit=40;
let livePanel,lastScan=null,planner,night,reports,saving=false,fromReport;
const controls=["batch","readTab","employers","settings","model","edit","add","discover","amount","intent","criteria","follow","prepare","preset","stayAwake","skipDays","nightPreset","localRun","resetPlan"];
const busy=()=>!!controller || !!night?.busy();
const approved=()=>!!planner?.ready();
const scanning=()=>!!night?.busy();
function sync(){
  const blocked=busy();
  for(const id of controls) $(id).disabled=blocked;
  for(const id of ["batch","readTab","follow","discover","localRun"]) $(id).disabled=blocked || !approved();
  for(const id of ["discover","localRun"]) $(id).disabled ||= !!night?.unfinished();
  $("approval").title=approved()?"":"Проверьте и примените план в редакторе";
}
const version=c=>{
  if(versions.has(c)) return versions.get(c);
  const fields=[c.goal,c.profile,c.intro,c.model,c.city,c.area,c.remote,c.onsite,c.hybrid,c.field,c.minRemote,c.minLocal,c.basis];
  const extra=["prompt","projects","limits","preferred","requiredTerms","excludeTitles","exclusive","priority","payPolicy","schedule"];
  const value=k=>k==="prompt" && c.prompt===c.goal?"":c[k];
  if(extra.some(k=>value(k)!==defaults[k])) fields.push(...extra.map(value));
  const key=JSON.stringify(fields);versions.set(c,key);return key;
};
const current=j=>{
  if(j.version===version(cfg)) return true;
  const saved=typeof j.version==="string" && decode("version:"+j.id,j.version);
  return saved && saved.length===13 && [cfg.goal,cfg.profile,cfg.intro,cfg.model,cfg.city,cfg.area].every((v,i)=>v===saved[i]) && JSON.parse(version(cfg)).length===13;
};
const ranking=j=>{
  if(j.summary) return j.summary;
  const original=contexts.get(j.run);
  const r=evaluate(j,original||cfg);
  if(!original && !current(j)){r.check.push("Изменены настройки. Повторите разбор");r.pass=false;r.ready=false;}
  return r;
};
function readyMatch(j){
  return j.a && !j.hidden && !j.delivery && ranking(j).ready && (contexts.has(j.run) || j.version===version(cfg));
}
const scanKey=()=>JSON.stringify([version(cfg),cfg.score,cfg.remoteTerms,cfg.localTerms]);
function showMatches(){
  $("filter").value="matches";
  $("type").value="";
  $("sort").value="score";
}
const caption=j=>j.a?.title || j.title || "Вакансия";
const tone=r=>r.ready?"good":r.pass?"maybe":"bad";
const short=s=>s.split(/ за |, /i)[0];
const date=t=>new Date(t).toLocaleDateString("ru-RU",{day:"numeric",month:"short",year:"numeric"});
function toast(msg){
  clearTimeout(noticeTimer);
  $("toast").textContent=msg; $("toast").hidden=false;
  noticeTimer=setTimeout(()=>$("toast").hidden=true,3500);
}
function warn(msg) {
  $("alert").hidden=!msg;
  $("alert").querySelector("span").textContent=msg||"";
}
function report(e){
  const dialog=document.querySelector("dialog[open]");
  const message=e.name==="QuotaExceededError"?"Локальное хранилище заполнено. Удалите ненужные разборы.":e.message||String(e);
  if(dialog){
    const target=dialog.querySelector(".err");
    target.textContent=message;
    target.scrollIntoView({block:"center"});
  }
  else warn(message);
}
$("alert").querySelector("button").onclick=()=>warn("");
for(const b of document.querySelectorAll(".close")) b.onclick=()=>b.closest("dialog").close();
function modal(id) {
  $(id).querySelector(".err").textContent="";
  $(id).showModal();
}
function progress(text){ $("status").textContent=text; }
function replaceCompanies(names){
  const next=companyMap(names);
  if(JSON.stringify([...next])===JSON.stringify([...excluded])) return;
  excluded=next;
  render();
  reports?.refresh();
}
async function saveCompanies(names){
  const list=[...names.values()];
  if(list.join("\n").length>$("companyNames").maxLength) throw Error("Список слишком длинный. Сократите его в разделе «Исключения».");
  await store.set({excludedCompanies:list});
  replaceCompanies(list);
}
function showCompanyCount(){
  const names=companyMap($("companyNames").value.split("\n"));
  $("companyCount").textContent="Компаний в списке — "+names.size;
  return names;
}
$("employers").onclick=()=>{
  $("companyNames").value=[...excluded.values()].join("\n");
  showCompanyCount();modal("companyDialog");
};
$("companyNames").oninput=showCompanyCount;
$("companyForm").onsubmit=async e=>{
  e.preventDefault();
  try{
    await saveCompanies(showCompanyCount());
    $("companyDialog").close();toast("Список работодателей сохранён");
  }catch(err){report(err)}
};
async function work(text,fn) {
  if(busy()) return;
  await navigator.locks.request("vector-work",{ifAvailable:true},async lock=>{
    if(!lock){warn("Задача выполняется в другой вкладке Вектора.");return;}
    controller=new AbortController();
    warn(""); progress(text); $("progress").hidden=false;
    sync();
    try{await fn(controller.signal)}
    catch(e){if(controller.signal.aborted) warn("Остановлено. Завершённые разборы сохранены.");else report(e);}
    finally{
      controller=null;$("progress").hidden=true;
      sync();
      render();
    }
  });
  livePanel?.resume();
}
$("stop").onclick=()=>{livePanel?.clear();controller?.abort()};

async function detect(selectedModel=cfg.model) {
  let problem="";
  try{allowedModels=await models()}catch(e){allowedModels=[];problem=e.message}
  const ok=allowedModels.includes(cfg.model);
  $("model").classList.toggle("ready",ok);
  $("modelName").textContent=ok?cfg.model:problem?"Ollama недоступна":"Модель не найдена";
  $("model").title=ok?"Локальная модель на 127.0.0.1:11434":problem||"В Ollama нет "+cfg.model+". Выберите другую локальную модель.";
  const select=$("modelSelect");
  select.replaceChildren(...[...new Set([cfg.model,...allowedModels])].map(m=>new Option(m,m)));
  if(allowedModels.includes(selectedModel)) select.value=selectedModel;
  return problem;
}
async function ensureModel(){
  const issue=await detect();
  if(issue) throw Error(issue);
  if(!allowedModels.includes(cfg.model)) throw Error("Нет локальной модели "+cfg.model+". Выберите установленную модель.");
}
async function commit(next,temporary=false){
  if(busy()) throw Error("Сначала поставьте текущий разбор на паузу.");
  saving=true;
  try{
    if(!temporary){
      await store.set({settings:next,planApproved:true,follow:false});
      damaged.delete("settings");
    }
    cfg=next;$("follow").checked=false;
    livePanel?.clear();
    await detect();render();
  }finally{saving=false}
}
function external(next){
  if(saving || !next || JSON.stringify(cfg)===JSON.stringify(next)) return;
  if($("prefs").open){
    warn("План изменён в другой вкладке. Закройте редактор, чтобы загрузить его.");
    $("prefs").addEventListener("close",()=>read("settings").then(external),{once:true});
    return;
  }
  cfg=settingsFrom(next);
  $("follow").checked=false;
  planner?.external(cfg);
  detect().catch(report);render();toast("Загружен план из другой вкладки");
}
function openJob(job,settings){
  fromReport=job;
  if(settings && job.run) contexts.set(job.run,settings);
  const index=jobs.findIndex(j=>j.id===job.id);
  if(index<0) jobs.push(job);else jobs[index]=job;
  focusJob(job);render();
  livePanel?.showLibrary(false);
  $("detail").scrollIntoView({block:"start"});
}
async function loadResults(run,fresh){
  if(!run) return;
  contexts.set(run.id,run.cfg);
  // В список попадают краткие записи. Описание и письмо читаются при выборе.
  const entries=await db.visits(run.id);
  const next=new Map(manualJobs);
  for(const j of jobs) if(j.run && db.worthSaving(j)) next.set(j.id,j);
  for(const v of entries){
    if(v.removed || !["match","review"].includes(v.status) || db.worthSaving(next.get(v.id))) continue;
    const ready=v.status==="match";
    next.set(v.id,{run:run.id,id:v.id,time:v.time,
      a:{title:v.title,company:v.company,mode:v.mode,salary:v.salary,city:v.city},
      summary:{pass:true,ready,why:[],check:ready?[]:[v.reason],score:v.score}});
  }
  jobs=[...next.values()];
  lastScan={id:run.id,matches:[...run.matches,...run.review],started:run.started};
  $("filter").querySelector('[value="matches"]').hidden=false;
  if(fresh || routeRun() || panel){
    showMatches();livePanel?.showLibrary(true);
  }
  render();
}
const routeRun=()=>location.hash.startsWith("#run-");
function openUrl(url) {
  if(ext) chrome.tabs.create({url}).catch(report);
  else window.open(url,"_blank","noopener,noreferrer");
}
function search(remote){
  if(!approved() && $("intent").value.trim()!==cfg.goal){planner?.edit("search");return}
  try{
    const group=searches(cfg).find(g=>g.remote===remote);
    if(group) openUrl(group.url);
  }catch(e){report(e)}
}
$("online").onclick=()=>search(true);
$("local").onclick=()=>search(false);
$("add").onclick=()=>{
  if(!approved()){planner?.edit("search");return}
  modal("paste");
};
for(const id of ["filter","sort","type"]) $(id).onchange=()=>{rowLimit=40;render()};
$("moreRows").onclick=()=>{rowLimit+=40;renderList()};
function visibleRows(){
  const f=$("filter").value, mode=$("type").value;
  const picked=f==="matches"?new Set(lastScan?.matches):null;
  const cache=new Map();
  const rank=j=>{if(!cache.has(j)) cache.set(j,ranking(j));return cache.get(j)};
  return jobs.filter(j=>{
    if (mode && j.a?.mode!==mode) return false;
    if(f==="excluded") return excludedJob(j);
    if(["all","fit","match","review","matches"].includes(f) && excludedJob(j)) return false;
    if(picked) return (!lastScan?.id || lastScan.id===j.run) && picked.has(j.id) && readyMatch(j);
    if(f==="hidden") return j.hidden;
    if(f==="applied") return j.delivery;
    if(j.hidden || j.delivery) return false;
    if(f==="fit") return j.a && rank(j).pass;
    if(f==="match" || f==="review") return j.a && matchStatus(rank(j))===f;
    return f!=="saved" || j.saved;
  }).sort((a,b)=> $("sort").value==="date" ? b.time-a.time :
    (b.a?rank(b).score:-1)-(a.a?rank(a).score:-1) || b.time-a.time);
}
function renderList(rows=visibleRows()) {
  $("count").textContent=rows.length;
  $("moreRows").hidden=rows.length<=rowLimit;
  $("list").innerHTML=rows.slice(0,rowLimit).map(j=>{
    const a=j.a,r=a&&ranking(j);
    return '<button class="job '+(selected===j.id?"active":"")+'" data-id="'+safe(j.id)+'"><span class="grow"><b>'+
      (j.saved?"★ ":"")+safe(caption(j))+'</b><small>'+safe([a?.company,a?.city].filter(Boolean).join(" · ") || "Нужен повторный разбор")+
      '</small><span class="amount">'+safe(a?.salary?short(a.salary):a?"Доход не указан":"Ошибка анализа")+'</span><small>'+
      safe([a?.mode,j.delivery||r?.why[0]||r?.check[0]||(!r?.pass&&a?"Ниже порога":"")].filter(Boolean).join(" · "))+
      '</small></span><span class="score '+(a?tone(r):"bad")+'">'+(a?r.score:"!")+'</span></button>';
  }).join("")||'<p class="empty">'+($("filter").value==="matches"?(scanning()?"Здесь появятся подходящие вакансии с письмами.":"Подходящих вакансий по этим условиям пока нет."):"В этом разделе пока нет вакансий. Измените фильтр или добавьте текст вакансии.")+'</p>';
}
function render(){
  $("employers").textContent="Исключения"+(excluded.size?" · "+excluded.size:"");
  $("query").textContent=cfg.goal;
  $("online").title=cfg.remoteTerms; $("local").title=cfg.localTerms;
  $("place").textContent=cfg.city+" и выезды";
  if(!cfg.field) $("place").textContent=cfg.city;
  if(!cfg.onsite && !cfg.hybrid) $("place").textContent="Выезды · "+cfg.city;
  $("online").hidden=!cfg.remote;
  $("local").hidden=!(cfg.onsite || cfg.hybrid || cfg.field);
  const rows=visibleRows();
  if(panel) $("library").textContent="Подборка · "+rows.length;
  if(!rows.find(j=>j.id===selected)) selected=rows[0]?.id;
  renderList(rows); renderDetail();
}
$("list").onclick=e=>{
  const btn=e.target.closest("[data-id]");
  if (!btn) return;
  selected=btn.dataset.id; renderList(); renderDetail();
  if(ext) livePanel?.showLibrary(false);
  if(innerWidth<720) $("detail").scrollIntoView();
};
function renderDetail(){
  const job=jobs.find(j=>j.id===selected), box=$("detail");
  if(!job){box.innerHTML='<div class="empty"><h2>Выберите вакансию</h2>Здесь появятся оценка, вопросы работодателю и письмо.</div>';return}
  if(job.summary){
    box.innerHTML='<div class="empty">Открываю сохранённый разбор…</div>';
    db.card(job.run,job.id).then(full=>{
      const i=jobs.indexOf(job);
      if(i<0) return;
      if(!full){jobs.splice(i,1);render();return}
      jobs[i]=full;
      if(selected===full.id) renderDetail();
    }).catch(report);
    return;
  }
  const a=job.a, url=vacancyUrl(job.id);
  const back=job.run || fromReport===job?'<button class="link backReport" data-act="backReport">← К отчёту</button>':"";
  const links='<div class="row flow">'+(url?'<a target="_blank" rel="noopener noreferrer" href="'+url+'">На hh.ru ↗</a>':'')+
    '<span class="grow"></span><button class="link" data-act="retry">Повторить разбор</button><button class="link" data-act="hide">'+(job.hidden?"Вернуть":"Скрыть")+'</button>'+
    (job.hidden&&!job.delivery?'<button class="link" data-act="remove">Удалить</button>':'')+'</div>';
  if(!a){box.innerHTML=back+'<h2>'+safe(caption(job))+'</h2><p class="empty">'+safe(job.error)+'</p>'+links;return}
  const r=ranking(job);
  const chips=[...r.why,...r.check].map(t=>'<span class="chip maybe">'+safe(t)+'</span>').join("");
  const employer=companyKey(companyOf(job));
  const companyAction=employer && !/^(?:не указан[ао]?|нет данных|неизвестно|работодатель|[-—])$/i.test(employer)
    ? '<button class="link companyAction" data-act="company">'+(excludedJob(job)?"Вернуть компанию":"Исключить компанию")+'</button>':"";
  const source=job.run?"Условия сохранённого запуска":job.source==="initial"?"Первый подбор, выводы уточнены вручную":job.source==="live"?"Из вкладки hh.ru":"Из текста";
  const details=[["Ваш опыт",a.matches||"Проверьте совпадение навыков вручную."],["Пробелы",a.gaps||"Модель не выделила конкретных пробелов."],["Нагрузка",a.conditions],["Оплата",r.pay],["Что спросить",a.question]];
  box.innerHTML=back+'<div class="row flow"><span class="chip '+tone(r)+'">'+safe(job.delivery || matchLabels[matchStatus(r)])+'</span>'+chips+
    '<span class="grow"></span><small>'+safe(date(a.date))+'</small></div>'+
    '<div class="title"><h2 class="grow">'+safe(a.title)+'</h2><button class="quiet '+(job.saved?"star":"")+'" aria-label="Избранное" data-act="save">'+(job.saved?"★":"☆")+'</button></div>'+
    '<p>'+safe([a.company,a.city].filter(Boolean).join(" · "))+companyAction+'</p><p class="payline">'+safe(a.salary||"Зарплата не указана")+'</p><p class="meta">'+safe([a.formats?.length>1?a.formats.join(" / "):a.mode,a.schedule].filter(Boolean).join(" · "))+'</p>'+
    '<div class="scoreline"><div class="ring '+tone(r)+'"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" stroke="#e9eef4"/><circle cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="'+r.score+' 100"/></svg><b>'+r.score+'<span>/100</span></b></div><div><p>'+safe(a.verdict)+'</p><div class="points">'+
    ['Опыт','Условия','Доход'].map((n,i)=>'<span>'+n+' <b>'+r.parts[i]+'/'+r.maxima[i]+'</b></span>').join("")+'</div></div></div>'+
    '<dl class="analysis">'+details.filter(([,v])=>v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+safe(v)+'</dd>').join("")+'</dl>'+
    '<section class="letter"><div class="row flow"><h3>Сопроводительное письмо</h3><span class="grow"></span><small id="length"></small></div>'+
    (a.quote?'<p class="meta">Обязательное начало — «'+safe(a.quote)+'»</p>':"")+
    (a.replyNeeds?'<p class="meta">Требования к отклику — '+safe(a.replyNeeds)+'</p><label><input id="requirementsDone" type="checkbox" '+(job.requirementsDone?"checked":"")+'>Проверил и дополнил письмо</label>':"")+
    '<textarea id="letter" rows="6" aria-label="Сопроводительное письмо"></textarea><div class="row flow"><button class="primary" data-act="copy">Скопировать письмо</button>'+
    (url && !ext?'<button data-act="open">Скопировать и открыть вакансию ↗</button>':'')+
    (!job.delivery?'<button class="link" data-act="done">Уже откликнулся</button>':job.delivery==="Отмечено вручную"?'<button class="link" data-act="undo">Снять отметку</button>':"")+'</div></section>'+
    '<details><summary>Ответить рекрутеру</summary><textarea id="question" rows="3" maxlength="2400" placeholder="Вставьте вопрос рекрутера без контактных данных"></textarea><button data-act="answer">Подготовить ответ</button><div id="replyBox" hidden><textarea rows="4" id="reply" aria-label="Ответ"></textarea><button data-act="reply">Скопировать ответ</button></div></details>'+
    '<details><summary>'+(job.source==="initial"?"Условия из вакансии в сокращении":"Текст вакансии")+'</summary><p class="source">'+safe(job.raw)+'</p></details>'+
    links+'<small>'+source+' · '+safe(a.model)+'. Проверьте выводы и письмо перед отправкой.</small>';
  if($("requirementsDone")) $("requirementsDone").onchange=async e=>{
    job.requirementsDone=e.target.checked;await save(job).catch(report);render();
  };
  job.letter??=a.letter||"";
  $("letter").value=job.letter;
  $("letter").readOnly=!!job.delivery;
  $("length").textContent="Знаков — "+job.letter.length;
  $("letter").oninput=()=>{
    job.letter=$("letter").value;
    $("length").textContent="Знаков — "+job.letter.length;
    save(job).catch(report);
  };
}

function focusJob(job) {
  $("filter").value=job.delivery?"applied":job.hidden?"hidden":excludedJob(job)?"excluded":"all";
  $("type").value="";
  selected=job.id;
}
async function processJob(job,signal,force=false){
  let old=jobs.find(j=>j.id===job.id);
  if(old?.summary){
    const original=old;
    old=await db.card(old.run,old.id);
    const i=jobs.indexOf(original);
    if(old && i>=0) jobs[i]=old;
  }
  if(old && !force && (old.delivery || (old.raw===job.raw && old.a && old.version===version(cfg)) ||
     (job.source==="live" && (old.hidden || old.a && old.letter!==old.a.letter)))) {
    focusJob(old);return false;
  }
  if(old?.delivery) throw Error("Отклик уже отмечен. История сохранена.");
  if(old && old.a && old.letter!==old.a.letter && !confirm("Повторный разбор заменит отредактированное письмо. Продолжить?")) return false;
  if(job.run){
    job={...job};delete job.run;delete job.requirementsDone;
  }
  job={...job,saved:old?.saved||false,hidden:false,time:job.time||Date.now()};
  delete job.requirementsDone;
  try {
    job.a=await analyze(job,cfg,signal);
    signal.throwIfAborted();
    job.letter=job.a.letter;job.version=version(cfg); delete job.error;
  }catch(e){
    if(signal.aborted || old?.a) throw e;
    job.error=e.message;
  }
  await save(job);
  if(old) jobs=jobs.filter(j=>j.id!==old.id);
  jobs.push(job);focusJob(job);render();
  if(job.error) throw Error(job.error);
  return true;
}
$("detail").onclick=async e=>{
  const act=e.target.closest("[data-act]")?.dataset.act;
  const j=jobs.find(j=>j.id===selected);
  if(!j || !act) return;
  try {
    if(act==="backReport"){await reports.back(j.run||"manual");return}
    if(act==="copy" || act==="open" || act==="reply"){
      const field=act==="reply"?$("reply"):$("letter");
      if(!field.value.trim()) throw Error(act==="reply"?"Ответ пуст.":"Письмо пустое.");
      try { await navigator.clipboard.writeText(field.value); }
      catch {field.select();throw Error("Текст выделен. Скопируйте его с помощью Ctrl+C.");}
      toast("Скопировано. Отправки не было.");
      if(act==="open") openUrl(vacancyUrl(j.id));
      return;
    }
    if(busy()) return;
    if(act==="company"){
      const name=companyOf(j),key=companyKey(name),next=new Map(excluded);
      if(!key) return;
      const restoring=next.delete(key);
      if(!restoring) next.set(key,name);
      await saveCompanies(next);
      if(restoring){focusJob(j);render()}
      else if(panel) livePanel?.showLibrary(true);
      toast(restoring?"Компания возвращена в подборку":"Компания скрыта. Вернуть можно в «Исключениях».");
      return;
    }
    if(act==="answer"){
      const input=$("question").value.trim();
      if(!input) throw Error("Сначала вставьте вопрос рекрутера.");
      const button=e.target;button.disabled=true;button.textContent="Готовлю ответ…";
      try {
        await ensureModel();
        const reply=await answer(j.a,input,cfg);
        if(button.isConnected){ $("reply").value=reply; $("replyBox").hidden=false; }
      }finally{button.disabled=false;button.textContent="Подготовить ответ"}
      return;
    }
    if(act==="retry"){
      if(!approved()){planner?.edit("search");return}
      await work("Повторный разбор…",async signal=>{await ensureModel();await processJob(j,signal,true)});
      return;
    }
    if(act==="remove"){
      if(j.delivery || !j.hidden || !confirm("Удалить локальный разбор и письмо?")) return;
      if(j.run) await db.removeCard(j);
      else{
        if(ext) await store.remove("job:"+j.id);else localStorage.removeItem("job:"+j.id);
        manualJobs.delete(j.id);
      }
      jobs=jobs.filter(v=>v!==j);
    }else{
      if(act==="save") j.saved=!j.saved;
      if(act==="hide") j.hidden=!j.hidden;
      if(act==="done") j.delivery="Отмечено вручную";
      if(act==="undo" && j.delivery==="Отмечено вручную") delete j.delivery;
      await save(j);
    }
    render();
  }catch(err){report(err)}
};
function vacancyId(value){
  const href=/^https?:\/\//i.test(value)?value:"https://"+value;
  let u;
  try{u=new URL(href)}catch{}
  const id=u?.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1];
  if(!id || u.username || u.password || u.port || !/^(?:[\w-]+\.)*hh\.ru$/i.test(u.hostname) || u.hostname==="api.hh.ru"){
    throw Error("Нужна ссылка на карточку вида https://hh.ru/vacancy/123456.");
  }
  return id;
}
$("jobFile").onchange=async()=>{
  const picker=$("jobFile"),file=picker.files[0];
  if(!file) return;
  const submit=$("import").querySelector("button.primary");
  picker.disabled=submit.disabled=true;
  $("paste").querySelector(".err").textContent="";
  try{
    if(!/\.txt$/i.test(file.name)) throw Error("Выберите файл TXT.");
    if(!file.size) throw Error("Файл пуст.");
    if(file.size>50000000) throw Error("Слишком большой TXT. Используйте файл до 50 МБ.");
    const bytes=await file.arrayBuffer(),head=new Uint8Array(bytes,0,Math.min(bytes.byteLength,2));
    const encoding=head[0]===255 && head[1]===254?"utf-16le":head[0]===254 && head[1]===255?"utf-16be":"utf-8";
    let raw;
    try{raw=new TextDecoder(encoding,{fatal:true}).decode(bytes)}
    catch{raw=new TextDecoder("windows-1251").decode(bytes)}
    if(!raw.trim() || raw.includes("\0")) throw Error("В файле нет читаемого текста вакансий.");
    if(raw.length>$("raw").maxLength) throw Error("Слишком большой текст. Разделите файл.");
    $("raw").value=raw;$("useRun").checked=true;
  }catch(e){picker.value="";report(e)}
  finally{picker.disabled=submit.disabled=false}
};
$("import").onsubmit=async e=>{
  e.preventDefault();
  const submit=$("import").querySelector("button.primary");
  if(submit.disabled) return;
  submit.disabled=true;$("jobFile").disabled=true;
  $("paste").querySelector(".err").textContent="";
  try{
    if(!approved()) throw Error("Примените план перед анализом.");
    const blocks=$("raw").value.trim().split(/\r?\n[ \t]*-{3,}[ \t]*\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(!blocks.length || blocks.length>1000) throw Error("За один запуск можно разобрать от 1 до 1000 вакансий.");
    const input=[],ids=new Set(),texts=new Set();
    const batch=$("useRun").checked || blocks.length>40;
    const supplied=$("url").value.trim();
    const firstId=supplied?vacancyId(supplied):"";
    for(const [i,raw] of blocks.entries()){
      const link=raw.match(/^(?:https?:\/\/)?(?:[\w-]+\.)*hh\.ru\/[^\s]+/i)?.[0];
      const embedded=link?vacancyId(link):"";
      if(!i && firstId && embedded && firstId!==embedded) throw Error("Ссылка в поле и ссылка в начале текста относятся к разным вакансиям.");
      if(raw.slice(link?.length||0).replace(/\s+/g," ").trim().length<110) throw Error("Слишком короткий текст в блоке "+(i+1)+". Добавьте полное описание.");
      const id=embedded || (!i && firstId) || (batch?"txt-"+await digest(raw):jobs.find(v=>v.raw===raw)?.id || crypto.randomUUID());
      if(!ids.has(id) && !texts.has(raw)){input.push({id,raw,source:"text"});ids.add(id);texts.add(raw)}
    }
    if(!$("paste").open) return;
    if(batch){
      await night.launch(input);
      $("import").reset();return;
    }
    $("paste").close();
    await work("Подключаюсь к Ollama…",async signal=>{
      await ensureModel();
      let done=0;
      for(const [i,j] of input.entries()){
        progress("Анализ "+(i+1)+" из "+input.length);
        if(await processJob(j,signal)) done++;
      }
      $("import").reset();toast("Готово. Новых разборов — "+done);
    });
  }catch(err){report(err)}
  finally{submit.disabled=false;$("jobFile").disabled=false}
};
async function initPanel() {
  const {tabVacancy,fromTab}=await import("./live.mjs");
  const windowId=(await chrome.windows.getCurrent()).id;
  const selectionKey="selection:"+windowId;
  const follow=$("follow");
  const status=s=>{$("liveNote").textContent=s};
  const waiting=value=>{document.body.classList.toggle("awaiting",value)};
  const idle="Запуск откроется в отдельной вкладке. Боковую панель можно закрыть.";
  document.body.classList.add("plugin");
  $("live").hidden=false;

  $("filter").querySelector('[value="matches"]').hidden=false;
  lastScan??=await read("lastScan");
  if(lastScan?.key===scanKey()) {showMatches();showLibrary(true);render()}
  follow.checked=approved() && !night.unfinished() && $("filter").value!=="matches" && (await read("follow"))===true;
  let queue=[],running=false,timer,activeId="",lastTab="",currentId="";
  function showLibrary(show){
    document.body.classList.toggle("library",show);
    $("library").setAttribute("aria-expanded",String(show));
    if(show) window.scrollTo(0,0);
  }
  $("library").onclick=()=>{
    waiting(false);
    showLibrary(!document.body.classList.contains("library"));
  };
  function enqueue(item){
    queue=queue.filter(q=>q.id!==item.id);
    queue.push(item);
  }
  async function runQueue(){
    if(!queue.length || !approved() || running || busy() || document.querySelector("dialog[open]")) return;
    running=true;
    const items=queue;
    queue=[];
    const batch=items.length>1;
    const errors=[];
    try {
      await work("Читаю открытые вакансии…",async signal=>{
        await ensureModel();
        let done=0;
        for(const [index,item] of items.entries()){
          signal.throwIfAborted();
          currentId=item.id;
          progress("Вкладка "+(index+1)+" из "+items.length+" · читаю условия…");
          try{
            const job=item.job || await fromTab(item.tab,signal);
            if(excludedJob(job)){
              if(!batch){waiting(false);showLibrary(true);status("Работодатель в исключениях. Вакансия пропущена.")}
              continue;
            }
            progress(cfg.model+" · "+(index+1)+"/"+items.length+" · "+(job.title || "выделенный текст"));
            const fresh=await processJob(job,signal);
            done++;
            if(!batch && (!activeId || activeId===item.id || item.job)){
              waiting(false);
              showLibrary(false);
              status(fresh?"Разбор сохранён на этом компьютере.":"Открыт сохранённый разбор. Для обновления нажмите «Повторить разбор».");
              window.scrollTo(0,0);
            }
          }catch(e){
            if(signal.aborted) throw e;
            errors.push(item.id+" · "+e.message);
          }
        }
        if(batch){
          $("filter").value="all";$("type").value="";
          waiting(false);
          showLibrary(true);
          status("Обработано вкладок — "+done+" из "+items.length+".");
        }
        if(errors.length) warn(errors[0]+(errors.length>1?" Ещё ошибок — "+(errors.length-1)+".":""));
      });
    }finally{
      if(!batch && document.body.classList.contains("awaiting") && !queue.length){
        status("Разбор не завершён. Откройте карточку и нажмите «Текущая вакансия».");
      }
      running=false;currentId="";
      if(queue.length) runQueue().catch(report);
    }
  }
  livePanel={
    showLibrary,
    resume:()=>runQueue().catch(report),
    clear:()=>{queue=[];clearTimeout(timer);lastTab="";waiting(false);showLibrary(true);status("Обработка остановлена.")}
  };
  async function active(manual=false){
    if(scanning() || !approved() || (!manual && !follow.checked)) return;
    const [tab]=await chrome.tabs.query({windowId,active:true});
    if(scanning() || !approved()) return;
    const id=tabVacancy(tab?.url);
    activeId=id;
    if(!id){
      lastTab="";
      waiting(false);
      if(follow.checked) showLibrary(true);
      status(idle);
      if(manual) warn("Текущая вкладка не является карточкой вакансии hh.ru.");
      return;
    }
    const key=tab.id+"/"+id;
    if(!manual && (!follow.checked || lastTab===key || currentId===id)) return;
    if(!manual && tab.status==="loading") return;
    lastTab=key;
    waiting(selected!==id);
    showLibrary(false);
    status("Вакансия № "+id+" · "+(controller?"в очереди":"обрабатывается"));
    enqueue({id,tab});
    await runQueue();
  }
  function changed(){
    clearTimeout(timer);
    timer=setTimeout(()=>active().catch(report),350);
  }
  chrome.tabs.onActivated.addListener(info=>{if(info.windowId===windowId) changed()});
  chrome.tabs.onUpdated.addListener((tabId,change,tab)=>{
    if(tab.windowId!==windowId || !tab.active) return;
    if(change.status==="loading") lastTab="";
    if(change.url || change.status==="complete") changed();
  });
  follow.onchange=async()=>{
    await store.set({follow:follow.checked});
    if(follow.checked && $("filter").value==="matches") {$("filter").value="all";render()}
    lastTab="";
    if(follow.checked) changed();
    else {waiting(false);status("Авторазбор выключен. Выберите вкладку или запустите разбор всех открытых вакансий.");}
  };
  $("readTab").onclick=()=>active(true).catch(report);
  $("batch").onclick=async()=>{
    try{
      const tabs=await chrome.tabs.query({windowId,url:"https://*.hh.ru/vacancy/*"});
      for(const tab of tabs){
        const id=tabVacancy(tab.url);
        if(id && !tab.discarded) enqueue({id,tab});
      }
      if(!queue.length) throw Error("Нет загруженных вакансий. Откройте карточки hh.ru в отдельных вкладках этого окна.");
      await runQueue();
    }catch(e){report(e)}
  };
  async function selectedText(job){
    if(!job) return;
    await chrome.storage.session.remove(selectionKey);
    clearTimeout(timer);
    enqueue({id:job.id,job});
    await runQueue();
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="session" && changes[selectionKey]?.newValue) selectedText(changes[selectionKey].newValue).catch(report);
  });
  for(const d of document.querySelectorAll("dialog")) d.addEventListener("close",livePanel.resume);
  document.querySelector("#import").addEventListener("submit",()=>{waiting(false);showLibrary(false)});
  const selection=(await chrome.storage.session.get(selectionKey))[selectionKey];
  status(lastScan?.key===scanKey()?"Подходящих в подборке — "+visibleRows().length+". Новый запуск пропустит уже просмотренные за сутки.":idle);
  if(selection) await selectedText(selection);
  else if(follow.checked) await active();
  else showLibrary(true);
}

async function init(){
  const data=ext?await store.get(null):Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith("job:")).map(k=>[k,decode(k,localStorage.getItem(k))]));
  for(const [key,j] of Object.entries(data)){
    if(!key.startsWith("job:")) continue;
    if(!j?.id || typeof j.raw!=="string" || j.a && typeof j.a.title!=="string"){
      damaged.add(key);continue;
    }
    if(j.a) j.letter??=j.a.letter||"";
    jobs.push(j);manualJobs.set(j.id,j);
  }
  for(const j of await db.markedJobs()){
    if(!contexts.has(j.run)) contexts.set(j.run,(await db.getRun(j.run))?.cfg);
    if(!jobs.some(old=>old.id===j.id)) jobs.push(j);
  }
  if(panel) document.body.classList.add("plugin");
  render();await detect();
  planner=await setupPlanner({getCfg:()=>cfg,commit,read,store,ext,panel,report,toast,modal,sync,detect});
  reports=setupReports({manual,ranking,openJob,modal,report,excludedJob});
  night=await setupNight({ext,store,read,config:()=>({...cfg,excludedCompanies:[...excluded.values()]}),ready:approved,sync,manual,version,report,toast,reports,onResults:loadResults,beforeStart:()=>{
    $("follow").checked=false;livePanel?.clear();
  }});
  if(ext){
    chrome.storage.onChanged.addListener((changes,area)=>{
      if(area!=="local") return;
      if(changes.settings) external(changes.settings.newValue);
      if(changes.excludedCompanies) replaceCompanies(changes.excludedCompanies.newValue);
      if(changes.templates) planner.templates(changes.templates.newValue);
      if(changes.follow?.newValue===false) $("follow").checked=false;
    });
  }else window.addEventListener("storage",e=>{
    if(e.key==="settings") external(decode(e.key,e.newValue));
    if(e.key==="excludedCompanies") replaceCompanies(decode(e.key,e.newValue));
    if(e.key==="templates") planner.templates(decode(e.key,e.newValue));
  });
  if(panel) await initPanel();
  planner.refresh();render();
  if(damaged.size) warn("Есть повреждённые записи — "+damaged.size+". Они оставлены на диске. Остальные данные доступны.");
  await night.resumeRoute();
}
init().catch(report);
