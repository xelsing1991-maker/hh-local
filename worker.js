chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id:"selection", title:"Вектор — разобрать выделенное",
    contexts:["selection"], documentUrlPatterns:["https://*.hh.ru/vacancy/*"]
  });
});
chrome.contextMenus.onClicked.addListener(async (info,tab) => {
  if(info.menuItemId!=="selection" || !info.selectionText || !tab) return;
  const id=new URL(info.pageUrl).pathname.match(/^\/vacancy\/(\d+)\/?$/)?.[1];
  if(!id) return;
  const opening=chrome.sidePanel.open({windowId:tab.windowId});
  await chrome.storage.session.set({["selection:"+tab.windowId]:{
    id,source:"text",raw:info.selectionText.trim().slice(0,45000),time:Date.now()
  }});
  await opening;
});

// Если вкладку запуска закрыли во время работы, освободить запрос к питанию.
chrome.tabs.onRemoved.addListener(async id=>{
  const {awakeTab}=await chrome.storage.session.get("awakeTab");
  if(awakeTab===id){
    chrome.power.releaseKeepAwake();
    await chrome.storage.session.remove("awakeTab");
  }
});
