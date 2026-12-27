// Состояние очереди, журнал просмотров и результат карточки фиксируются одной транзакцией.
let opening;
function database(){
  if(!opening) opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open("vector-history",1);
    req.onupgradeneeded=()=>{
      const db=req.result;
      db.createObjectStore("runs",{keyPath:"id"}).createIndex("time","started");
      for(const name of ["events","cards","inputs"]) db.createObjectStore(name,{keyPath:["run","id"]});
      db.createObjectStore("daily",{keyPath:["day","id"]});
      db.createObjectStore("recent",{keyPath:"id"}).createIndex("time","time");
      db.createObjectStore("shelf",{keyPath:"id"}).createIndex("marked","marked");
    };
    req.onsuccess=()=>{
      const db=req.result;
      db.onversionchange=()=>{db.close();opening=null};
      db.onclose=()=>{opening=null};
      resolve(db);
    };
    req.onerror=()=>{opening=null;reject(req.error)};
  });
  return opening;
}
const range=key=>IDBKeyRange.bound([key,""],[key,"\uffff"]);
async function one(store,method,...args){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const req=db.transaction(store).objectStore(store)[method](...args);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function write(names,action){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(names,"readwrite");
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error||Error("Не удалось сохранить очередь на диск."));
    try{action(name=>tx.objectStore(name))}catch(e){tx.abort();reject(e)}
  });
}
export const getRun=id=>one("runs","get",id);
export const visits=id=>one("events","getAll",range(id));
export const card=(run,id)=>one("cards","get",[run,id]);
export const input=(run,id)=>one("inputs","get",[run,id]);
export const lastView=id=>one("recent","get",id);
export const shelfEntry=id=>one("shelf","get",id);
export async function runs(max=100){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const req=db.transaction("runs").objectStore("runs").index("time").openCursor(null,"prev");
    const result=[];
    req.onsuccess=()=>{
      const cursor=req.result;
      if(!cursor || result.length===max){resolve(result);return}
      const {id,started,state,counts,source,endedEarly,reason,cfg:{goal}}=cursor.value;
      result.push({id,started,state,counts,goal,source,partial:endedEarly || reason?.startsWith("Завершено вручную")});
      cursor.continue();
    };
    req.onerror=()=>reject(req.error);
  });
}
export async function latest(){
  const [last]=await runs(1);
  return last?getRun(last.id):null;
}
const dayNow=()=>new Date().toLocaleDateString("sv-SE");
export const todayCount=()=>one("daily","count",range(dayNow()));
export async function todayIds(){
  const rows=await one("daily","getAll",range(dayNow()));
  return new Set(rows.filter(r=>!r.retryable).map(r=>r.id));
}
export const doneCount=r=>Object.values(r.counts).reduce((a,b)=>a+b,0);
export const analyzedCount=r=>r.counts.match+r.counts.review+r.counts.rejected;
export const worthSaving=j=>!!(j?.saved || j?.hidden || j?.delivery || j?.requirementsDone || j?.a && j.letter!==j.a.letter);
function pointer(j){
  return {id:j.id,run:j.run,marked:Number(worthSaving(j)),hidden:!!j.hidden,delivery:!!j.delivery,changed:Date.now()};
}
export async function markedEntries(){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const req=db.transaction("shelf").objectStore("shelf").index("marked").getAll(1);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
export async function markedJobs(){
  const keys=await markedEntries();
  return (await Promise.all(keys.map(p=>card(p.run,p.id)))).filter(Boolean);
}
export const saveCard=j=>write(["cards","shelf"],s=>{
  s("cards").put(j);s("shelf").put(pointer(j));
});
export const removeCard=j=>write(["cards","shelf","events"],s=>{
  s("cards").delete([j.run,j.id]);
  const event=s("events").get([j.run,j.id]);
  event.onsuccess=()=>{if(event.result) s("events").put({...event.result,removed:true})};
  const check=s("shelf").get(j.id);
  check.onsuccess=()=>{if(check.result?.run===j.run) s("shelf").delete(j.id)};
});
export function createRun(cfg,groups,{limit,skipDays,stayAwake,source,prior=0},inputs=[]){
  const now=Date.now();
  const run={id:crypto.randomUUID(),cfg,source,started:now,updated:now,limit,skipDays,stayAwake,
    groups,cursor:0,state:"created",reason:"",lastUrl:"",current:null,pages:0,reloads:0,
    counts:{match:0,review:0,rejected:0,skip:0,error:0},prior,
    matches:[],review:[],consecutive:0};
  return write(["runs","inputs"],s=>{
    s("runs").add(run);
    for(const job of inputs) s("inputs").put({...job,run:run.id});
  }).then(()=>run);
}
export function checkpoint(run,event){
  run.updated=Date.now();
  const step=run.current;
  const stopped=step && ["paused","done"].includes(run.state) && (step.reserved || step.kind==="page");
  if(stopped) event={...step,status:run.state==="done"?"stopped":"pending",reason:run.reason};
  const release=stopped && run.state==="done" && step.day;
  return write(release?["runs","events","daily"]:["runs","events"],s=>{
    s("runs").put(run);
    if(event) s("events").put({...event,run:run.id,time:run.updated});
    if(release) s("daily").put({day:step.day,id:step.id,run:run.id,retryable:true});
  });
}
// До навигации резервируем одно уникальное место на местную календарную дату.
// Повтор прерванной карточки той же очереди не увеличивает счётчик.
export async function reserve(run){
  const step=run.current;
  if(step.reserved) return "ok";
  const day=dayNow(),id=step.id;
  let slot="ok";
  await write(["runs","events","daily"],s=>{
    const daily=s("daily");
    const previous=daily.get([day,id]);
    const used=daily.count(range(day));
    used.onsuccess=()=>{
      const prior=previous.result;
      if(prior && prior.run!==run.id && !prior.retryable){slot="seen";return}
      if(!prior && used.result>=1000){slot="limit";return}
      step.reserved=true;step.day=day;
      run.updated=Date.now();
      daily.put({day,id,run:run.id});
      s("runs").put(run);
      s("events").put({...step,run:run.id,time:run.updated,status:"pending"});
    };
  });
  return slot;
}
export function stageJob(run,job){
  run.current.staged=true;
  run.updated=Date.now();
  return write(["runs","inputs","events"],s=>{
    s("runs").put(run);
    s("inputs").put({...job,run:run.id});
    s("events").put({...run.current,run:run.id,time:run.updated,status:"pending"});
  });
}
export function record(run,event,job){
  run.updated=Date.now();
  return write(["runs","events","cards","inputs","recent","shelf","daily"],s=>{
    s("runs").put(run);
    s("events").put({...event,run:run.id,time:run.updated});
    if(event.status==="error" && event.day){
      s("daily").put({day:event.day,id:event.id,run:run.id,retryable:true});
    }
    if(event.status!=="error" && !event.excluded) s("recent").put({id:event.id,run:run.id,time:run.updated,status:event.status});
    if(job){s("cards").put(job);s("shelf").put(pointer(job))}
    if(event.status!=="error") s("inputs").delete([run.id,event.id]);
  });
}
