import {fromTab,tabVacancy} from "./live.mjs";

// Выполняется только в созданной расширением вкладке. Для выдачи нужны лишь ID и пагинация.
async function inspectPage(search) {
  const end=Date.now()+8500;
  do {
    const header=(document.querySelector("h1")?.innerText || "")+" "+document.title;
    const visible=selector=>Array.from(document.querySelectorAll(selector)).some(el=>el.getClientRects().length);
    if(/captcha|(?:ошибка|error|http|код ответа)\s*[:–-]?\s*(?:429|403)\b|^\s*(?:429|403)(?:\s*[-–·|:]|\s*$)|too many requests|forbidden|access denied|проверка безопасности|подтвердите,? что вы|вы не робот|доступ (?:ограничен|запрещ[её]н)|слишком много запросов/i.test(header)
      || visible('input[name*="captcha" i], [data-qa="captcha"], iframe[src*="captcha" i][title*="провер" i]'))
      return {blocked:"HH запросил проверку или ограничил доступ."};
    if(/вход в личный кабинет|авторизация на hh/i.test(header) || visible('input[type="password"]'))
      return {blocked:"HH требует входа в аккаунт."};
    if(/ошибка (?:50[0234]|сервера)|временно недоступ|bad gateway|service unavailable|gateway time.?out/i.test(header)) return {retry:true};
    if(!search){
      if(/вакансия (?:в архиве|закрыта|не найдена)|страница не найдена/i.test(header) ||
        visible('[data-qa="vacancy-archive"],[data-qa="vacancy-archived"]') ||
        /вакансия (?:в архиве|закрыта)|работодатель больше не принимает отклики/i.test(document.body?.innerText.slice(0,1700)||""))
        return {closed:true};
      if(visible('[data-qa="vacancy-description"]')) return {ok:true};
    }else{
      const links=document.querySelectorAll('a[data-qa="serp-item__title"], #a11y-main-content a[href*="/vacancy/"]');
      const ids=new Set();
      for(const a of links){
        const id=a.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1];
        if(id && a.protocol==="https:" && /(^|\.)hh\.ru$/i.test(a.hostname)) ids.add(id);
      }
      const empty=/ничего не найдено|(?:нашли|найдено)\s+0\s+ваканс|не нашли подходящ|по вашему запросу ничего/i.test(header);
      if(empty) return {ids:[],more:false};
      if(ids.size){
        const page=Number(new URL(location.href).searchParams.get("page") || 0);
        const more=!!document.querySelector('a[data-qa="pager-next"],a[rel="next"]') ||
          Array.from(document.querySelectorAll('a[href*="page="]')).some(a=>
            a.pathname==="/search/vacancy" && Number(new URL(a.href).searchParams.get("page"))===page+1);
        return {ids:[...ids],more:more || ids.size>=50};
      }
    }
    await new Promise(resolve=>setTimeout(resolve,300));
  }while(Date.now()<end);
  return {retry:true};
}

export function wait(ms,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(signal.reason)};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve()},ms);
    signal.addEventListener("abort",stop,{once:true});
  });
}

export function deadline(promise,ms,signal,message){
  const timer=new AbortController();
  const abort=()=>timer.abort(signal.reason);
  signal.addEventListener("abort",abort,{once:true});
  if(signal.aborted) abort();
  return Promise.race([promise,wait(ms,timer.signal).then(()=>{throw Error(message)})])
    .finally(()=>{signal.removeEventListener("abort",abort);timer.abort()});
}
function pause(message){return Object.assign(Error(message),{pause:true})}

