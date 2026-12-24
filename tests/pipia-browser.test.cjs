const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({viewport:{width:390,height:844}});
 await context.route('**/*', async route=>{
  const u=new URL(route.request().url());
  const map={'/pipia':'pipia.html','/privacy-policy-generator':'privacy-policy-generator.html','/la-paywall.js':'la-paywall.js'};
  if(u.hostname==='legalaipay.test' && map[u.pathname]){
    const filename=map[u.pathname];return route.fulfill({status:200,contentType:filename.endsWith('.js')?'text/javascript':'text/html; charset=utf-8',body:fs.readFileSync(path.join(__dirname,'..',filename))});
  }
  return route.abort();
 });
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>d.dismiss());
 await page.goto('http://legalaipay.test/pipia');
 await page.getByRole('button',{name:'Open Expert Mode →'}).click();
 await page.getByRole('button',{name:'Next: Data Collection →'}).click();
 await page.locator('#fieldTriggerText').click();
 const anon='Confirmed Anonymous Data 已确认匿名化数据',link='Linkable De-identified/Aggregated Data 可关联的去标识化/聚合数据',legacy='Aggregated/Anonymized Data 聚合匿名数据';
 const check=async v=>page.locator('#fieldPanel input[value='+JSON.stringify(v)+']').check();
 await check(anon); await check('Email 电子邮箱');
 assert.match(await page.locator('#anonymousFieldsList').innerText(),/已确认匿名化数据/);
 assert.match(await page.locator('#personalFieldsList').innerText(),/电子邮箱/);
 assert.doesNotMatch(await page.locator('#personalFieldsList').innerText(),/已确认匿名化数据/);
 console.log('PASS mobile PIPIA mixed checkbox and rendered classification');
 await check(link); await check(legacy);
 assert.match(await page.locator('#personalFieldsList').innerText(),/可关联/);
 assert.match(await page.locator('#reviewFieldsList').innerText(),/可识别性待核实/);
 console.log('PASS mobile PIPIA linkable and legacy classification');
 const payload=await page.evaluate(()=>buildPolicyHandoff());
 assert.equal(payload.rawDataFields.length,4);
 assert.equal(payload.rawDataFields.find(x=>x.name.includes('聚合匿名数据')).classification.needsReview,true);
 // Use the production handoff function on the isolated fixture; the public button's unrelated pre-existing completeness gate is not modified.
 await Promise.all([page.waitForURL('**/privacy-policy-generator?*'),page.evaluate(()=>generatePrivacyPolicy())]);
 await page.locator('.j-card[data-j="cn"]').click();
 await page.getByRole('button',{name:/Import from PIPIA/}).click();
 await page.locator('#wizard-cn .step.active .btn-primary').click();
 assert.match(await page.locator('#cn_pipia_identifiability_review').innerText(),/旧版聚合匿名数据/);
 assert.equal(await page.locator('#cn_data_grid input[data-id="email"]').isChecked(),true);
 assert.equal(await page.locator('#cn_data_grid input[data-id="linkable_data"]').isChecked(),true);
 const actual=await page.evaluate(()=>{generateCN();return outputHTML.full});
 assert.match(actual,/待核实旧聚合匿名数据/);
 assert.match(actual,/可关联个人的去标识化或聚合信息/);
 assert.doesNotMatch(actual,/已确认匿名化数据/);
 console.log('PASS production handoff function to generator import and generated policy');
 assert.deepEqual(errors,[]);
 console.log('PASS no uncaught page JS errors');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
