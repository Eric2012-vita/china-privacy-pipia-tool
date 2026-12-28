const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const base='http://legalaipay.test';
const file=path.join(__dirname,'..','us-compliance','index.html');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 for (const width of [390,1366]){
   const context=await browser.newContext({viewport:{width,height:844},acceptDownloads:true});
   const errs=[];
   await context.route('**/*', async r=>{
     const url=new URL(r.request().url());
     if(url.hostname!=='legalaipay.test')return r.abort();
     if(url.pathname==='/us-compliance/')return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:fs.readFileSync(file)});
     if(url.pathname==='/la-paywall.js')return r.fulfill({status:200,contentType:'text/javascript; charset=utf-8',body:fs.readFileSync(path.join(__dirname,'../la-paywall.js'))});
     return r.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errs.push(e.message));
   const start=async(s,flag='admt',other=false)=>{
      await page.goto(base+'/us-compliance/');
      for(const state of s)await page.locator('.stateBox[value="'+state+'"]').check();
      if(other)await page.locator('#nationwide').check();
      await page.locator('#revenue').selectOption('high');
      await page.getByRole('button',{name:'Next: refine'}).click();
      if(flag)await page.locator('#'+flag).check();
   };
   const run=async()=>{await page.getByRole('button',{name:'Run triage'}).click();return await page.locator('#out').innerText()};
   await start(['CA']);
   assert.equal(await page.locator('#caAdmtField').isVisible(),true);
   await page.locator('#caCoverage').selectOption('yes');
   await page.locator('#caDecision').selectOption('yes');
   await page.locator('#caHuman').selectOption('replace');
   let summary=await run();assert.match(summary,/Article 11 is likely applicable/);assert.match(summary,/January 1, 2027/);
   await page.getByText('What to do',{exact:true}).click();assert.match(await page.locator('#out').innerText(),/pre-use notice/i);
   await page.getByText('Templates',{exact:true}).click();assert.match(await page.locator('#out').innerText(),/§ 7221\(b\)/);
   await page.getByText('Export for counsel',{exact:true}).click();assert.match(await page.locator('#out').innerText(),/CCPA coverage: yes; significant decision using PI: yes; decisionmaking: replace/);
   // With zero credits, the unchanged paywall should intercept actual downloads.
   await page.getByRole('button',{name:'Download Word',exact:true}).click();assert.equal(await page.locator('#la-pw-modal').isVisible(),true);
   await page.getByRole('button',{name:'Cancel',exact:true}).click();
   // Synthetic legacy credits on intercepted test origin only; never used on production or payment provider.
   await page.evaluate(()=>localStorage.setItem('la_credits',JSON.stringify({credits:4,expires:Date.now()+3600000,type:'test-fixture'})));
   for (const name of ['Download summary (.md)','Download Word','Download HTML','Counsel memo (Word)']){
     const pending=page.waitForEvent('download');
     await page.getByRole('button',{name,exact:true}).click();
     const download=await pending, filename=await download.path();
     const body=fs.readFileSync(filename,'utf8');
     assert.match(body,/January 1, 2027/);assert.match(body,/pre-use notice/i);assert.match(body,/§ 7221\(b\)/);
     assert.match(body,/Consumer Opt-Out Mechanisms/);
   }
   assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('la_credits')).credits),0);
   for(const [flag,cov,dec,human,re] of [
      ['ai','yes','no','unknown',/advertising alone is excluded/],
      ['admt','unknown','yes','replace',/not a confirmed obligation/],
      ['admt','yes','yes','review',/qualifying substantive human involvement/],
      ['admt','yes','yes','unknown',/not a confirmed obligation/]
   ]){
      await start(['CA'],flag);await page.locator('#caCoverage').selectOption(cov);await page.locator('#caDecision').selectOption(dec);await page.locator('#caHuman').selectOption(human);
      assert.match(await run(),re);assert.doesNotMatch(await page.locator('#out').innerText(),/Article 11 is likely applicable/);
   }
   for(const [states,flag] of [[['VA'],'admt'],[['CA'],null]]){
     await start(states,flag);assert.equal(await page.locator('#caAdmtField').isVisible(),false);assert.doesNotMatch(await run(),/California ADMT:|January 1, 2027/);
   }
   await start([],'admt',true);assert.equal(await page.locator('#caAdmtField').isVisible(),true);assert.match(await run(),/not a confirmed obligation/);
   assert.deepEqual(errs,[]);
   console.log('PASS '+width+'px: scope controls, eight synthetic scenarios, rendered notices, paywall and four downloaded counsel outputs');
   await context.close();
 }
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
