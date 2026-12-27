import * as db from "./archive.mjs";
import {execute,groupsFor} from "./runner.mjs";
import {displayRun} from "./reports.mjs";

const $=id=>document.getElementById(id);
const lockName=id=>"vector-night-"+id;
const held=async id=>(await navigator.locks.query()).held.some(item=>item.name===lockName(id));
const route=()=>location.hash.match(/^#run-([0-9a-f-]{36})$/)?.[1];
export async function setupNight({ext,store,read,config,ready,sync,manual,version,report,toast,reports,onResults,beforeStart}){
  const bus=new BroadcastChannel("vector-runs");
  let active=await db.latest(),running=false,controller,leaving=false,runnerTab,starting=false;
  async function once(action){
    if(starting || running) throw Error("Очередь уже запускается или выполняется.");
    starting=true;sync();
    try{return await action()}
    finally{starting=false;sync()}
  }
  const settings=await read("nightOptions")||{};
  const savedLimit=Number(settings.limit ?? await read("scanLimit"));
  $("amount").value=Number.isInteger(savedLimit) && savedLimit>0 && savedLimit<=1000?savedLimit:20;
  $("skipDays").value=settings.skipDays || 7;
  if(!$("skipDays").value) $("skipDays").value=7;
  $("stayAwake").checked=!!settings.stayAwake;
  $("awakeLabel").hidden=!ext;
  $("discover").hidden=!ext;
  $("localRun").hidden=ext;
  $("launchHint").textContent=ext?"До 1000 за местные сутки. Оставьте вкладку отчёта, Chrome и Ollama открытыми.":"Веб-панель работает с текстами и TXT. Для открытия вакансий по очереди нужен плагин Chrome.";
  async function quota(){
    const n=await db.todayCount();
    $("dayQuota").textContent="Сегодня использовано "+n+" из 1000 · сброс в 00:00";
  }
  await quota();
  $("nightPreset").onclick=()=>{
    $("amount").value=1000;
    if(ext) $("stayAwake").checked=true;
    $("amount").focus();
  };
  const display=(message="")=>{
    displayRun(active,message,running);
    document.body.classList.toggle("monitoring",!!running && !!route());
    if(route() && active) document.title=(running?db.doneCount(active)+" / "+active.limit:active.state==="done"?"Отчёт":"Очередь")+" · Вектор";
    sync();
  };
  async function restore(){
    if(!active) return;
    running=await held(active.id);
    if(!running && active.state==="running") active={...active,state:"paused",reason:"Работа прервалась. Продолжите с последнего сохранённого шага."};
    if(active.state==="done") running=false;
    display();
    if(!running) await onResults(active,false);
  }
  async function assignPower(on){
    if(!ext) return;
    if(on){
      const tab=await chrome.tabs.getCurrent();
      runnerTab=tab?.id;
      if(runnerTab!=null) await chrome.tabs.update(runnerTab,{autoDiscardable:false});
      if(active.stayAwake){
        await chrome.storage.session.set({awakeTab:runnerTab});
        chrome.power.requestKeepAwake("system");
      }
    }else{
      if(active?.stayAwake){
        chrome.power.releaseKeepAwake();
        await chrome.storage.session.remove("awakeTab");
      }
      if(runnerTab!=null) await chrome.tabs.update(runnerTab,{autoDiscardable:true}).catch(()=>{});
      runnerTab=null;
    }
  }
  function broadcast(message,final=false){
    display(message);
    bus.postMessage({id:active.id,message,final});
    if(final) quota().catch(report);
    if(ext && final){
      const badge=active.state==="done"?String(active.counts.match):"Ⅱ";
      chrome.action.setBadgeText({text:badge}).catch(()=>{});
    }
  }
  async function start(id,explicit=false){
    if(controller || leaving) return;
    await navigator.locks.request(lockName(id),{ifAvailable:true},async lock=>{
      active=await db.getRun(id);
      if(!active) throw Error("Нет сохранённого запуска.");
      if(!lock){running=active.state!=="done";display(running?"Анализ уже выполняется в другой вкладке.":active.reason);return}
      if(active.state==="done" || active.state==="paused" && !explicit){
        running=false;display();await onResults(active,false);return;
      }
      const last=await db.latest();
      if(last?.id!==id) throw Error("Откройте последний запуск из истории.");
      await navigator.locks.request("vector-work",{ifAvailable:true},async work=>{
        if(!work){running=false;display("Завершите текущую задачу в другой вкладке и продолжите.");return}
        controller=new AbortController();running=true;beforeStart();
        broadcast("Восстанавливаю очередь…");
        try{
          await assignPower(true);
          if(ext) await chrome.action.setBadgeText({text:""});
          await execute(active,{signal:controller.signal,version,manual:new Map(manual().map(j=>[j.id,j])),
            progress:(run,message)=>{active=run;broadcast(message)}
          });
        }catch(e){
          active=await db.getRun(id);
          if(active.state!=="done" && !leaving){
            active.state="paused";active.reason=e.message;
            await db.checkpoint(active);
          }
          report(e);
        }finally{
          await assignPower(false).catch(report);
          controller=null;running=false;
          if(!leaving){
            active=await db.getRun(id);
            broadcast(active.reason,true);
            await onResults(active,true);
            if(active.state==="done" && !document.querySelector("dialog[open]")) await reports.show(id);
            else reports.refresh(id);
          }
        }
      });
    });
  }
  async function open(id,explicit=false){
    if(ext && !route()){
      // Только вкладка, получившая блокировку, может изменить сохранённую очередь.
      const page=explicit?"index.html?resume=1":"index.html";
      await chrome.tabs.create({url:chrome.runtime.getURL(page+"#run-"+id)});
      return;
    }
    history.replaceState(null,"","#run-"+id);
    await start(id,explicit);
  }
  async function launch(inputs){
    if(!ready()) throw Error("Проверьте параметры и примените план перед запуском.");
    if(!$("amount").validity.valid) throw Error("Укажите целый лимит от 1 до 1000 в параметрах запуска. Введённый текст сохранён в форме.");
    const cfg=config();
    const settings={limit:$("amount").valueAsNumber,skipDays:Number($("skipDays").value),stayAwake:ext && $("stayAwake").checked};
    if(!Number.isInteger(settings.limit) || settings.limit<1 || settings.limit>1000) throw Error("Лимит от 1 до 1000.");
    let run;
    await navigator.locks.request("vector-launch",async()=>{
      const previous=await db.latest();
      if(previous && previous.state!=="done"){
        active=previous;await restore();
        throw Error("Уже есть незаконченная очередь. Нажмите «Продолжить» или «Завершить».");
      }
      let prior=0;
      if(inputs){
        const today=await db.todayIds();
        const incoming=inputs.length;
        inputs=inputs.filter(j=>!today.has(j.id));
        prior=incoming-inputs.length;
        if(!inputs.length) throw Error("Все эти вакансии уже обработаны сегодня. Откройте «История и отчёты».");
        if(inputs.length>settings.limit) throw Error("Новых вакансий — "+inputs.length+". Увеличьте лимит запуска или сократите подборку. Текст оставлен в форме.");
      }
      if(await db.todayCount()>=1000 && !inputs) throw Error("Дневной лимит 1000 вакансий исчерпан.");
      const spec={...settings,prior,limit:inputs?inputs.length:settings.limit,source:inputs?"text":"hh"};
      await store.set({nightOptions:settings,follow:false});
      beforeStart();
      run=await db.createRun(cfg,groupsFor(cfg,inputs),spec,inputs);
      active=run;display();bus.postMessage({id:run.id,message:"Очередь создана."});
    });
    if($("paste").open) $("paste").close();
    await open(run.id);
  }
  const startNew=inputs=>once(()=>launch(inputs));
  $("discover").onclick=()=>startNew().catch(report);
  $("localRun").onclick=()=>{$("useRun").checked=true;$("add").click()};
  $("openReport").onclick=()=>reports.show(active?.id).catch(report);
  $("pauseRun").onclick=()=>{
    if(controller) controller.abort();
    else if(active) bus.postMessage({pause:active.id});
  };
  $("resume").onclick=async()=>{
    try{
      if(!active || running || starting) return;
      await once(async()=>{
        const id=active.id;
        if(await held(id)){running=true;display("Эта очередь уже работает.");return}
        await open(id,true);
      });
    }catch(e){report(e)}
  };
  $("finishRun").onclick=async()=>{
    try{
      if(!active || running || starting || !confirm("Завершить очередь досрочно? Просмотры и отчёт сохранятся, оставшиеся ссылки обрабатываться не будут.")) return;
      const id=active.id;
      await navigator.locks.request(lockName(id),{ifAvailable:true},async lock=>{
        if(!lock) throw Error("Сначала поставьте анализ на паузу.");
        const saved=await db.getRun(id);
        if(!saved || saved.state==="done" || active?.id!==id) return;
        active=saved;
        active.state="done";active.endedEarly=true;active.ended=Date.now();active.reason="Завершено вручную. Сохранён частичный отчёт.";
        await db.checkpoint(active);broadcast(active.reason,true);await onResults(active,true);
      });
    }catch(e){report(e)}
  };
  bus.onmessage=async({data})=>{
    if(data.pause){if(controller && active?.id===data.pause) controller.abort();return}
    if(controller || !data.id) return;
    try{
      const latest=await db.getRun(data.id);
      if(controller || !latest || active && (latest.started<active.started || latest.id===active.id && latest.updated<active.updated)) return;
      const isRunning=latest.state!=="done" && !data.final && (latest.state==="running" || await held(latest.id));
      if(controller) return;
      active=latest;running=isRunning;
      if(data.interrupted && active.state==="running") active.state="paused";
      display(data.message);
      if(data.final){
        await quota();
        await onResults(active,true);
        reports.refresh(active.id);
      }
    }catch(e){report(e)}
  };
  window.addEventListener("pagehide",()=>{
    if(!controller) return;
    leaving=true;
    if(ext && active.stayAwake) chrome.power.releaseKeepAwake();
    controller.abort("unload");
    bus.postMessage({id:active.id,final:true,interrupted:true,message:"Вкладка закрыта или обновляется. Очередь сохранена."});
  });
  document.addEventListener("visibilitychange",async()=>{
    if(document.hidden || controller) return;
    await quota().catch(report);
    if(!active || active.state==="done") return;
    try{
      const latest=await db.latest();
      if(controller || !latest) return;
      if(latest.id===active.id && latest.updated===active.updated && !running && latest.state===active.state) return;
      active=latest;await restore();
    }catch(e){report(e)}
  });
  await restore();
  return {launch:startNew,busy:()=>running || starting,unfinished:()=>!!active && active.state!=="done",
    resumeRoute:async()=>{
      const id=route();
      if(!id) return;
      if(active?.id!==id){await reports.show(id);return}
      if(active.state==="done"){await reports.show(id);return}
      const explicit=ext && location.search==="?resume=1";
      if(explicit) history.replaceState(null,"",location.pathname+location.hash);
      const saved=await db.getRun(id);
      if(saved && (explicit || ["created","running"].includes(saved.state))) await start(id,explicit);
    }
  };
}
