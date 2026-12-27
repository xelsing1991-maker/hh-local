// Выполняется в изолированном контексте главного фрейма. Только чтение видимых полей.
async function readVacancy(id) {
  function samePage() {
    return location.protocol==="https:" && /(^|\.)hh\.ru$/i.test(location.hostname)
      && location.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1]===id;
  }
  function element(...keys) {
    for(const key of keys){
      const el=Array.from(document.querySelectorAll('[data-qa="'+key+'"]')).find(n=>n.getClientRects().length && n.innerText?.trim());
      if(el) return el;
    }
  }
  const clean=s=>(s||"").replace(/\s+/g," ").trim();
  const field=(...keys)=>clean(element(...keys)?.innerText);
  let title,description;
  for(let i=0;i<32 && samePage();i++){
    title=field("vacancy-title") || clean(document.querySelector("h1")?.innerText);
    description=element("vacancy-description")?.innerText?.trim();
    if(title && description?.length>=110) break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  if(!samePage()) return {error:"Вкладка переключилась на другую страницу."};
  if(!title || !description || description.length<110) return {error:"Не видно полного описания. Откройте карточку вакансии и дождитесь её загрузки."};

  const company=field("vacancy-company-name","vacancy-company-name-text","vacancy-company__details");
  const terms=field("vacancy-header-terms","vacancy-experience").replace(/^Условия\s*/i,"");
  const schedule=field("vacancy-header-schedule","vacancy-view-employment-mode").replace(/^График\s+(?=\D)/i,"");
  const address=field("vacancy-header-address","vacancy-address-with-map","vacancy-view-raw-address","vacancy-view-location")
    .replace(/^Где работать\s*/i,"").replace(/\s*На карте$/i,"");
  const city=address.split(/[·,]/)[0].trim();
  const salaryNode=element("vacancy-salary","vacancy-salary-compensation-type-net","vacancy-salary-compensation-type-gross");
  let salary=clean(salaryNode?.innerText);
  if(salaryNode && /\d/.test(salary)){
    // В новой вёрстке период и налоговая база находятся рядом с суммой.
    for(const parent of [salaryNode.parentElement,salaryNode.parentElement?.parentElement]){
      const line=clean(parent?.innerText).split(/[·•]|Выплаты/i)[0].trim();
      if(line.startsWith(salary) && line.length<155 && /за (месяц|смену|час|услугу|вахту|день)|на руки|до вычета/i.test(line)) salary=line;
    }
  }else salary="";
  const formats=[[/гибрид/i,"Гибрид"],[/разъезд/i,"Выезды"],[/на месте работодателя|работа в офисе/i,"На месте"],[/удал[её]нно|дистанционно/i,"Удалённо"]];
  const hit=formats.filter(([re])=>re.test(terms+" "+schedule));
  const available=hit.map(([,label])=>label);
  const mode=hit.length===1 ? hit[0][1] : "";
  const skills=field("skills-element","vacancy-skills","vacancy-key-skills");
  const raw=[title,company,address,salary,schedule,terms,description,skills].filter(Boolean).join("\n");
  return {id,title,company,city,schedule,mode,formats:available,salary,description,raw,source:"live",time:Date.now()};
}

export function tabVacancy(url){
  if(!url) return "";
  const u=new URL(url);
  if(u.protocol!=="https:" || !/(^|\.)hh\.ru$/i.test(u.hostname) || u.hostname==="api.hh.ru") return "";
  return u.pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1] || "";
}

export async function fromTab(tab,signal){
  const id=tabVacancy(tab.url);
  if(!id || tab.discarded) throw Error("Активируйте вкладку с вакансией hh.ru.");
  signal.throwIfAborted();
  let frames;
  try{
    frames=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readVacancy,args:[id]});
  }catch{
    throw Error("Не удалось прочитать вкладку. Проверьте доступ расширения к hh.ru и откройте вакансию повторно.");
  }
  signal.throwIfAborted();
  const job=frames[0]?.result;
  if(!job || job.error || job.id!==id) throw Error(job?.error || "Карточка недоступна.");
  return job;
}
