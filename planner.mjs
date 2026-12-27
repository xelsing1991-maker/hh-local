import {defaults,plan,modes} from "./model.mjs";
import {searches} from "./hh.mjs";

const $=id=>document.getElementById(id);
const remote={remote:true,onsite:false,hybrid:false,field:false};
const base={...remote,exclusive:false,scope:"name",requiredTerms:"",schedule:"",excludeTitles:"продажи, стажёр",priority:"balanced"};
const presets=[
 ["Весь мой IT-профиль","Ищу IT-вакансии по моему профилю. Рассматриваю удалённую работу, офис, гибрид и выезды в своём городе. Оцени также смежные роли.",defaults.remoteTerms,"Linux, Windows, сети, Python, Docker, автоматизация, LLM",{remote:true,onsite:true,hybrid:true,field:true,localTerms:defaults.localTerms}],
 ["Linux и DevOps","Ищу удалённую работу с Linux, VPS, Docker и автоматизацией. Подойдёт эксплуатация сервисов и смежный DevOps. Отдельно оцени требования к Kubernetes и дежурствам.","системный администратор, Linux, DevOps, SRE, инженер эксплуатации, инженер сопровождения","Linux, Ubuntu, Docker, Nginx, Bash, Python, мониторинг",{priority:"skills"}],
 ["Сети и VPN","Удалённая настройка сетей и VPN, диагностика маршрутизации и нестабильных соединений, поддержка L2/L3. Уточни требования к конкретным вендорам.","сетевой инженер, инженер связи, инженер технической поддержки, сетевой администратор, VPN","TCP/IP, VPN, WireGuard, DNS, NAT, маршрутизация, Keenetic"],
 ["Python и Telegram","Удалённая разработка backend на Python, Telegram-ботов и интеграций. Ценю автоматизацию реальных операций и поддержку существующих сервисов.","Python, FastAPI, разработчик ботов, backend, инженер автоматизации, Telegram","Python, FastAPI, asyncio, Telegram, API, Docker",{priority:"skills"}],
 ["Локальные модели и ИИ","Удалённое внедрение LLM, агентов и автоматизации на Python. Выдели практическую интеграцию локальных моделей. Укажи, если обязательна исследовательская работа.","LLM, интегратор, AI Engineer, инженер ИИ, Python, AI-агенты, автоматизация","Ollama, LLM, Python, API, GPU, Docker",{scope:"all"}],
 ["Поддержка L2 / L3","Удалённая техническая поддержка L2/L3, диагностика по логам, сетям и ОС. Исключи продажи и обзвон. Оцени нагрузку и ночные дежурства.","техническая поддержка, инженер поддержки, инженер сопровождения, специалист поддержки, Helpdesk","Linux, Windows, сети, VPN, логи, мониторинг",{priority:"conditions",excludeTitles:"продажи, оператор контактного центра, телемаркетинг"}],
 ["Техник и выезды","Ищу работу в своём городе на месте, с выездами или гибридно. Подходят обслуживание ПК, установка ПО, роутеры, локальные сети, оборудование и системное администрирование. Уточни необходимость автомобиля и оплату проезда.","системный администратор, IT-специалист, сервисный инженер, техник, инженер связи, инженер по оборудованию, сетевой инженер","Windows, Linux, ПК, установка ПО, роутеры, сети, диагностика",{remote:false,onsite:true,hybrid:true,field:true,priority:"conditions"}]
].map(([name,goal,terms,preferred,extras])=>({name,values:{...base,goal,prompt:goal,remoteTerms:terms,localTerms:terms,preferred,...extras}}));

