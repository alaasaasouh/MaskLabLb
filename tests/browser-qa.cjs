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
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),true);
  for (const selector of ['#promotion-dialog','#bundle-grid','.announcement','.collection-toolbar','.bundle-note','#faq-list']) {
    assert.equal(await evaluate(`/\$(30|40|45|75)\b/.test(document.querySelector(${JSON.stringify(selector)}).textContent)`),false,'Storefront offers contain no bundle totals');
  }
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#promotion-prices strong")].map(e=>e.textContent)'),['$15','+1 FREE','+2 FREE']);
  assert.equal(await evaluate('document.querySelector(".product-info .price strong").textContent'),'Price $15');
  assert.equal(await evaluate('document.querySelector(".product-info .price del")'),null);
  await shot('limited-time-offer-desktop.png');
  await evaluate('document.querySelector(".promotion-browse").click()');
  // One paid mask requires no gift selection.
  await evaluate('document.querySelector("[data-add=clowbreaker]").click();document.querySelector("#start-checkout").click()');
  assert.equal(await evaluate('document.querySelector("#free-mask-picker").hidden'),true);
  assert.equal(await evaluate('document.querySelectorAll("[data-free-slot]").length'),0);
  assert.ok(await evaluate('document.querySelector("#checkout-review .total").textContent.includes("$19")'));
  await evaluate('document.querySelector("#checkout-dialog").close();document.querySelector("[data-add=meowtrix]").click();document.querySelector("#start-checkout").click()');
  // Two paid masks unlock exactly one additional free design.
  assert.equal(await evaluate('document.querySelectorAll("[data-free-slot]").length'),1);
  assert.equal(await evaluate('document.querySelector("#free-mask-picker").hidden'),false);
  assert.equal(await evaluate('document.querySelector("#checkout-form").checkValidity()'),false);
  assert.equal(await evaluate('[...document.querySelectorAll("[data-free-slot] option")].some(o=>o.value==="bark-vader")'),false);
  await evaluate(`(()=>{const f=document.querySelector('#checkout-form');const values={name:'Gift QA',phone:'+961 76 123 456',area:'Beirut',address:'Test street'};Object.entries(values).forEach(([key,value])=>f.elements[key].value=value);window.open=url=>{window.testWhatsappURL=url;return null};f.requestSubmit()})()`);
  assert.equal(await evaluate('typeof window.testWhatsappURL'),'undefined','Incomplete gifts block submission');
  await evaluate(`(()=>{const s=document.querySelector('[data-free-slot]');s.value='fangzilla';s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#checkout-form').requestSubmit()})()`);
  let message=decodeURIComponent(await evaluate('window.testWhatsappURL'));
  for(const value of ['Paid masks: 2','Free masks: 1','Total masks: 3','Fangzilla','FREE MASK','Merchandise total: $30','Order total: $34']) assert.ok(message.includes(value),value);
  assert.ok(await evaluate('document.querySelector("#checkout-review").textContent.includes("Fangzilla")'));
  assert.equal(await evaluate('document.querySelectorAll(".cart-item").length'),2,'Gifts stay out of the paid bag');
  // Back and re-open retains free choices until a paid quantity changes.
  await evaluate('document.querySelector("#checkout-dialog").close();document.querySelector("[data-open-cart]").click();document.querySelector("#start-checkout").click()');
  assert.equal(await evaluate('document.querySelector("[data-free-slot]").value'),'fangzilla');
  await evaluate(`document.querySelector('#checkout-dialog').close();document.querySelector('[data-open-cart]').click();document.querySelector('[data-id=meowtrix][data-delta="1"]').click();document.querySelector('#start-checkout').click()`);
  assert.equal(await evaluate('document.querySelectorAll("[data-free-slot]").length'),2);
  assert.ok(await evaluate('[...document.querySelectorAll("[data-free-slot]")].every(s=>s.value==="")'),'Changing paid quantity clears free picks');
  assert.equal(await evaluate('document.querySelector("#whatsapp-fallback").hidden'),true);
  assert.ok(await evaluate('document.querySelector("#checkout-review .total").textContent.includes("$49")'));
  await evaluate(`(()=>{const picks=document.querySelectorAll('[data-free-slot]');picks[0].value='clowbreaker';picks[0].dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#checkout-form').requestSubmit()})()`);
  assert.ok(decodeURIComponent(await evaluate('window.testWhatsappURL')).includes('Paid masks: 2'),'A partially selected second offer cannot submit');
  await evaluate(`(()=>{const s=document.querySelectorAll('[data-free-slot]')[1];s.value='clowbreaker';s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#checkout-form').requestSubmit()})()`);
  message=decodeURIComponent(await evaluate('window.testWhatsappURL'));
  for(const value of ['Paid masks: 3','Free masks: 2','Total masks: 5','Clawbreaker','FREE MASK | Item total: $0','Merchandise total: $45','Order total: $49']) assert.ok(message.includes(value),value);
  assert.ok(await evaluate('document.querySelector("#checkout-review .review-items").textContent.includes("FREE")'));
  assert.equal(orderEmails.length,0,'WhatsApp flow never sends emails');
  await shot('desktop-free-mask-checkout.png');
  for(const width of [320,375,390,768,1024,1440]) {
    await viewport(width,900);await delay(100);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'),'No page overflow at '+width);
    assert.ok(await evaluate('document.querySelector("#checkout-dialog").scrollWidth<=document.querySelector("#checkout-dialog").clientWidth+1'),'No checkout overflow at '+width);
  }
  await viewport(390,844);await shot('mobile-free-mask-checkout.png');
  // The optional direct checkout sends separate free lines to the server.
  await evaluate(`window.MASKLAB.directOrdersEnabled=true;document.querySelector('#place-order').hidden=false;document.querySelector('#order-email-field').hidden=false;document.querySelector('[name=email]').disabled=false;document.querySelector('[name=email]').value='customer@example.com';document.querySelector('#place-order').click()`);
  await delay(700);
  assert.equal(orderEmails.length,1);
  assert.ok(orderEmails[0].messageVersions.every(v=>v.textContent.includes('Free masks: 2')&&v.textContent.includes('Clawbreaker x 2')&&v.textContent.includes('FREE')&&v.textContent.includes('Total due on delivery: $49')));
  assert.equal(await evaluate('document.querySelector("#order-success").hidden'),false);
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'0');
  assert.equal(await evaluate('JSON.stringify(localStorage).includes("customer@example.com")'),false);
  await evaluate('document.querySelector("#checkout-dialog").close();document.querySelector("[data-add=clowbreaker]").click();location.reload()');await delay(700);
  assert.equal(await evaluate('document.querySelector(".cart-count").textContent'),'1','Paid bag persists');
  assert.equal(await evaluate('document.querySelector("#promotion-dialog").open'),false,'Shopping suppression persists');
  await evaluate('document.querySelector(".promotion-peek").click()');
  for(const width of [320,375,390,768,1024,1440]) {
    await viewport(width,844);await delay(80);
    assert.ok(await evaluate('document.querySelector("#promotion-dialog").scrollWidth<=document.querySelector("#promotion-dialog").clientWidth+1'),'No offer overflow at '+width);
  }
  await viewport(390,844);await shot('limited-time-offer-mobile.png');
  assert.deepEqual(errors,[]);assert.deepEqual(failedRequests,[]);
  const result='PASS: storefront has offer wording without bundle totals; $15 paid masks; one paid without gifts, two paid plus one free, three paid plus two free; missing/partial selections blocked; same-design gifts; unavailable designs excluded; free selections retained on reopening and reset after paid changes; exact WhatsApp and mocked email totals; paid bag persistence; popup suppression; no personal details in storage; no JS/HTTP errors or horizontal overflow at 320/375/390/768/1024/1440px. No real messages, emails or analytics sent.';
  console.log(result);fs.writeFileSync(path.join(__dirname,'qa-result.txt'),result+'\n');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{if(socket)socket.close();if(browser)browser.kill();if(server){server.closeAllConnections();server.close();}setTimeout(()=>process.exit(process.exitCode||0),500);});
