import {modes,cleanTitles} from "./model.mjs";

const formats={REMOTE:"remote",ON_SITE:"onsite",HYBRID:"hybrid",FIELD_WORK:"field"};
export const vacancyUrl = id => /^\d+$/.test(id) ? "https://hh.ru/vacancy/"+id : "";
export function searches(cfg) {
  const groups=[];
  for(const remote of [true,false]){
    const kinds=Object.keys(formats).filter(k=>(k==="REMOTE")===remote && cfg[formats[k]]);
    if (!kinds.length) continue;
    const phrases=cleanTitles((remote?cfg.remoteTerms:cfg.localTerms).split(/[,;\n]/),cfg.city).split(", ").filter(Boolean);
    if(!phrases.length) throw Object.assign(Error(remote?"Укажите хотя бы одну должность для удалёнки.":"Укажите хотя бы одну должность для работы в городе."),{field:remote?"remoteTerms":"localTerms"});
    const params=new URLSearchParams({area:remote?"113":cfg.area,
      text:phrases.map(s=>'"'+s+'"').join(" OR ")});
    if(cfg.scope!=="all") params.set("search_field","name");
    for(const k of kinds) params.append("work_format",k);
    groups.push({remote,params,url:"https://hh.ru/search/vacancy?"+params+"&items_on_page=50"});
  }
  if (!groups.length) throw Error("Выберите формат работы.");
  return groups;
}

