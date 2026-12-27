const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({viewport:{width:390,height:844}});
 const errors=[];
 await context.route('**/*', async r=>{
  const u=new URL(r.request().url());
  const p=u.pathname==='/'?'index.html':u.pathname.replace(/^\//,'')+(u.pathname.includes('.')?'':'.html');
  const allow=['index.html','pricing.html','checkout.html','thank-you.html','pipia.html','compliance-file.html','la-paywall.js'];
  if(u.hostname!=='legalaipay.test'||!allow.includes(p))return r.abort();
  return r.fulfill({status:200,contentType:p.endsWith('.js')?'text/javascript':'text/html; charset=utf-8',body:fs.readFileSync(path.join(__dirname,'..',p))});
 });
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());
 const base='http://legalaipay.test';
 const readCredits=()=>page.evaluate(()=>[localStorage.getItem('la_credits'),localStorage.getItem('lap_paid_export_v1')]);
 await page.goto(base);
 const hero=page.locator('.hero a[href="/pricing"]');assert.equal(await hero.isVisible(),true);await hero.click();
 await page.waitForURL('**/pricing');assert.match(await page.locator('main').innerText(),/\$4\.99/);assert.match(await page.locator('main').innerText(),/\$20/);assert.doesNotMatch(await page.locator('body').innerText(),/\$29|\$9\b/);assert.equal(await page.locator('a[href*="paypal.com"]').count(),0);
 assert.match(await page.locator('body').innerText(),/temporarily paused/);
 await page.locator('#langToggle').click();assert.match(await page.locator('h1').innerText(),/免费试用/);await page.locator('#langToggle').click();
 for (const [plan,amount] of [['single','$4.99'],['bundle','$20']]){
  await page.goto(base+'/pricing');await page.locator('a[href="/checkout?plan='+plan+'"]').click();
  assert.equal(await page.locator('#plan').inputValue(),plan);
  const href=decodeURIComponent(await page.locator('#invoiceBtn').getAttribute('href'));
  assert.ok(href.startsWith('mailto:hello@legalaipay.com?'));assert.ok(href.includes(amount));
  assert.deepEqual(await readCredits(),[null,null]);
 }
 console.log('PASS mobile pricing navigation, both bilingual prices and manual order routes');
 // Return query status is not authoritative; no credit issuance and no unsafe return.
 await page.goto(base+'/checkout?plan=business&status=success&return=https%3A%2F%2Fexample.invalid');
 assert.equal(await page.locator('#returnBtn').getAttribute('href'),'/pricing');assert.deepEqual(await readCredits(),[null,null]);
 await page.goto(base+'/thank-you?plan=bundle');assert.deepEqual(await readCredits(),[null,null]);
 assert.match(await page.locator('main').innerText(),/do not pay again/i);
 console.log('PASS unauthenticated returns never create entitlements; external return disallowed');
 const legacy=JSON.stringify({credits:2,expires:Date.now()+3600000,type:'bundle'});
 await page.evaluate(v=>localStorage.setItem('la_credits',v),legacy);
 await page.reload();assert.equal((await readCredits())[0],legacy);assert.equal(await page.locator('#legacy-status').isVisible(),true);
 console.log('PASS existing credits preserved, no credit added on reload');
 await page.evaluate(()=>localStorage.clear());await page.goto(base+'/pipia');
 await page.evaluate(()=>guardedExportReport());
 assert.equal(await page.locator('#la-pw-modal').count(),0);
 const modal=page.locator('#paywallModal');
 assert.equal(await modal.locator('a[href*="plan=single"]').count(),1);assert.equal(await modal.locator('a[href*="plan=bundle"]').count(),1);
 assert.match(await modal.textContent(),/当前报告可免费导出/);
 console.log('PASS PIPIA beta export choice and no duplicate paywall');
 await page.goto(base+'/compliance-file');await page.locator('#paidExportBtn').click();await page.waitForURL('**/checkout.html?*');
 assert.equal(await page.locator('#plan').inputValue(),'business');assert.deepEqual(await readCredits(),[null,null]);assert.deepEqual(errors,[]);
 console.log('PASS compliance-file business enquiry; no uncaught JS errors');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
