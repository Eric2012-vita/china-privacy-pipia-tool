const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const errors=[];
 async function pageFor(viewport={width:390,height:844}){
  const ctx=await browser.newContext({viewport,acceptDownloads:true});
  await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());const map={'/pipia':'pipia.html','/pipia-handoff.js':'pipia-handoff.js','/la-paywall.js':'la-paywall.js'};
   const name=map[u.pathname];
   if(u.hostname==='legalaipay.test'&&name)return route.fulfill({status:200,contentType:name.endsWith('.js')?'text/javascript':'text/html; charset=utf-8',body:fs.readFileSync(path.join(__dirname,'..',name))});
   return route.abort();
  });
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());await page.goto('https://legalaipay.test/pipia');
  await page.locator('#localReviewPanel').waitFor({state:'visible'});return page;
 }
 async function save(page,id){const [d]=await Promise.all([page.waitForEvent('download',{timeout:20000}),page.locator('#'+id).click()]);return JSON.parse(fs.readFileSync(await d.path(),'utf8'));}
 async function load(page,obj,pattern){await page.locator('#localFile').setInputFiles({name:'handoff.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});await page.waitForFunction(p=>document.getElementById('localReviewMessage').textContent.includes(p),pattern);}
 async function authorInit(page){
  await page.getByRole('button',{name:'Open Expert Mode →'}).click();
  await page.locator('#authorName').fill('Business Author');
  await page.locator('#refNo').fill('DEMO-001');
  await page.locator('#projectName').fill('Factory inventory');
  await page.locator('#bizFunction').fill('Operations');
  assert.equal(await page.locator('#dpoName').isDisabled(),true);
  await page.getByRole('button',{name:'Next: Data Collection →'}).click();
  await page.locator('#fieldTriggerText').click();
  await page.locator('#fieldPanel input[value="Email 电子邮箱"]').check();
  await page.locator('#purposeTriggerText').click();
  await page.locator('#purposePanel input[value="Service Delivery 履行合同/提供服务"]').check();
  await page.locator('#contextDataset').fill('Inventory context evidence');
  await page.locator('#dataQuantity').fill('100 test records');
  await page.getByRole('button',{name:'Next: Processing & Storage →'}).click();
  const storage=page.locator('#storageDept');await storage.fill('IT department');
  await page.getByRole('button',{name:'Next: Module Triggers →'}).click();
  await page.getByRole('button',{name:'Next: Module Assessment →'}).click();
  await page.locator('#mh_m1').click();
  const select=page.locator('#mb_m1 select').first();await select.selectOption('b');
  const remarks=page.locator('#mb_m1 input[placeholder="Remarks 备注"]').first();await remarks.fill('Test necessity evidence');
  assert.equal(await page.locator('#dpo_m1_riskcomment').isDisabled(),true);
 }
 const a=await pageFor();await authorInit(a);
 const draft=await save(a,'localDraftSave');assert.equal(draft.schema,'legalaipay.local-draft.v1');
 const b=await pageFor({width:1366,height:850});await load(b,draft,'Draft restored');
 assert.equal(await b.locator('#projectName').inputValue(),'Factory inventory');
 assert.equal(await b.locator('#dataQuantity').inputValue(),'100 test records');
 assert.equal(await b.locator('#storageDept').inputValue(),'IT department');
 assert.equal(await b.locator('#mb_m1 input[placeholder="Remarks 备注"]').first().inputValue(),'Test necessity evidence');
 console.log('PASS full cross-device draft restoration including module inputs');
 const submitted=await save(b,'localSubmit');
 await b.waitForFunction(()=>document.getElementById('localReviewStatus').textContent.includes('Submitted snapshot locked'));
 assert.equal(submitted.status,'submitted');assert.equal(submitted.revisions.length,1);
 assert.equal(await b.locator('#projectName').isDisabled(),true);
 const reviewer=await pageFor();await load(reviewer,submitted,'Submitted fields are read-only');
 assert.equal(await reviewer.locator('#projectName').isDisabled(),true);
 assert.equal(await reviewer.locator('#dataQuantity').isDisabled(),true);
 assert.equal(await reviewer.locator('#dpoName').isDisabled(),false);
 assert.equal(await reviewer.locator('#mb_m1 input[placeholder="Remarks 备注"]').first().isDisabled(),true);
 assert.equal(await reviewer.locator('#dpo_m1_riskcomment').isDisabled(),false);
 await reviewer.locator('#localReviewerName').fill('Legal Reviewer');
 await reviewer.locator('#localOpinion').fill('Return for additional context');
 await reviewer.locator('#localActions').fill('Clarify actual retention');
 const returned=await save(reviewer,'localReturn');assert.equal(returned.status,'returned');
 assert.deepEqual(returned.revisions[0].snapshot,submitted.revisions[0].snapshot);
 assert.equal(returned.revisions[0].digest,submitted.revisions[0].digest);
 console.log('PASS reviewer fields separate, business immutable, review returned with original snapshot retained');
 const rev=await pageFor({width:1366,height:850});await load(rev,returned,'Returned for changes');
 assert.equal(await rev.locator('#projectName').isEnabled(),true);assert.equal(await rev.locator('#dpoName').isDisabled(),true);
 await rev.locator('#projectName').fill('Factory inventory revised');
 const resubmit=await save(rev,'localSubmit');assert.equal(resubmit.status,'submitted');assert.equal(resubmit.revisions.length,2);assert.deepEqual(resubmit.revisions[0],returned.revisions[0]);
 const finalReviewer=await pageFor();await load(finalReviewer,resubmit,'Submitted fields are read-only');
 const badName=finalReviewer.locator('#localReviewerName');await badName.fill('Business Author');await finalReviewer.locator('#localOpinion').fill('Approved after revision');
 await finalReviewer.locator('#localApprove').click();await finalReviewer.waitForFunction(()=>document.getElementById('localReviewMessage').textContent.includes('distinct'));
 await badName.fill('Legal Reviewer');await finalReviewer.locator('#localActions').fill('Maintain safeguards');
 const approved=await save(finalReviewer,'localApproveConditions');assert.equal(approved.status,'approved_with_conditions');assert.equal(approved.revisions.length,2);assert.deepEqual(approved.revisions[0],resubmit.revisions[0]);assert.deepEqual(approved.revisions[1].snapshot,resubmit.revisions[1].snapshot);
 const reopen=await pageFor();await load(reopen,approved,'Approved file opened read-only');
 assert.equal(await reopen.locator('#projectName').isDisabled(),true);assert.equal(await reopen.locator('#dpoName').isDisabled(),true);assert.equal(await reopen.locator('#localApprove').isDisabled(),true);
 console.log('PASS returned revision can be resubmitted; separate declared reviewer and approval read-only');
 const bad=structuredClone(approved);bad.revisions[0].snapshot.static[0].value='TAMPER';
 await load(reopen,bad,'integrity check failed');assert.equal(await reopen.locator('#projectName').inputValue(),'Factory inventory revised');
 await load(reopen,{...approved,tool:'dpia'},'Not a valid PIPIA');
 assert.equal(await reopen.locator('#projectName').inputValue(),'Factory inventory revised');
 console.log('PASS altered and wrong-tool packages rejected without changing loaded data');
 assert.deepEqual(errors,[]);console.log('PASS no uncaught JS errors');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