export function describe(c){
  const formats=Object.keys(modes).filter(k=>c[k]).map(k=>modes[k]);
  const pay=[],local=c.onsite||c.field||c.hybrid;
  if(c.remote && c.minRemote) pay.push((local?"удалённо ":"")+"от "+c.minRemote.toLocaleString("ru-RU")+" ₽");
  if(local && c.minLocal) pay.push((c.remote?"в городе ":"")+"от "+c.minLocal.toLocaleString("ru-RU")+" ₽");
  return [formats.join(", "),c.onsite||c.field||c.hybrid?c.city:"",...pay,pay.length?(c.basis==="net"?"на руки":"до налогов"):"","от "+c.score+" баллов",c.schedule].filter(Boolean).join(" · ");
}
const field=k=>$(k==="model"?"modelSelect":k);
const entries=Object.entries(defaults);
function collect(){
  const cfg={};
  for(const [key,value] of entries){
    const el=field(key);
    cfg[key]=typeof value==="boolean"?el.checked:typeof value==="number"?el.valueAsNumber:el.value.trim();
  }
  return cfg;
}
function fill(cfg){
  for(const [key,v] of entries){
    const el=field(key);
    if(typeof v==="boolean") el.checked=cfg[key]??v;
    else el.value=cfg[key]??v;
  }
}
function section(id){
  for(const el of document.querySelectorAll("[data-section]")) el.hidden=el.dataset.section!==id;
  for(const btn of document.querySelectorAll("[data-tab]")) btn.setAttribute("aria-pressed",String(btn.dataset.tab===id));
  $("prefs").scrollTop=0;
}
function invalid(key,message){
  const el=field(key);
  section(el.closest("[data-section]").dataset.section);
  el.focus();
  throw Error(message);
}
function check(previous){
  const c=collect(),local=c.onsite || c.hybrid || c.field;
  if(!c.goal) invalid("goal","Опишите работу, которую ищете.");
  if(!c.remote && !local) invalid("remote","Выберите хотя бы один формат работы.");
  if(c.exclusive && (!c.remote || local)) invalid("exclusive","Для строгой удалёнки оставьте только удалённый формат.");
  if(c.profile.split("\n").filter(s=>s.trim()).length<2) invalid("profile","Добавьте представление и хотя бы один факт об опыте с новой строки.");
  if(!c.intro) invalid("intro","Заполните шаблон письма.");
  if(local && !c.city) invalid("city","Укажите город для очной работы.");
  if(local && !/^[1-9]\d*$/.test(c.area)) invalid("area","Код региона HH должен быть положительным целым числом.");
  for(const [k] of entries){
    const el=field(k);
    if(el.validity.valid && !(el.required && typeof c[k]==="string" && !c[k])){
      if(el.maxLength>0 && c[k].length>el.maxLength) invalid(k,"Сократите поле до "+el.maxLength+" знаков.");
      continue;
    }
    if(!local && ["city","area","minLocal"].includes(k) || !c.remote && k==="minRemote"){
      c[k]=previous[k];continue;
    }
    invalid(k,k==="score"?"Проходной балл — целое число от 0 до 100.":k==="minRemote"||k==="minLocal"?"Укажите целую сумму от 0 до 9 999 999 ₽.":"Проверьте выделенное поле.");
  }
  if(!c.prompt) c.prompt=c.goal;
  try{searches(c)}
  catch(e){invalid(e.field||"remoteTerms",e.message)}
  return c;
}
const templates=items=>Array.isArray(items)?items.filter(t=>typeof t?.name==="string" && t.values && typeof t.values==="object"):[];
export async function setupPlanner({getCfg,commit,read,store,ext,panel,report,toast,modal,sync,detect}){
  let custom=templates(await read("templates")),approved=await read("planApproved")===true,priorRunOptions;
  let draft=null,abort=null,baseGoal="",basePrompt="",baseTerms="",pending=false,temporary=false;
  const prefs=$("prefs"),form=$("config"),selector=$("preset");
  function resetRunOptions(){
    if(!priorRunOptions) return;
    $("amount").value=priorRunOptions.amount;
    $("skipDays").value=priorRunOptions.skipDays;
    priorRunOptions=null;
  }
  function checkedPlan(){
    const next=check(getCfg());
    if((next.goal!==baseGoal && next.prompt===basePrompt || next.goal!==getCfg().goal && !$("prompt").value.trim()) && next.remoteTerms+"|"+next.localTerms===baseTerms){
      invalid("prompt","Задача изменилась. Пересоберите план или обновите запрос вручную.");
    }
    return next;
  }
  function list(){
    selector.replaceChildren(new Option("Выбрать шаблон",""));
    for(const [i,p] of presets.entries()) selector.add(new Option(p.name,"b"+i));
    for(const [i,p] of custom.entries()) selector.add(new Option("Мои · "+p.name,"c"+i));
  }
  const ready=()=>approved && !pending && !abort && $("intent").value.trim()===getCfg().goal;
  function refresh(){
    $("resetPlan").hidden=!pending;
    $("approval").textContent=ready()?(temporary?"Принят для вкладки":"План принят"):pending?"План ждёт проверки":"Проверьте план перед запуском";
    $("approval").classList.toggle("accepted",!!ready());
    $("criteriaNote").textContent=describe(draft||getCfg());
    sync();
  }
  function preview(){
    const c=collect();
    $("draftSummary").textContent=describe(c);
    for(const b of $("factOptions").querySelectorAll("button")) b.disabled=c.profile.includes(b.title);
    $("factCount").textContent=[c.profile,c.projects].join("\n").split("\n").filter(s=>s.trim()).length+" строк";
    const root=$("preview");
    root.replaceChildren();
    try{
      for(const group of searches(c)){
        const p=document.createElement("p"),url=document.createElement("code");
        p.textContent=(group.remote?"Россия":"Город "+c.city)+" · "+group.params.get("text");
        url.textContent=group.url;root.append(p,url);
      }
    }catch(e){root.textContent=e.message}
  }
  function show(c,tab="search",title="План поиска"){
    fill(c);
    baseGoal=c.goal;basePrompt=c.prompt;baseTerms=c.remoteTerms+"|"+c.localTerms;
    $("planTitle").textContent=title;
    $("templateName").value=selector.value.startsWith("c")?custom[Number(selector.value.slice(1))]?.name||"":"";
    $("removeTemplate").hidden=!$("templateName").value;
    $("templates").open=false;
    $("planNote").textContent="Генерация не открывает вакансии. Все поля можно изменить.";
    if(!prefs.open) modal("prefs");
    section(tab);preview();
  }
  function edit(tab){
    const c={...(draft||getCfg()),goal:$("intent").value.trim()};
    if(!draft && c.goal!==getCfg().goal) c.prompt="";
    show(c,tab);
  }
  function stage(c){
    draft=c; pending=true;
    $("intent").value=c.goal;refresh();
  }
  async function generate(){
    if(abort) return;
    const c=collect();
    if(!c.goal){section("search");$("goal").focus();return report(Error("Опишите работу."))}
    if(!c.model) return report(Error("Выберите локальную модель в разделе «Письмо и модель»."));
    const request=new AbortController();
    abort=request;pending=true;refresh();
    const fields=[...form.querySelectorAll("input,textarea,select,button:not(.close):not([data-tab])")];
    fields.forEach(el=>el.disabled=true);
    $("expand").textContent="Готовлю план…";
    $("planNote").textContent=c.model+" · составляю промпт, запросы и фильтры. Вакансии пока не открываю.";
    form.querySelector(".err").textContent="";
    section("search");
    try{
      const next=await plan(c,request.signal);
      request.signal.throwIfAborted();
      stage(next);show(next,"search","Проверьте план модели");
      $("planNote").textContent="Проверьте должности, формат, деньги и ограничения во вкладке «Фильтры».";
    }catch(e){
      if(!request.signal.aborted){$("planNote").textContent="Настройки не изменены. Можно заполнить поля вручную.";report(e)}
    }finally{
      abort=null;fields.forEach(el=>el.disabled=false);preview();$("expand").textContent="Пересобрать с 9B";refresh();
    }
  }
  list();
  $("intent").value=getCfg().goal;
  $("resetPlan").onclick=()=>{selector.value="";selector.onchange()};
  const suggestions=[
    ["Windows 11","Устанавливаю, обновляю и настраиваю Windows 11 и прикладное ПО."],
    ["TCP/IP","Диагностирую сетевые соединения TCP/IP и UDP, проверяю задержки и потери пакетов."],
    ["Linux","Обслуживаю серверы по SSH, настраиваю службы systemd и задания cron."],
    ["Telegram API","Разрабатываю интеграции с Telegram API на Python, работаю с Aiogram и Telethon."],
    ["ИИ-агенты","Настраиваю ИИ-агентов и подключаю к ним локальные модели через Ollama."],
    ["GPU и ComfyUI","Настраиваю локальную генерацию на GPU и рабочие процессы ComfyUI."]
  ];
  for(const [name,text] of suggestions){
    const button=document.createElement("button");
    button.type="button";button.textContent="+ "+name;button.title=text;
    button.onclick=()=>{
      const el=$("profile");
      if(el.value.includes(text)) return;
      if(el.value.length+text.length+1>el.maxLength) return report(Error("В профиле недостаточно места для ещё одной строки."));
      el.value=el.value.trimEnd()+"\n"+text;
      el.focus();el.setSelectionRange(el.value.length,el.value.length);el.scrollTop=el.scrollHeight;preview();
    };
    $("factOptions").append(button);
  }
  $("intent").oninput=()=>{
    resetRunOptions();
    pending=$("intent").value.trim()!==getCfg().goal;
    draft=null;selector.value="";refresh();
  };
  selector.onchange=()=>{
    const k=selector.value;
    resetRunOptions();
    if(!k){draft=null;pending=false;$("intent").value=getCfg().goal;refresh();return}
    const item=(k[0]==="c"?custom:presets)[Number(k.slice(1))];
    if(!item) return;
    if(item.amount || item.skipDays){
      priorRunOptions={amount:$("amount").value,skipDays:$("skipDays").value};
      if(item.amount) $("amount").value=item.amount;
      if(item.skipDays) $("skipDays").value=item.skipDays;
    }
    stage({...getCfg(),...item.values});
    show(draft,"search",item.name);
  };
  $("sections").onclick=e=>{if(e.target.dataset.tab) section(e.target.dataset.tab)};
  form.oninput=e=>{
    if(e.target.id==="exclusive" && e.target.checked){
      $("remote").checked=true;
      for(const k of ["onsite","hybrid","field"]) $(k).checked=false;
    }
    if(["onsite","hybrid","field","remote"].includes(e.target.id)) $("exclusive").checked=false;
    preview();
  };
  $("prepare").onclick=()=>{edit("search");generate().catch(report)};
  $("expand").onclick=()=>generate().catch(report);
  $("settings").onclick=()=>edit("profile");
  $("edit").onclick=()=>edit("conditions");
  $("criteria").onclick=()=>edit("search");
  $("model").onclick=()=>edit("ollama");
  $("refreshModels").onclick=async()=>{
    const btn=$("refreshModels");
    btn.disabled=true;
    $("modelStatus").textContent="Подключаюсь к Ollama…";
    try{
      const issue=await detect($("modelSelect").value);
      $("modelStatus").textContent=issue||$("model").title;
    }catch(e){report(e)}
    finally{btn.disabled=false}
  };
  $("wideEditor").hidden=!panel;
  $("sessionPlan").hidden=location.hash.startsWith("#editor-");
  $("wideEditor").onclick=async()=>{
    try{
      const key="editor-"+crypto.randomUUID();
      await chrome.storage.session.set({[key]:{cfg:collect(),tab:form.querySelector("[data-section]:not([hidden])").dataset.section}});
      await chrome.tabs.create({url:chrome.runtime.getURL("index.html#"+key)});
      prefs.close();
    }catch(e){report(e)}
  };
  $("saveTemplate").onclick=async()=>{
    try{
      const name=$("templateName").value.trim();
      if(!name) throw Error("Укажите название для шаблона.");
      if(!$("amount").validity.valid) throw Error("Сначала задайте лимит от 1 до 1000 на главной странице.");
      const values=checkedPlan();
      for(const k of ["profile","projects","limits","model"]) delete values[k];
      const index=custom.findIndex(e=>e.name===name);
      if(index!==-1 && !confirm("Обновить шаблон «"+name+"»?")) return;
      const item={name,values,amount:Number($("amount").value)||20,skipDays:$("skipDays").value};
      const next=custom.slice();
      next[index===-1?next.length:index]=item;
      await store.set({templates:next});custom=next;list();selector.value="c"+custom.findIndex(e=>e.name===name);
      $("templateNote").textContent="Шаблон сохранён. Основные настройки ещё не изменены.";$("removeTemplate").hidden=false;
    }catch(e){report(e)}
  };
  $("removeTemplate").onclick=async()=>{
    try{
      const name=$("templateName").value.trim();
      if(!custom.some(t=>t.name===name) || !confirm("Удалить шаблон «"+name+"»?")) return;
      const next=custom.filter(t=>t.name!==name);
      await store.set({templates:next});custom=next;list();$("templateName").value="";$("removeTemplate").hidden=true;
      $("templateNote").textContent="Шаблон удалён. План оставлен в редакторе.";
    }catch(e){report(e)}
  };
  prefs.addEventListener("close",()=>{abort?.abort();refresh()});
  form.onsubmit=async e=>{
    e.preventDefault();
    if(abort || $("applyPlan").disabled) return;
    try{
      const next=checkedPlan();
      $("applyPlan").disabled=$("sessionPlan").disabled=true;
      const single=e.submitter?.id==="sessionPlan";
      await commit(next,single);
      temporary=single;priorRunOptions=null;
      draft=null;pending=false;approved=true;$("intent").value=next.goal;
      prefs.close();refresh();toast("План принят. Запуск — отдельной кнопкой.");
    }catch(e){report(e)}
    finally{$("applyPlan").disabled=$("sessionPlan").disabled=false}
  };
  if(ext && location.hash.startsWith("#editor-")){
    const key=location.hash.slice(1),value=(await chrome.storage.session.get(key))[key];
    if(value){await chrome.storage.session.remove(key);stage(value.cfg);show(value.cfg,value.tab)}
    else edit("profile");
  }
  refresh();
  return {ready,refresh,edit,external(c){
    temporary=false;draft=null;pending=false;approved=true;$("intent").value=c.goal;selector.value="";refresh();
  },templates(items){custom=templates(items);list()}};
}