const weights={balanced:[55,25,20],skills:[70,20,10],conditions:[45,40,15],income:[45,15,40]};
const normalized=s=>String(s??"").toLowerCase().replaceAll("ё","е").replace(/\s+/g," ").trim();
export const companyKey=name=>normalized(name).replace(/[«»„“”"'‘’]/gu,"").replace(/\s+/g," ").trim();
const tokens=s=>(s||"").split(/[,;\n]/).map(normalized).filter(Boolean);
const contains=(text,t)=>new RegExp("(?<![\\p{L}\\d])"+t.replace(/[.*+?^\x24{}()|[\]\\]/g,"\\$&")+"(?![\\p{L}\\d])","u").test(text);
export const matchStatus=r=>r.ready?"match":r.pass?"review":"rejected";
export const matchLabels={match:"Подходит",review:"Уточнить",rejected:"Отсеяна"};
export function evaluate(job,cfg) {
  const a=job.a, remote=a.mode==="Удалённо", min=remote?cfg.minRemote:cfg.minLocal;
  const why=[], check=[];
  const salary=normalized(a.salary);
  const compact=salary.replace(/(\d)[ .](?=\d{3}(?:\D|$))/g,"$1").replace(/(?:₽|руб\.?|rur|rub)\s*(?=до\s*\d|[–—-])/g,"");
  const amount=compact.match(/^(?:(от|до)\s*)?(\d+)\s*(тыс\.?|[кk])?\s*(?:(?:[–—-]|до)\s*(\d+)\s*(тыс\.?|[кk])?)?\s*(?:₽|руб|rur|rub)/u);
  const first=Number(amount?.[2])*(amount?.[3] || amount?.[5] && Number(amount[2])<1000?1000:1);
  const lower=amount?.[1]==="до"?0:first;
  const max=amount?.[4]?Number(amount[4])*(amount[5]?1000:1):first;
  const net=/на руки|чистыми|\bnet\b/.test(salary),gross=/до вычета|до налогов|\bgross\b/.test(salary);
  const known=first>0 && max>=first && /месяц|мес\./.test(salary) && net!==gross && (cfg.basis==="net"?net:gross);
  const justLower=amount?.[1]==="от" && !amount?.[4];
  let comparison="";
  const title=normalized(a.title);
  const exclusions=tokens(cfg.excludeTitles).filter(t=>contains(title,t));
  if(exclusions.length) why.push("В названии — "+exclusions.join(", "));
  const must=tokens(cfg.requiredTerms);
  if(must.length){
    const text=normalized(job.raw);
    const missing=must.filter(t=>!contains(text,t));
    if(missing.length) why.push("Нет обязательных слов — "+missing.join(", "));
  }
  if(cfg.exclusive && (!remote || a.formats?.length>1)) why.push("Требуется исключительно удалённая работа");
  if (a.unacceptable) why.push(a.concern || "Не соответствует цели");
  const format=Object.keys(modes).find(k=>modes[k]===a.mode);
  if (!format) check.push("Уточнить формат работы");
  else if (!cfg[format]) why.push("Формат отключён");
  if (format && !remote) {
    if (!a.city) check.push("Не указан город");
    else {
      const area=s=>normalized(s).split(/[,·]/)[0].replace(/^(?:г\.?\s+|город\s+)/u,"").trim();
      if(area(a.city)!==area(cfg.city)) why.push("Другой город");
    }
  }
  if(cfg.payPolicy==="strict" && (!known || !lower || lower<min)) why.push("Не подтверждён минимальный оклад");
  if (!salary) check.push("Зарплата не указана");
  else if (min && !known) check.push("Уточнить сумму на выбранной налоговой базе и период");
  else if (min && max<min && !justLower) (cfg.payPolicy==="soft"?check:why).push("Ниже минимума");
  else if (min && lower<min) check.push("Минимум не гарантирован");
  if (a.cut) check.push("Длинный текст сокращён");
  if (!a.matches) check.push("Проверьте навыки");
  if (a.replyNeeds && !job.requirementsDone) check.push("Проверьте требования к отклику");
  if(!job.letter?.trim()) check.push("Письмо пустое");
  else if(a.quote && !job.letter.trimStart().startsWith(a.quote)) check.push("Нет обязательного начала письма");
  let money=salary?a.money:50;
  if (!salary) comparison="Сумма не указана. Уточните фиксированную часть и премии.";
  else if (!min) comparison="Личный минимум не задан.";
  else if (!known) comparison="Сравнить с минимумом нельзя без уточнения валюты, периода или налогов.";
  else {
    const rub=n=>n.toLocaleString("ru-RU")+" ₽";
    if(lower>=min){
      comparison=lower===min?"Нижняя граница совпадает с минимумом.":"Выше минимума на "+rub(lower-min)+" по нижней границе.";
      money=Math.max(money,75);
    }else if(max<min && !justLower){
      comparison="До минимума не хватает "+rub(min-max)+" даже по верхней границе.";
      money=0;
    }else{
      comparison="Доход от "+rub(min)+" не гарантирован. Уточните оклад.";
      money=Math.min(money,60);
    }
  }
  let commentary="";
  if(salary){
    if(job.source==="initial" || !/рын[оаек]|рыночн|средн[а-яё]* (по|для)|₽|на руки|до (вычета|налогов)|рубл/iu.test(a.pay)) commentary=a.pay;
    else if(justLower) commentary="Известна нижняя граница. Уточните потолок и долю фиксированной части.";
    else if(!lower) commentary="Указан только потолок. Запросите гарантированный оклад и условия премирования.";
    else commentary="Уточните, входят ли в сумму дежурства, премии и компенсация переработок.";
  }
  const pay=[commentary,comparison].filter(Boolean).join(" ");
  const maxima=weights[cfg.priority] || weights.balanced;
  const parts=[a.fit,a.quality,money].map((v,i)=>Number.isFinite(v)?Math.round(v*maxima[i]/100):0);
  const score=parts.reduce((s,n)=>s+n,0);
  const pass=!why.length && score>=cfg.score;
  const ready=pass && Boolean(format && (remote || a.city) && a.matches && !a.cut &&
    (!min || known && lower>=min || cfg.payPolicy==="soft") && (!a.replyNeeds || job.requirementsDone) && job.letter?.trim() &&
    (!a.quote || job.letter.trimStart().startsWith(a.quote)));
  return {score,parts,maxima,why,check,pay,pass,ready};
}