// Только одна неактивная вкладка, которой владеет этот запуск.
export async function browserSource(run,signal,onReload){
  const windowId=(await chrome.windows.getCurrent()).id;
  const key="searchTab:"+run.id;
  const old=(await chrome.storage.session.get(key))[key];
  let tabId=old?.tabId,ownedUrl=old?.url||"",released=false;
  const onSelect=info=>{if(info.tabId===tabId) released=true};
  const get=()=>chrome.tabs.get(tabId).catch(()=>null);
  const own=async()=>{
    if(tabId==null || released) return false;
    const tab=await get();
    return !released && !!tab && !tab.active && tab.windowId===windowId && (tab.pendingUrl||tab.url)===ownedUrl;
  };
  if(!await own()){tabId=undefined;ownedUrl=""}
  function halt(message){
    released=true;
    throw pause(message);
  }
  async function remember(url){
    ownedUrl=url;
    await chrome.storage.session.set({[key]:{tabId,url}});
  }
  async function close(){
    chrome.tabs.onActivated.removeListener(onSelect);
    if(signal.aborted && signal.reason==="unload") return;
    if(await own()) await chrome.tabs.remove(tabId).catch(()=>{});
    await chrome.storage.session.remove(key);
  }
  async function read(expectedId){
    const start=Date.now();
    while(Date.now()-start<27000){
      await wait(340,signal);
      const tab=await get();
      if(!tab || tab.active || released || tab.windowId!==windowId) halt("Рабочая вкладка закрыта или выбрана вручную. Очередь сохранена.");
      if(tab.pendingUrl) continue;
      if(!tab.url){
        if(tab.status==="complete") halt("Не удалось проверить адрес. Проверьте доступ расширения к hh.ru.");
        continue;
      }
      const u=new URL(tab.url);
      if(/captcha|\/account\/login|\/login|\/auth(?:\/|$)|\/security|\/blocked/i.test(u.pathname))
        halt("HH требует вход или проверку. Вкладка оставлена открытой. После проверки нажмите «Продолжить».");
      if(expectedId ? tabVacancy(tab.url)!==expectedId :
          u.protocol!=="https:" || !/(^|\.)hh\.ru$/i.test(u.hostname) || u.pathname!=="/search/vacancy"){
        if(tab.status==="complete" && Date.now()-start>2000) halt("HH изменил адрес страницы. Проверьте рабочую вкладку.");
        continue;
      }
      if(tab.status!=="complete" && Date.now()-start<2400) continue;
      await remember(tab.url);
      const [frame]=await deadline(chrome.scripting.executeScript({target:{tabId},func:inspectPage,args:[!expectedId],injectImmediately:true}),14000,signal,"Не удалось дождаться содержимого страницы.");
      signal.throwIfAborted();
      const page=frame?.result;
      if(page?.blocked) halt(page.blocked+" Вкладка оставлена открытой.");
      if(!await own()) halt("Вкладка перешла под ваше управление.");
      if(!page || page.retry) throw Error("HH не отдал содержимое страницы.");
      if(!expectedId || page.closed) return {...page,url:tab.url};
      const job=await deadline(fromTab(tab,signal),12500,signal,"Истекло время чтения вакансии.");
      if(!await own()) halt("Вкладка перешла под ваше управление.");
      return {job,url:tab.url};
    }
    throw Error("Страница HH не загрузилась за 27 секунд.");
  }
  async function navigate(url,expectedId){
    signal.throwIfAborted();
    if(tabId==null){
      const tab=await chrome.tabs.create({windowId,active:false,url}).catch(()=>{
        throw pause("Не удалось создать рабочую вкладку. Проверьте окно Chrome и повторите.");
      });
      tabId=tab.id;
    }else{
      if(!await own()) halt("Вкладка закрыта или изменена. Поиск приостановлен.");
      signal.throwIfAborted();
      await chrome.tabs.update(tabId,{url}).catch(()=>halt("Рабочая вкладка недоступна. Текущий URL сохранён."));
    }
    await remember(url);
    try{return await read(expectedId)}
    catch(e){
      signal.throwIfAborted();
      if(e.pause) throw e;
      if(/permission|cannot access contents|cannot access a chrome|not allowed to access/i.test(e.message)){
        halt("Chrome не разрешил прочитать страницу. Проверьте доступ расширения к hh.ru.");
      }
      if(!await own()) halt("Нельзя безопасно обновить вкладку. Проверьте страницу.");
      if(run.current.retried) throw e;
      run.current.retried=true;
      run.reloads++;
      await onReload(e.message);
      await wait(1800,signal);
      if(!await own()) halt("Рабочая вкладка изменена вручную.");
      signal.throwIfAborted();
      await chrome.tabs.reload(tabId,{bypassCache:true}).catch(()=>halt("Не удалось обновить страницу. Её адрес сохранён."));
      return await read(expectedId);
    }
  }
  chrome.tabs.onActivated.addListener(onSelect);
  return {navigate,close};
}
