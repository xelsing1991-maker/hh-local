import * as db from "./archive.mjs";
import {analyze,models} from "./model.mjs";
import {searches,vacancyUrl,evaluate,companyKey,matchStatus} from "./hh.mjs";

const pause=message=>Object.assign(Error(message),{pause:true});
export function groupsFor(cfg,inputs){
  if(inputs) return [{ids:inputs.map(j=>j.id),more:false,page:0}];
  return searches(cfg).map(({remote,url})=>({remote,url,ids:[],page:0,more:true}));
}
function wait(ms,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(signal.reason)};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve()},ms);
    signal.addEventListener("abort",stop,{once:true});
  });
}
export async function digest(text){
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
async function fingerprint(j){
  if(!j.company || !j.title || !j.description) return "";
  const remote=j.formats?.includes("Удалённо") || j.mode==="Удалённо";
  let text=[j.title,j.company,remote?"":j.city,j.salary,j.description].join("|").toLowerCase();
  if(remote && j.city?.length>2) text=text.replaceAll(j.city.toLowerCase(),"");
  return digest(text.replace(/\s+/g," ").trim());
}
function nextGroup(r){
  for(let n=0;n<r.groups.length;n++){
    const g=r.groups[r.cursor];
    if(g.ids.length || g.more) return g;
    r.cursor=(r.cursor+1)%r.groups.length;
  }
}
function selectNext(r,g){
  const id=g.ids[0];
  if(id) return {id,url:vacancyUrl(id),kind:"job",page:g.page,searchUrl:g.lastPage||""};
  const u=new URL(g.url);
  u.searchParams.set("page",String(g.page));
  u.searchParams.set("order_by","publication_time");
  return {id:"page-"+r.cursor+"-"+g.page,url:u.href,kind:"page",page:g.page+1};
}
function shift(r,g){
  g.ids.shift();
  r.current=null;
  r.cursor=(r.cursor+1)%r.groups.length;
}
export async function execute(run,{signal,progress,version,manual}){
  const cfg=run.cfg,live=run.source==="hh";
  const excluded=new Set((cfg.excludedCompanies||[]).map(companyKey).filter(Boolean));
  const past=await db.visits(run.id);
  const seen=new Set(past.filter(e=>e.status!=="pending").map(e=>e.id));
  if(run.current) delete run.current.modelRetry;
  const prints=new Map(past.filter(e=>e.fingerprint && e.status!=="error").map(e=>[e.fingerprint,e.id]));
  let source,previousStep=performance.now();
  const say=message=>progress(run,message);
  const point=async message=>{await db.checkpoint(run);say(message)};
  const finish=async(reason,state="done")=>{
    run.reason=reason;run.state=state;
    if(state==="done") run.ended=Date.now();
    await point(reason);
  };
  async function complete(g,status,reason,data={},candidate){
    const event={...run.current,...data,status,reason};
    const now=performance.now();
    run.activeMs=(run.activeMs||0)+Math.round(now-previousStep);previousStep=now;
    if(status==="match") run.matches.push(event.id);
    if(status==="review") run.review.push(event.id);
    run.counts[status]++;
    run.consecutive=status==="error"?run.consecutive+1:0;
    run.lastUrl=event.url;
    seen.add(event.id);
    shift(run,g);
    await db.record(run,event,candidate);
    say(reason);
    if(run.consecutive>=3 && db.doneCount(run)<run.limit && run.groups.some(group=>group.more || group.ids.length)){
      throw pause("Три ошибки подряд. Проверьте HH и Ollama. Продолжение с ближайшей необработанной карточки.");
    }
  }
  async function searchPage(g){
    const step=run.current;
    await db.checkpoint(run,{...step,status:"pending",title:"Страница выдачи "+step.page});
    say("Выдача · "+(g.remote?"Россия":cfg.city)+" · страница "+step.page);
    const page=await source.navigate(step.url);
    signal.throwIfAborted();
    const signature=page.ids.join(",");
    const repeated=!!signature && signature===g.signature;
    g.signature=signature;g.page++;g.lastPage=page.url;
    g.more=!!page.more && !repeated && !!page.ids.length && g.page<1000;
    const queued=new Set(run.groups.flatMap(group=>group.ids));
    for(const id of page.ids) if(!seen.has(id) && !queued.has(id)) g.ids.push(id);
    run.pages++;run.lastUrl=page.url;run.current=null;
    if(!g.ids.length) run.cursor=(run.cursor+1)%run.groups.length;
    await db.checkpoint(run,{...step,url:page.url,status:"page",title:(g.remote?"Удалённо":"Город "+cfg.city)+" · страница "+step.page,reason:repeated?"Повтор страницы, выдача завершена":"Ссылок — "+page.ids.length});
    say("Страница сохранена");
    await wait(1100,signal);
  }
  async function handle(g){
    const step=run.current,id=step.id;
    const prev=manual.get(id);
    if(live && !step.reserved){
      const [last,marker]=await Promise.all([db.lastView(id),db.shelfEntry(id)]);
      const cutoff=Date.now()-run.skipDays*86400000;
      if(seen.has(id) || db.worthSaving(prev) || marker?.marked || prev?.a && prev.time>cutoff ||
          last && (last.run===run.id || last.time>cutoff)){
        run.prior++;seen.add(id);shift(run,g);
        return;
      }
    }
    const slot=await db.reserve(run);
    if(slot==="limit") throw pause("На сегодня использованы 1000 мест. Продолжите в следующие местные сутки.");
    if(slot==="seen"){run.prior++;seen.add(id);shift(run,g);return}
    let job;
    if(!live || step.staged) job=await db.input(run.id,id);
    else{
      say("Открываю вакансию № "+id);
      let view;
      try{view=await source.navigate(step.url,id)}
      catch(e){
        signal.throwIfAborted();
        if(e.pause) throw e;
        await complete(g,"error",e.message);
        return;
      }
      signal.throwIfAborted();
      step.url=view.url;
      if(view.closed){await complete(g,"skip","В архиве или закрыта");return}
      job=view.job;
      step.title=job.title;step.company=job.company;step.salary=job.salary;
      const hash=await fingerprint(job);
      if(hash && prints.has(hash)){
        await complete(g,"skip","Повтор описания вакансии № "+prints.get(hash));return;
      }
      step.fingerprint=hash;
      delete job.description;
      await db.stageJob(run,job);
    }
    signal.throwIfAborted();
    if(!job?.raw){
      if(live && step.staged){
        delete step.staged;
        await point("Сохранённое описание недоступно. Повторно открываю текущий URL.");
        return;
      }
      await complete(g,"error","Нет текста вакансии. Добавьте её повторно из исходного файла.");
      return;
    }
    if(excluded.has(companyKey(job.company))){
      await complete(g,"skip","Исключённый работодатель",{excluded:true,title:job.title,company:job.company,city:job.city,salary:job.salary});
      return;
    }
    say(cfg.model+" · "+(job.title||"разбор описания")+" · "+(db.doneCount(run)+1)+" из "+run.limit);
    let a;
    try{
      a=prev?.a && prev.version===version(cfg) && prev.raw===job.raw ? prev.a : await analyze(job,cfg,signal);
    }catch(e){
      signal.throwIfAborted();
      if(e.ollama){
        if(!step.modelRetry && e.retry){
          step.modelRetry=true;
          await point(e.message+" Повтор через 15 секунд с сохранённым текстом.");
          await wait(15000,signal);return;
        }
        throw pause(e.message+" Карточка сохранена. Проверьте Ollama и нажмите «Продолжить».");
      }
      await complete(g,"error",e.message);return;
    }
    signal.throwIfAborted();
    if(excluded.has(companyKey(a.company))){
      await complete(g,"skip","Исключённый работодатель",{excluded:true,title:a.title,company:a.company,city:a.city,salary:a.salary,mode:a.mode});
      return;
    }
    const candidate={...job,run:run.id,time:Date.now(),a,letter:a.letter,version:version(cfg),saved:false};
    const r=evaluate(candidate,cfg);
    const status=matchStatus(r);
    const reason=(r.why.length?r.why.join(" · "):!r.pass?"Балл ниже "+cfg.score:r.check.join(" · ")) || a.verdict;
    if(step.fingerprint) prints.set(step.fingerprint,id);
    await complete(g,status,reason,{title:a.title,company:a.company,score:r.score,salary:a.salary,city:a.city,mode:a.mode,verdict:a.verdict},r.pass?candidate:null);
  }
  try{
    run.state="running";run.reason="";run.consecutive=0;
    await point("Подключаюсь к локальной модели");
    const available=await models(signal);
    signal.throwIfAborted();
    if(!available.includes(cfg.model)) throw pause("Запустите локальную Ollama с моделью "+cfg.model+" и продолжите очередь.");
    if(live){
      if(location.protocol!=="chrome-extension:") throw pause("Веб-версия работает с локальными текстами. Для поиска откройте расширение.");
      const {browserSource}=await import("./discovery.mjs");
      source=await browserSource(run,signal,async reason=>{
        await point(reason+" Одно обновление без кеша.");
      });
    }
    while(db.doneCount(run)<run.limit){
      signal.throwIfAborted();
      const g=nextGroup(run);
      if(!g) return await finish(live?"Выдача закончилась. Отчёт готов.":"Все доступные тексты обработаны. Отчёт готов.");
      run.current??=selectNext(run,g);
      if(run.current.kind==="page") await searchPage(g);
      else{
        const before=db.doneCount(run);
        await handle(g);
        if(live && db.doneCount(run)>before && db.doneCount(run)<run.limit) await wait(1200,signal);
      }
    }
    await finish(live?"Лимит запуска достигнут. Отчёт готов.":"Все доступные тексты обработаны. Отчёт готов.");
  }catch(e){
    // Данные шага менялись в памяти. При сбое берём последнюю успешную транзакцию.
    const committed=await db.getRun(run.id);
    if(!committed || committed.state==="done") return;
    if(signal.aborted && signal.reason==="unload") return;
    run=committed;
    await finish(signal.aborted?"Пауза по вашей команде. Очередь и текущая карточка сохранены.":e.message||"Сбой обработки.","paused");
  }finally{await source?.close().catch(()=>{})}
}
