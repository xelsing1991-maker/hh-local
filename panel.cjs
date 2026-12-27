const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const address="127.0.0.1", port=17891;
const origin="http://"+address+":"+port;
const types={html:"text/html",mjs:"text/javascript",css:"text/css",png:"image/png",json:"application/json"};
const files=new Set(["index.html","style.css","app.mjs","model.mjs","hh.mjs","planner.mjs","archive.mjs","reports.mjs","runner.mjs","night.mjs","48.png"]);
const server=http.createServer((req,res)=>{
  const name=req.url==="/"?"index.html":req.url.slice(1);
  if(req.headers.host!==address+":"+port || req.method!=="GET" || !files.has(name)){
    res.writeHead(404);res.end();return;
  }
  fs.readFile(path.join(__dirname,name),(err,data)=>{
    if(err){res.writeHead(404);res.end();return;}
    res.writeHead(200,{
      "Content-Type":types[name.split(".").pop()]+"; charset=utf-8",
      "Content-Security-Policy":"default-src 'self'; connect-src 'self' http://127.0.0.1:11434; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "X-Content-Type-Options":"nosniff","Cache-Control":"no-store","X-Vector-Panel":"1"
    });
    res.end(data);
  });
});
function showPanel(){
  console.log("Вектор   "+origin+"/");
  if(process.argv.includes("--open")){
    require("node:child_process").execFile("pwsh.exe",["-NoLogo","-NoProfile","-Command","Start-Process '"+origin+"/'"],{windowsHide:true},err=>{if(err)console.error("Откройте адрес в Chrome.")});
  }
}
server.on("error",async error=>{
  if(error.code==="EADDRINUSE"){
    try{
      const response=await fetch(origin,{signal:AbortSignal.timeout(2000),redirect:"error"});
      if(response.headers.get("X-Vector-Panel")==="1"){showPanel();return;}
    }catch{}
  }
  console.error("Не удалось открыть локальную панель.",error.message);
  process.exitCode=1;
});
server.listen(port,address,()=>{
  showPanel();console.log("Для остановки закройте окно или нажмите Ctrl+C.");
});
