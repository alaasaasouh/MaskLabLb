/* Browser QA using the installed Chromium and its native DevTools protocol.
   No runtime packages or browser download required. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const chromePath = process.env.MASKLAB_CHROME || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe') : 'chromium');
const screenshotDirectory = path.join(__dirname, '..', '.local', 'qa');
fs.mkdirSync(screenshotDirectory, { recursive: true });
const browserProfile = fs.mkdtempSync(path.join(screenshotDirectory, 'browser-profile-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
let browser, server, socket;
let disablePromotion = false;
const orderEmails = [];
const testOrderHandler = require('../server/orders.cjs').createOrderHandler({
  env:{BREVO_API_KEY:'test-only',ORDER_FROM_EMAIL:'sender@example.com',ORDER_TO_EMAIL:'owner@example.com',ORDER_ALLOWED_ORIGINS:'http://127.0.0.1:4173'},
  fetchImpl:async (url, options) => {
    orderEmails.push(JSON.parse(options.body));
    await delay(150);
    return {ok:true,status:201,json:async()=>({messageIds:['test-customer','test-owner']})};
  }
});
(async () => {
  server = http.createServer((req,res)=>{
    const pathname = new URL(req.url,'http://localhost').pathname;
    if (pathname === '/js/products.js' && disablePromotion) {
      res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});
      return res.end(fs.readFileSync(path.join(__dirname,'../js/products.js'),'utf8').replace('promotion: { active: true','promotion: { active: false'));
    }
    if (pathname === '/js/meta-config.js') {
      res.writeHead(200,{'Content-Type':'text/javascript'});
      return res.end('window.MASKLAB_META={pixelId:"123456789012345"};'); // Synthetic local fixture only.
    }
    return pathname === '/api/order' ? testOrderHandler(req,res) : require('../preview.cjs')(req,res);
  });
  await new Promise(r => server.listen(4173, '127.0.0.1', r));
  browser = spawn(chromePath, ['--headless=new','--no-sandbox','--disable-gpu','--remote-debugging-port=9333','--remote-allow-origins=*',`--user-data-dir=${browserProfile}`,'about:blank'], {windowsHide:true,stdio:'ignore'});
  let target;
  for (let i = 0; i < 40; i++) { try { target = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(tab => tab.type === 'page' && !tab.url.startsWith('chrome-extension:')); if (target) break; } catch {} await delay(250); }
  assert.ok(target, 'Chromium started');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => socket.addEventListener('open',r,{once:true}));
  let sequence = 0; const pending = new Map(); const errors = []; const failedRequests=[];
  socket.addEventListener('message',event => {const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(m.error);else p.resolve(m.result);}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);if(m.method==='Network.responseReceived'&&m.params.response.status>=400)failedRequests.push(m.params.response.url);});
  function send(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});}
  async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
  async function viewport(width,height){await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});}
  async function shot(name,full=false){await evaluate('document.fonts.ready');await delay(400);const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:full,...(full?{clip:{x:0,y:0,width:await evaluate('innerWidth'),height:await evaluate('document.documentElement.scrollHeight'),scale:1}}:{})});fs.writeFileSync(path.join(screenshotDirectory,name),Buffer.from(r.data,'base64'));}
  await send('Runtime.enable');await send('Page.enable');await send('Network.enable');
  // Keep automated QA out of the live Umami website, including pageviews.
  await send('Network.setBlockedURLs',{urls:['https://cloud.umami.is/*','https://connect.facebook.net/*','https://www.facebook.com/tr*']});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:'window.analyticsEvents=[];window.umami={track:(name,data)=>{window.analyticsEvents.push({name,data});return Promise.resolve();}};'});
  await viewport(1440,1000);await send('Page.navigate',{url:'http://127.0.0.1:4173/'});await delay(1500);
  for(let attempt=0;attempt<40;attempt++){if(await evaluate('document.querySelectorAll(".product-card").length')===11)break;await delay(150);}
  if(await evaluate('document.querySelectorAll(".product-card").length')!==11)console.log({errors,failedRequests,state:await evaluate('({url:location.href,title:document.title,body:document.body.innerText.slice(0,300)})')});
  assert.equal(await evaluate('document.querySelectorAll(".product-card").length'),11);
  assert.equal(await evaluate('document.querySelectorAll("[data-open-promotion]").length'),2,'Announcement and offer tab both reopen the offer');
  for(let attempt=0;attempt<40;attempt++){if(await evaluate('document.querySelector("#promotion-dialog").open'))break;await delay(100);}
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),true,'Limited-time offer opens immediately when the website opens');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#promotion-prices strong")].map(e=>e.textContent.replace("Sale price ",""))'),['$15','$26','$36','$40']);
  assert.equal(await evaluate('document.querySelector(".product-info .price del").textContent'),'Regular price $19');
  assert.equal(await evaluate('document.querySelector(".product-info .price strong").textContent'),'Sale price $15');
  assert.equal(await evaluate('document.querySelectorAll(".bundle-card").length'),4);
  for (const selector of ['#promotion-dialog','#bundle-grid','.announcement','.collection-toolbar','.quick-bundle','#faq-list']) {
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes('$10') || false`),false,'Larger-order rate stays out of promotional copy');
  }
  assert.equal(await evaluate('document.body.innerText.includes("20%")'),false);
  await shot('limited-time-offer-desktop.png');
  for(let i=0;i<5;i++) {
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    assert.ok(await evaluate('document.querySelector("#promotion-dialog").contains(document.activeElement) || document.activeElement===document.body'),'Promotion traps keyboard focus');
  }
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await delay(80);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false);
  assert.equal(await evaluate('document.activeElement.hasAttribute("data-open-promotion")'),true);
  assert.ok(await evaluate('(()=>{const saved=JSON.parse(localStorage.getItem("masklab-promotion-december-bundle-offers-2026-entry-v2"));return Number.isFinite(saved?.shownAt)&&saved.shownAt>0&&saved.shownAt<=Date.now()})()'),'The offer exposure is saved across browser sessions');
  await evaluate('document.querySelector("[data-open-promotion]").click();document.querySelector(".promotion-close").click()');
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false);
  await evaluate('document.querySelector(".promotion-peek").focus();document.querySelector(".promotion-peek").click()');
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),true,'The offer tab deliberately reopens a dismissed offer');
  await evaluate('document.querySelector(".promotion-browse").click()');await delay(80);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'Keep browsing closes the offer');
  assert.equal(await evaluate('document.activeElement.classList.contains("promotion-peek")'),true,'Keep browsing restores focus to the offer tab');
  await evaluate('document.querySelector("[data-open-promotion]").click();document.querySelector("[data-promotion-shop]").click()');
  await delay(80);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false);
  assert.equal(await evaluate('location.hash'),'#shop');
  assert.equal(await evaluate('document.activeElement.id'),'shop-title');
  await evaluate('history.replaceState({},"","/");location.reload()');await delay(1650);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'The promotion stays dismissed on reload in the same session');
  await evaluate('sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2");sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2-suppressed");location.reload()');await delay(1000);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'The saved cooldown prevents automatic display even after session memory is cleared');
  assert.equal(await evaluate('typeof window.fbq'),'function','Pixel starts automatically without a prompt or Console');
  assert.equal(await evaluate('document.querySelector("#tracking-consent")'),null);
  assert.equal(await evaluate('document.querySelector("[data-tracking-settings]")'),null);
  assert.equal(await evaluate('localStorage.getItem("masklab-advertising-consent-v1")'),null,'No visitor consent record is invented');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[0]==="init").length'),1);
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),1);
  assert.equal(await evaluate('window.fbq.disablePushState'),true);
  await evaluate('history.pushState({},"","/#shop");history.replaceState({},"","/#contact")');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),1,'Section anchors are not pages');
  await evaluate('history.pushState({},"","/qa-route");history.replaceState({},"","/qa-route")');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),2);
  await evaluate('history.back()');
  for (let attempt=0;attempt<40;attempt++) { if (await evaluate('location.pathname') === '/') break; await delay(50); }
  assert.equal(await evaluate('location.pathname'),'/');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),3,'Back navigation tracks once');
  await evaluate('history.replaceState({},"","/")');
  await evaluate('new Promise((resolve,reject)=>{const script=document.createElement("script");script.src="js/meta-pixel.js?qa-duplicate";script.onload=resolve;script.onerror=reject;document.head.appendChild(script)})');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[0]==="init").length'),1,'Loading integration twice does not reinitialize');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),3);
  await evaluate('new Promise((resolve,reject)=>{const script=document.createElement("script");script.src="js/meta-start.js?qa-duplicate";script.onload=resolve;script.onerror=reject;document.head.appendChild(script)})');
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),3,'Repeated automatic startup does not duplicate PageView');
  assert.equal(await evaluate('document.fonts.check("16px Knewave")'),true);
  assert.equal(await evaluate('document.querySelector(".drop-headline").textContent'),'BE FIRST. STAND OUT.');
  assert.equal(await evaluate('document.querySelector("[data-add] span").textContent'),'ORDER');
  assert.equal(await evaluate('window.MASKLAB.directOrdersEnabled'),false);
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#place-order")).display'),'none');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#order-email-field")).display'),'none');
  assert.equal(await evaluate('document.querySelector("[name=email]").disabled'),true);
  assert.equal(await evaluate('document.body.innerText.includes("email confirmation")'),false);
  assert.equal(await evaluate('document.querySelector("[data-add=bark-vader]").disabled'),true);
  assert.ok(await evaluate('document.querySelector("[data-add=bark-vader]").textContent.includes("CURRENTLY UNAVAILABLE")'));
  await evaluate('document.querySelector("[data-quick=bark-vader]").click()');
  assert.equal(await evaluate('document.querySelector("#quick-add").disabled'),true);
  await evaluate('document.querySelector("#quick-add").click();document.querySelector("#quick-view").close()');
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'0');
  await shot('desktop-home.png');
  await evaluate('document.querySelectorAll(".reveal").forEach(e=>e.classList.remove("waiting"));document.querySelectorAll("img").forEach(img=>{img.loading="eager"})');
  await evaluate('Promise.all([...document.images].map(i=>i.decode().catch(()=>{})))');
  await evaluate('document.documentElement.style.scrollBehavior="auto"');
  const totalHeight=await evaluate('document.documentElement.scrollHeight');
  for(let y=0;y<totalHeight;y+=750){await evaluate(`scrollTo(0,${y})`);await delay(80);}
  await evaluate('scrollTo(0,0)');await delay(300);
  await shot('desktop-full.png',true);
  await evaluate('document.querySelector("[data-add=clowbreaker]").click();document.querySelector("[data-add=meowtrix]").click();document.querySelector("[data-open-cart]").click()');
  assert.ok(await evaluate('document.querySelector("#cart-summary").textContent.includes("$26")'));
  await evaluate(`document.querySelector('[data-id=meowtrix][data-delta="1"]').click()`);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$40")'));
  assert.ok(await evaluate('document.querySelector("#cart-body").textContent.includes("$12")'));
  assert.equal(await evaluate('document.querySelector("#cart-drawer").open'),true);
  await shot('desktop-bag.png');
  await evaluate('document.querySelector("[data-remove=clowbreaker]").click()');
  assert.equal(await evaluate('document.querySelectorAll(".cart-item").length'),1);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$30")'));
  await evaluate('location.reload()');await delay(650);
  assert.equal(await evaluate('[...window.fbq.queue].filter(c=>c[2]==="PageView").length'),1,'Pixel automatically tracks after refresh without Console');
  for(let attempt=0;attempt<40;attempt++){if(await evaluate('document.querySelector(".cart-count")?.textContent')==='2')break;await delay(150);}
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'2');
  await evaluate('document.querySelector("[data-open-cart]").click(); document.querySelector("#start-checkout").click()');
  assert.equal(await evaluate('document.querySelector("#checkout-form").checkValidity()'),false);
  await evaluate(`(()=>{const f=document.querySelector('#checkout-form');const values={name:'QA Test',phone:'invalid',area:'Beirut',address:'Sample street'};Object.entries(values).forEach(([key,value])=>f.elements[key].value=value);window.open=(url)=>{window.testWhatsappURL=url;return null};f.requestSubmit()})()`);
  assert.equal(await evaluate('document.querySelector("#checkout-form").checkValidity()'),false);
  assert.equal(await evaluate('typeof window.testWhatsappURL'),'undefined');
  await evaluate('document.querySelector("[name=phone]").dispatchEvent(new Event("input",{bubbles:true}))');
  await evaluate(`(()=>{const f=document.querySelector('#checkout-form');const values={name:'QA & Test',phone:'+961 76 123 456',area:'Beirut',address:'Sample street',notes:'<img src=x onerror=alert(1)>'};Object.entries(values).forEach(([key,value])=>f.elements[key].value=value);window.open=(url)=>{window.testWhatsappURL=url;return null};f.requestSubmit()})()`);
  const url=await evaluate('window.testWhatsappURL');assert.ok(url.startsWith('https://wa.me/96181374508?text='));assert.ok(decodeURIComponent(url).includes('Meowtrix × 2'));assert.ok(decodeURIComponent(url).includes('Merchandise total: $26'));
  assert.equal(await evaluate('document.querySelector("#whatsapp-fallback").hidden'),false);
  assert.ok(!(await evaluate('JSON.stringify(localStorage)')).includes('QA & Test'));
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'2');
  assert.equal(await evaluate('document.querySelector("#checkout-review del")'),null);
  assert.ok(await evaluate('document.querySelector("#checkout-review .delivery-offer").textContent.includes("above $65")'));
  await shot('desktop-checkout.png');
  await evaluate(`document.querySelector('#checkout-dialog').close();document.querySelector('[data-open-cart]').click();document.querySelector('[data-id=meowtrix][data-delta="1"]').click();document.querySelector('[data-id=meowtrix][data-delta="1"]').click()`);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$44")'));
  assert.equal(await evaluate('document.querySelector("#cart-summary .delivery-free")'),null,'Four sale masks still pay delivery');
  await evaluate('document.querySelector("#start-checkout").click()');
  assert.ok(await evaluate('document.querySelector("#checkout-review .total").textContent.includes("$44")'));
  await evaluate('document.querySelector("#checkout-form").requestSubmit()');
  assert.ok(decodeURIComponent(await evaluate('window.testWhatsappURL')).includes('Merchandise total: $40'));
  assert.ok(await evaluate('document.querySelector("#checkout-review").textContent.includes("$10 each")'));
  assert.ok(decodeURIComponent(await evaluate('window.testWhatsappURL')).includes('Applied price per mask: $10'));
  await evaluate(`document.querySelector('#checkout-dialog').close();document.querySelector('[data-open-cart]').click();document.querySelector('[data-id=meowtrix][data-delta="1"]').click()`);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$54")'));
  assert.equal(await evaluate('document.querySelector("#cart-summary .delivery-free")'),null,'Five masks at $50 still pay delivery');
  await evaluate(`document.querySelector('[data-id=meowtrix][data-delta="1"]').click()`);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$64")'));
  assert.equal(await evaluate('document.querySelector("#cart-summary .delivery-free")'),null,'Six masks at $60 still pay delivery');
  await evaluate(`document.querySelector('[data-id=meowtrix][data-delta="1"]').click()`);
  assert.ok(await evaluate('document.querySelector("#cart-summary .total").textContent.includes("$70")'));
  assert.equal(await evaluate('document.querySelector("#cart-summary .delivery-free del").textContent'),'Original delivery fee: $4');
  await evaluate('document.querySelector("#start-checkout").click()');
  assert.ok(await evaluate('document.querySelector("#checkout-review .total").textContent.includes("$70")'));
  assert.equal(await evaluate('document.querySelector("#checkout-review .delivery-free del").textContent'),'Original delivery fee: $4');
  assert.ok(await evaluate('document.querySelector("#checkout-review .delivery-free strong").textContent.includes("FREE")'));
  await shot('desktop-free-delivery.png');
  await evaluate('document.querySelector("#checkout-form").requestSubmit()');
  assert.ok(decodeURIComponent(await evaluate('window.testWhatsappURL')).includes('Merchandise total: $70'));
  await evaluate(`document.querySelector('#checkout-dialog').close();document.querySelector('[data-open-cart]').click();document.querySelector('[data-id=meowtrix][data-delta="-1"]').click();document.querySelector('[data-id=meowtrix][data-delta="-1"]').click();document.querySelector('[data-id=meowtrix][data-delta="-1"]').click();document.querySelector('#cart-drawer').close()`);
  for(const width of [320,375,390,768,1024,1440]){
    await viewport(width,900);await delay(150);
    const dims=await evaluate('({scroll:document.documentElement.scrollWidth,viewport:innerWidth})');assert.ok(dims.scroll<=dims.viewport,`No page overflow at ${width}: ${JSON.stringify(dims)}`);
    await evaluate(`document.querySelector(${JSON.stringify(width < 600 ? '.promotion-peek' : '[data-open-promotion]')}).click()`);
    const promotionDimensions=await evaluate('(()=>{const d=document.querySelector("#promotion-dialog"),r=d.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,scroll:d.scrollWidth,width:d.clientWidth}})()');
    assert.ok(promotionDimensions.left>=0&&promotionDimensions.right<=width&&promotionDimensions.top>=0&&promotionDimensions.bottom<=900&&promotionDimensions.scroll<=promotionDimensions.width,`Promotion fits at ${width}: ${JSON.stringify(promotionDimensions)}`);
    await evaluate('document.querySelector(".promotion-close").click()');
  }
  await viewport(320,568);await evaluate('scrollTo(0,0);document.querySelector(".promotion-peek").click()');await delay(100);
  assert.ok(await evaluate('(()=>{const r=document.querySelector("[data-promotion-shop]").getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()'),'Shop now stays visible on a small mobile screen');
  await evaluate('document.querySelector(".promotion-close").click()');
  await viewport(390,844);await evaluate('document.querySelector(".promotion-peek").click()');await shot('limited-time-offer-mobile.png');
  await evaluate('document.querySelector("[data-promotion-shop]").click()');
  await viewport(390,844);await evaluate('scrollTo(0,0)');await delay(500);await shot('mobile-home.png');
  await evaluate('document.querySelector(".menu-toggle").click()');assert.equal(await evaluate('document.querySelector("#mobile-menu").open'),true);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await evaluate('document.querySelector("#mobile-menu").open'),false);
  await delay(100);
  assert.equal(await evaluate('document.activeElement.classList.contains("menu-toggle")'),true);
  await evaluate('document.querySelector("[data-quick=fangzilla]").click()');
  assert.equal(await evaluate('document.querySelector("#quick-view").open'),true);await shot('mobile-product.png');
  for(let i=0;i<14;i++){await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});assert.ok(await evaluate('document.querySelector("#quick-view").contains(document.activeElement) || document.activeElement === document.body'));}
  await evaluate('document.querySelector("#quick-design").value="ginger-ninja";document.querySelector("#quick-design").dispatchEvent(new Event("change",{bubbles:true}));document.querySelector("#quick-add").click()');
  assert.ok(await evaluate('document.querySelector("#cart-body").textContent.includes("Ginger Ninja")'));
  await shot('mobile-bag.png');await evaluate('document.querySelector("#cart-drawer").close();document.querySelector("#shop").scrollIntoView()');await delay(700);await shot('mobile-collection.png');
  await evaluate('document.querySelector("[data-open-cart]").click();document.querySelector("#start-checkout").click()');
  assert.ok(await evaluate('document.querySelector("#start-checkout").textContent.includes("ORDER ON WHATSAPP")'));
  await evaluate('window.orderRequests=0;window.originalFetch=window.fetch;window.fetch=(...args)=>{window.orderRequests++;return window.originalFetch(...args)};document.querySelector("#place-order").click()');
  assert.equal(await evaluate('window.orderRequests'),0,'Disabled direct ordering cannot call the order service');
  assert.equal(orderEmails.length,0,'WhatsApp-only checkout sends no emails');
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'5','WhatsApp keeps the bag');
  assert.equal(await evaluate('document.querySelector("#whatsapp-fallback").hidden'),false);
  assert.equal(await evaluate('window.analyticsEvents.filter(e=>e.name==="order-completed").length'),0);
  await evaluate('window.fetch=window.originalFetch;window.MASKLAB.directOrdersEnabled=true;document.querySelector("#place-order").hidden=false;document.querySelector("#order-email-field").hidden=false;document.querySelector("[name=email]").disabled=false');
  await evaluate(`(()=>{const f=document.querySelector('#checkout-form');const values={name:'Order QA',email:'',phone:'+961 76 123 456',area:'Beirut',address:'Sample street'};Object.entries(values).forEach(([key,value])=>f.elements[key].value=value);document.querySelector('#place-order').click()})()`);
  assert.equal(await evaluate('document.querySelector("[name=email]").validity.valid'),false);
  assert.equal(orderEmails.length,0);
  assert.equal(await evaluate('window.analyticsEvents.filter(e=>e.name==="order-completed").length'),0);
  // WhatsApp remains usable after a missing-email validation error.
  await evaluate('document.querySelector("[value=whatsapp]").click()');
  assert.equal(await evaluate('document.querySelector("#whatsapp-fallback").hidden'),false);
  await evaluate(`document.querySelector('[name=email]').value='customer@example.com';document.querySelector('[name=email]').dispatchEvent(new Event('input',{bubbles:true}));window.originalFetch=window.fetch;window.fetch=async()=>new Response(JSON.stringify({error:'Please retry with the same details.'}),{status:503,headers:{'Content-Type':'application/json'}});document.querySelector('#place-order').click()`);
  await delay(100);
  assert.equal(await evaluate('document.querySelector("#order-success").hidden'),true);
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'5');
  assert.ok(await evaluate('document.querySelector("#order-status").textContent.includes("retry")'));
  assert.equal(await evaluate('document.querySelector("#checkout-fields").disabled'),false);
  assert.equal(await evaluate('window.analyticsEvents.filter(e=>e.name==="order-completed").length'),0,'Failed orders do not track revenue');
  assert.ok(await evaluate('window.analyticsEvents.some(e=>e.name==="whatsapp-checkout")'));
  assert.ok(await evaluate('window.analyticsEvents.filter(e=>e.name==="whatsapp-checkout").every(e=>e.data.currency==="USD" && typeof e.data.cart_value==="number" && !("revenue" in e.data))'));
  await shot('mobile-order-error.png');
  await evaluate('window.fetch=window.originalFetch;document.querySelector("#place-order").click();document.querySelector("#place-order").click()');
  assert.equal(await evaluate('document.querySelector("#checkout-fields").disabled'),true);
  await delay(400);
  assert.equal(orderEmails.length,1,'Double click sends only one batch');
  assert.equal(orderEmails[0].messageVersions.length,2);
  assert.equal(orderEmails[0].messageVersions[0].to[0].email,'customer@example.com');
  assert.equal(orderEmails[0].messageVersions[1].to[0].email,'owner@example.com');
  assert.equal(await evaluate('document.querySelector("#order-success").hidden'),false);
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'0');
  assert.ok(await evaluate('document.querySelector("#order-confirmation").textContent.includes("$54")'));
  assert.deepEqual(await evaluate('window.analyticsEvents.filter(e=>e.name==="order-completed")'),[{name:'order-completed',data:{revenue:54,currency:'USD'}}]);
  assert.deepEqual(await evaluate('window.analyticsEvents.filter(e=>e.name==="whatsapp-checkout").at(-1).data'),{cart_value:54,currency:'USD'});
  assert.ok(!(await evaluate('JSON.stringify(window.analyticsEvents)')).includes('customer@example.com'));
  assert.equal(await evaluate('location.protocol'),'http:','No email app is opened');
  assert.ok(!(await evaluate('JSON.stringify(localStorage)+JSON.stringify(sessionStorage)')).includes('customer@example.com'));
  await shot('mobile-order-success.png');
  await evaluate('document.querySelector("#checkout-dialog").close()');
  // A second successful response must use its authoritative total, not the cart's $19.
  // Replaying that same accepted reference later must not count as another order.
  for (let attempt=0;attempt<2;attempt++) {
    await evaluate(`document.querySelector('[data-add=clowbreaker]').click();document.querySelector('#start-checkout').click();
      (()=>{const f=document.querySelector('#checkout-form');const values={name:'Order QA',email:'customer@example.com',phone:'+961 76 123 456',area:'Beirut',address:'Sample street'};Object.entries(values).forEach(([key,value])=>f.elements[key].value=value);})();
      window.fetch=async()=>new Response(JSON.stringify({ok:true,orderId:'ML-1111111111111111',grandTotal:5000}),{status:200,headers:{'Content-Type':'application/json'}});
      document.querySelector('#place-order').click();document.querySelector('#place-order').click();`);
    await delay(100);
    assert.equal(await evaluate('document.querySelector("#order-success").hidden'),false);
    await evaluate('document.querySelector("#checkout-dialog").close()');
  }
  assert.deepEqual(await evaluate('window.analyticsEvents.filter(e=>e.name==="order-completed")'),[
    {name:'order-completed',data:{revenue:54,currency:'USD'}},
    {name:'order-completed',data:{revenue:50,currency:'USD'}}
  ]);
  assert.equal(orderEmails.length,1,'Additional response mocks do not send emails');
  await evaluate('window.fetch=window.originalFetch');
  await evaluate('document.querySelectorAll("img").forEach(img=>{img.loading="eager"})');await delay(800);
  assert.deepEqual(await evaluate('[...document.images].filter(i=>!i.complete||!i.naturalWidth).map(i=>i.src)'),[]);
  assert.deepEqual(errors,[]);assert.deepEqual(failedRequests,[]);
  const metaEvents = await evaluate('[...window.fbq.queue].filter(c=>c[0]==="trackSingle").map(c=>({name:c[2],data:c[3]}))');
  for (const name of ['PageView','ViewContent','AddToCart','InitiateCheckout']) assert.ok(metaEvents.some(e=>e.name===name),name);
  assert.equal(metaEvents.filter(e=>e.name==='Purchase').length,0,'Received COD requests and WhatsApp are not confirmed purchases');
  assert.ok(!JSON.stringify(metaEvents).includes('customer@example.com'));
  await evaluate('sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2");sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2-suppressed");localStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2");localStorage.setItem("masklab-cart-v1",JSON.stringify([{id:"clowbreaker",quantity:1}]));location.reload()');
  await delay(1000);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),true,'The entry offer also appears for a fresh visit with a saved bag');
  await evaluate('document.querySelector(".promotion-close").click()');await delay(100);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'X closes the entry offer');
  await evaluate('document.querySelector("[data-open-cart]").click();document.querySelector("#start-checkout").click()');
  await delay(1000);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'The automatic popup never interrupts checkout');
  assert.equal(await evaluate('document.querySelector("#checkout-dialog").open'),true);
  await evaluate('document.querySelector("#checkout-dialog").close();document.querySelector("[data-open-cart]").click();document.querySelector("[data-remove=clowbreaker]").click();document.querySelector("#cart-drawer").close()');await delay(1700);
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'0');
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'Closing checkout and emptying the bag do not revive an automatic offer');
  assert.ok(await evaluate('Number.isFinite(JSON.parse(sessionStorage.getItem("masklab-promotion-december-bundle-offers-2026-entry-v2-suppressed"))?.suppressedAt)'));
  await evaluate('sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2");sessionStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2-suppressed");localStorage.removeItem("masklab-promotion-december-bundle-offers-2026-entry-v2");localStorage.removeItem("masklab-cart-v1");location.reload()');await delay(500);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),true,'A fresh eligible page opens the offer again');
  await evaluate('document.querySelector(".promotion-close").click();document.querySelector("[data-quick=fangzilla]").click();document.querySelector("#quick-view").close()');await delay(1000);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'Viewing a product protects the rest of the shopping visit from automatic offers');
  await evaluate('document.querySelector(".promotion-peek").click();document.querySelector(".promotion-browse").click()');await delay(80);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'Manual offer browsing still works after shopping has suppressed automatic display');
  disablePromotion = true;
  await evaluate('location.reload()');await delay(1650);
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false);
  assert.ok(await evaluate('[...document.querySelectorAll("[data-open-promotion]")].every(button=>button.hidden)'),'Disabling the promotion hides both announcement and offer tab');
  assert.equal(await evaluate('document.querySelector(".product-info .price del")'),null);
  assert.equal(await evaluate('document.querySelector(".product-info .price strong").textContent'),'Price $15');
  assert.ok(!(await evaluate('document.querySelector(".collection-note").textContent')).includes('Limited-time offer'));
  assert.deepEqual(await evaluate('window.MASKLAB.pricing.bundles'),{1:1500,2:2600,3:3600,4:4000});
  assert.deepEqual(errors,[]);assert.deepEqual(failedRequests,[]);
  console.log('PASS: Limited-time offer entry popup, saved cooldown, announcement/offer tab reopening, Keep browsing/focus restoration, saved-bag entry and product/checkout suppression and whole-dollar sale pricing; desktop/mobile rendering; 11 products; mixed bundles; cart changes/removal/persistence; empty-form validation; encoded WhatsApp message; no PII storage; four-mask offer and $10 larger-order pricing; mobile menu/Escape; quick view/design switching; all images; no overflow at 320/375/390/768/1024/1440; no JS or HTTP errors; Meta automatic startup without prompt/Console, PageView, ViewContent, AddToCart, InitiateCheckout and no Purchase for order requests.');
  fs.writeFileSync(path.join(__dirname,'qa-result.txt'),'Passed Chromium browser QA at 320, 375, 390, 768, 1024 and 1440 px. Limited-time offer immediate entry popup, saved cooldown after session clearing, announcement/offer tab reopening, keyboard/Escape, Keep browsing and focus restoration, close and Shop now, desktop/mobile sizing, entry with a saved bag and product/checkout interruption prevention and both disabled-campaign triggers passed. Shopping, unavailable Bark Vader, WhatsApp-only checkout with hidden/disabled email controls and zero order-service requests, retained bag, and restored two-recipient COD checkout checks passed. Analytics checks passed for failed orders, double clicks, authoritative $54 and $50 order values, distinct orders, duplicate success suppression and WhatsApp separation. Meta automatic startup/refresh without a prompt or Console, navigation/Back, repeated URL/script deduplication, product views, cart additions and checkout events passed; no Purchase fired for order requests or WhatsApp. Umami and Brevo were mocked; Meta used a synthetic local-only ID and its live scripts/requests were blocked. No real emails, orders or analytics were sent. Live ingestion, email delivery, deployment and physical-device checks remain separate.\n');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{if(socket)socket.close();if(browser)browser.kill();if(server){server.closeAllConnections();server.close();}setTimeout(()=>process.exit(process.exitCode||0),500);});
