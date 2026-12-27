import * as db from "./archive.mjs";
import {vacancyUrl,companyKey,matchStatus,matchLabels} from "./hh.mjs";
import {describe} from "./planner.mjs";

const $=id=>document.getElementById(id);
export const stamp=t=>new Date(t).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
const label={created:"Ожидает запуска",running:"Идёт анализ",paused:"На паузе",done:"Отчёт готов",
  ...matchLabels,skip:"Пропуск",error:"Ошибка",page:"Выдача",pending:"Не завершена",stopped:"Остановлена"};
const badge={match:"good",review:"maybe",error:"bad",pending:"maybe"};
const safe=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function link(url,caption){
  if(!/^https:\/\/(?:[\w-]+\.)*hh\.ru\/(?:vacancy\/\d+|search\/vacancy)/i.test(url||"")) return "";
  return '<a target="_blank" rel="noopener noreferrer" href="'+safe(url)+'">'+safe(caption||url)+'</a>';
}
function numbers(run){
  const c=run.counts;
  return [["Разобрано",db.analyzedCount(run)],["Подходят",c.match],["Уточнить",c.review],["Отсеяны",c.rejected],["Пропуски",c.skip],["Ошибки",c.error]]
    .map(([k,v])=>'<div><b>'+v+'</b><small>'+k+'</small></div>').join("");
}
function comparison(run,previous){
  if(!previous) return "";
  const previousIds=new Set(previous.matches||[]);
  const additions=run.matches.filter(id=>!previousIds.has(id)).length;
  const delta=run.counts.match-previous.counts.match;
  const criteria=cfg=>JSON.stringify(Object.keys(cfg).sort()
    .filter(k=>k!=="excludedCompanies" || cfg[k]?.length)
    .map(k=>[k,k==="excludedCompanies"?cfg[k].map(companyKey).sort():cfg[k]]));
  const differs=criteria(previous.cfg)!==criteria(run.cfg);
  const oldTotal=db.analyzedCount(previous),total=db.analyzedCount(run);
  const rate=n=>n.toLocaleString("ru-RU",{maximumFractionDigits:1});
  const change=total && oldTotal?" · доля подходящих "+rate(previous.counts.match*100/oldTotal)+"% → "+rate(run.counts.match*100/total)+"%":"";
  return '<div class="compare"><b>По сравнению с запуском '+stamp(previous.started)+'</b> · подходящих '+previous.counts.match+" → "+run.counts.match+
    " ("+(delta>0?"+":"")+delta+")"+change+'<br>Новых совпадений — '+additions+
    (differs?' · <strong>Настройки запусков отличаются</strong>':"")+'</div>';
}
const byScore=(a,b)=>b.score-a.score || b.time-a.time;
const available=v=>!v.removed && !v.note;
function bestOf(events,download=false){
  const valid=events.filter(available);
  const ready=valid.filter(v=>v.status==="match");
  const best=(ready.length?ready:valid.filter(v=>v.status==="review")).sort(byScore).slice(0,3);
  if(!best.length) return "";
  const heading=ready.length?"Сначала посмотреть":"Нужно уточнить перед откликом";
  const rows=best.map(v=>{
    const tag=download?"div":"button";
    return "<"+tag+' class="leader"'+(download?"":' data-view="'+safe(v.id)+'"')+'>'+
      '<span class="chip '+badge[v.status]+'">'+v.score+'</span><span class="grow"><b>'+safe(v.title)+'</b><small>'+
      safe([v.company,v.mode].filter(Boolean).join(" · "))+'</small><small>'+safe(v.salary||"Зарплата не указана")+
      '</small></span>'+(download?link(v.url,"На HH"):'<span aria-hidden="true">↗</span>')+"</"+tag+">";
  });
  return '<h3>'+heading+'</h3><div class="leaders">'+rows.join("")+'</div>';
}
function overview(r,previous){
  const records=r.source==="manual"?"Сохранённые разборы":stamp(r.started)+" — "+stamp(r.ended||r.updated)+" · "+label[r.state];
  const info=r.source==="manual"?"":'<p>'+safe(r.cfg.goal)+'</p><small>'+safe(describe(r.cfg))+' · '+safe(r.cfg.model)+'</small>';
  const tracking=r.source==="manual"?"":'<small>Обработано '+db.doneCount(r)+' из '+r.limit+' · страниц '+r.pages+' · уже просмотрено '+r.prior+' · обновлений без кеша '+r.reloads+'</small>';
  return '<p><b>'+records+'</b></p>'+info+'<div class="totals">'+numbers(r)+'</div>'+tracking+comparison(r,previous)+'<p>'+safe(r.reason||"")+'</p>';
}
export function displayRun(run,message,live){
  $("monitor").hidden=!run;
  if(!run) return;
  const count=db.doneCount(run);
  $("runTitle").textContent=label[run.state]+" · "+count+" / "+run.limit;
  $("runStamp").textContent=stamp(run.started)+" · "+(run.source==="hh"?"hh.ru":"Локальные тексты")+" · "+run.cfg.model;
  $("meter").max=run.limit;$("meter").value=count;
  $("runNumbers").innerHTML=numbers(run);
  const rate=run.activeMs?Math.round(count*3600000/run.activeMs):0;
  const eta=count>=3 && live && rate>0?new Date(Date.now()+(run.limit-count)*3600000/rate).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"}):"";
  $("runTiming").textContent=["Страниц "+run.pages,"уже просмотрено "+run.prior,"обновлений "+run.reloads,count>=3 && rate?rate+" вакансий/ч":"",eta?"примерно до "+eta+" при текущем темпе":""].filter(Boolean).join(" · ");
  $("runStatus").textContent=message||run.reason||"Запуск сохранён на устройстве.";
  const url=run.current?.url || run.lastUrl;
  $("runLink").hidden=!url;
  if(url){
    $("runLink").href=url;
    $("runLink").textContent=(run.current?"Текущая":"Последняя")+" страница · "+url;
  }
  $("pauseRun").hidden=!live;
  $("resume").hidden=live || run.state==="done";
  $("finishRun").hidden=live || run.state==="done";
}
function row(v,download=false){
  const title=v.title || (v.kind==="page"?"Страница "+v.page:"Вакансия "+(/^\d+$/.test(v.id)?"№ "+v.id:""));
  const canOpen=!download && !v.removed && (v.status==="match" || v.status==="review" || v.manual);
  return '<div class="visit"><div class="row flow"><span class="chip '+(badge[v.status]||"")+'">'+label[v.status]+
    (v.score!=null?" · "+v.score:"")+'</span>'+(v.note?'<span class="chip maybe">'+safe(v.note)+'</span>':"")+'<b class="grow">'+safe(title)+'</b><small>'+stamp(v.time)+'</small></div>'+
    '<small>'+safe([v.company,v.mode,v.salary].filter(Boolean).join(" · "))+'</small><p>'+safe(v.reason)+'</p>'+
    (v.status==="rejected" && v.verdict && v.verdict!==v.reason?'<small>'+safe(v.verdict)+'</small>':"")+
    '<div class="row flow">'+(canOpen?'<button class="link" data-view="'+safe(v.id)+'">Открыть разбор</button>':"")+
    link(v.url,v.kind==="page"?"Выдача HH ↗":v.url)+(v.searchUrl?link(v.searchUrl,"Страница "+v.page+" ↗"):"")+'</div></div>';
}
async function download(run,events,lookup,previous){
  const content=['<!doctype html><html lang="ru"><meta charset="utf-8"><title>Вектор · Отчёт '+stamp(run.started)+'</title>',
    '<style>body{font:16px/1.5 system-ui;color:#18344c;max-width:1000px;margin:auto;padding:3vw}a{color:#1556cb;overflow-wrap:anywhere}small{color:#506478}.row,.totals{display:flex;flex-wrap:wrap;gap:12px}.grow{flex:1}.totals{justify-content:space-between;padding:18px;background:#eff5fc}.totals b{font-size:26px;display:block}.visit,article{padding:16px 0;border-bottom:1px solid #d5e0ec;break-inside:avoid}p{white-space:pre-line;overflow-wrap:anywhere}.chip{font-weight:bold}.good{color:#087958}.maybe{color:#965212}.bad{color:#ad3525}article p:last-child{padding:15px;background:#f3f6f9}.compare{border-left:3px solid #1556cb;padding:10px 15px;margin-top:12px}.leader{display:flex;align-items:center;gap:12px;padding:8px 0}.leader small{display:block}</style>',
    '<body><h1>Вектор · Отчёт по вакансиям</h1>',overview(run,previous),bestOf(events,true)];
  for(const [type,head] of [["match","Подходят"],["review","Нужно уточнить"]]){
    const rows=events.filter(v=>v.status===type && !v.removed).sort((a,b)=>b.score-a.score);
    if(!rows.length) continue;
    content.push("<h2>"+head+"</h2>");
    for(const v of rows){
      const job=await lookup(v.id);
      content.push("<article>",row(v,true));
      if(job?.a) content.push("<p>"+safe([job.a.verdict,job.a.question,job.a.replyNeeds].filter(Boolean).join("\n"))+"</p><p>"+safe(job.letter)+"</p>");
      content.push("</article>");
    }
  }
  content.push("<h2>История просмотра</h2>",...events.map(v=>row(v,true)),"</body></html>");
  const url=URL.createObjectURL(new Blob(content,{type:"text/html;charset=utf-8"}));
  const a=document.createElement("a");
  a.href=url;a.download="Вектор — "+stamp(run.started).replace(/[,:]/g,"-")+".html";
  a.click();setTimeout(()=>URL.revokeObjectURL(url),20000);
}
export function setupReports({manual,ranking,openJob,modal,report,excludedJob}){
  let run,events=[],page=0,request=0,history=[],previous,additions=new Set();
  const size=25;
  let previousPosition=null;
  const lookup=(r,id)=>r.source==="manual"?manual().find(j=>j.id===id):db.card(r.id,id);
  function paint(){
    const type=$("visitType").value,q=$("visitQuery").value.toLowerCase().trim();
    const rows=events.filter(v=>(type==="all" || type===v.status || type==="pending" && v.status==="stopped" || type==="new" && additions.has(v.id)) &&
      (!$("hasPay").checked || /\d/.test(v.salary||"")) &&
      (!q || [v.url,v.title,v.company,v.reason,v.id,v.verdict,v.city,v.mode,v.salary].join(" ").toLowerCase().includes(q)));
    if(["match","review","new"].includes(type)) rows.sort(byScore);
    page=Math.max(0,Math.min(page,Math.ceil(rows.length/size)-1));
    $("leaders").hidden=!$("leaders").childElementCount || q!=="" || $("hasPay").checked || !["match","review"].includes(type) || page!==0 || type!==$("leaders").dataset.type;
    $("visits").innerHTML=rows.slice(page*size,(page+1)*size).map(v=>row(v)).join("")||'<p class="empty">В этом разделе записей нет.</p>';
    $("pageInfo").textContent=rows.length?(page*size+1)+"–"+Math.min(rows.length,(page+1)*size)+" из "+rows.length:"0 записей";
    $("backPage").disabled=!page;$("nextPage").disabled=(page+1)*size>=rows.length;
  }
  function manualView(){
    const rows=manual().map(j=>{
      const r=j.a && ranking(j);
      return {id:j.id,title:j.a?.title,company:j.a?.company,salary:j.a?.salary,mode:j.a?.mode,city:j.a?.city,time:j.time,url:vacancyUrl(j.id),manual:true,
        status:r?matchStatus(r):"error",reason:j.error || r?.why[0] || r?.check[0] || j.a?.verdict,score:r?.score};
    });
    const counts={match:0,review:0,rejected:0,error:0,skip:0};
    for(const v of rows) counts[v.status]++;
    return [{source:"manual",counts,started:Date.now()},rows];
  }
  async function load(id,reset=true){
    const token=++request;
    if(reset) previousPosition=null;
    const [current,items]=id==="manual"?manualView():await Promise.all([db.getRun(id),db.visits(id)]);
    if(token!==request) return;
    if(!current) throw Error("Сохранённый запуск не найден. Выберите другой отчёт.");
    const complete=r=>r.state==="done" && !r.partial && !r.endedEarly && !r.reason?.startsWith("Завершено вручную") && db.analyzedCount(r)>0;
    const prior=complete(current) && history.find(r=>r.started<current.started && r.source===current.source && complete(r));
    const [prev,marks]=await Promise.all([prior?db.getRun(prior.id):null,db.markedEntries()]);
    // В старых записях индекса нет отметок. Читаем только нужные для этого отчёта карточки.
    const ids=new Set(items.map(v=>v.id));
    const flagged=await Promise.all(marks.filter(p=>ids.has(p.id)).map(p=>p.hidden==null?db.card(p.run,p.id):p));
    const notes=new Map();
    for(const j of [...manual(),...flagged]){
      if(j?.delivery) notes.set(j.id,"Отклик отмечен");
      else if(j?.hidden && !notes.has(j.id)) notes.set(j.id,"Скрыта");
    }
    for(const v of items) v.note=notes.get(v.id) || (excludedJob(v)?"Компания исключена":"");
    if(token!==request) return;
    run=current;previous=prev;events=items.sort((a,b)=>b.time-a.time);
    const older=new Set(prev?.matches||[]);
    additions=new Set(prev?(run.matches||[]).filter(key=>!older.has(key)):[]);
    $("summary").innerHTML=overview(run,prev);
    $("newMatches").hidden=!prev;
    $("newMatches").textContent="Новые совпадения · "+additions.size;
    $("leaders").innerHTML=bestOf(events);
    $("leaders").dataset.type=events.some(v=>available(v) && v.status==="match")?"match":"review";
    if(reset){
      $("visits").scrollTop=0;
      $("visitType").value=$("leaders").childElementCount?$("leaders").dataset.type:run.counts.match?"match":run.counts.review?"review":"all";
      $("visitQuery").value="";$("hasPay").checked=false;page=0;
    }
    paint();
  }
  async function show(id){
    history=await db.runs(10000);
    const options=history.map(r=>new Option(stamp(r.started)+" · "+r.counts.match+" подходят · "+r.goal.slice(0,52),r.id));
    options.push(new Option("Сохранённые вручную","manual"));
    $("runList").replaceChildren(...options);
    if(id && options.some(option=>option.value===id)) $("runList").value=id;
    await load($("runList").value||"manual");
    if(!$("reports").open) modal("reports");
    $("reports").scrollTop=0;
  }
  $("runList").onchange=()=>load($("runList").value).catch(report);
  $("visitType").onchange=$("hasPay").onchange=$("visitQuery").oninput=()=>{page=0;$("visits").scrollTop=0;paint()};
  $("backPage").onclick=()=>{page--;paint();$("visits").scrollTop=0};
  $("nextPage").onclick=()=>{page++;paint();$("visits").scrollTop=0};
  $("history").onclick=()=>show().catch(report);
  $("leaders").onclick=$("visits").onclick=async e=>{
    const id=e.target.closest("[data-view]")?.dataset.view;
    if(!id) return;
    try{
      const selected=run,job=await lookup(selected,id);
      if(selected!==run || !$("reports").open) return;
      if(!job) throw Error("Сохранённый разбор был удалён. Ссылка осталась в истории.");
      previousPosition={id:run.id||"manual",top:$("reports").scrollTop,list:$("visits").scrollTop};
      $("reports").close();openJob(job,run.cfg);
    }catch(err){report(err)}
  };
  $("downloadReport").onclick=async()=>{
    $("downloadReport").disabled=true;
    const current=run;
    try{await download(current,events,id=>lookup(current,id),previous)}
    catch(e){report(e)}
    finally{$("downloadReport").disabled=false}
  };
  async function back(id){
    if(previousPosition?.id!==id || $("runList").value!==id) return show(id);
    const pos=previousPosition;
    await load(id,false);
    modal("reports");
    $("reports").scrollTop=pos.top;
    $("visits").scrollTop=pos.list;
  }
  return {show,back,refresh:(id=$("runList").value)=>{
    if($("reports").open && $("runList").value===id) load(id,false).catch(report);
  }};
}
