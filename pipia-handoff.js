/* Local file handoff: UI workflow only, not authentication or electronic signature. */
(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  const SCHEMA='legalaipay.local-review.v1', FORM='pipia-form-v1', DRAFT='legalaipay.local-draft.v1';
  const MAX_BYTES=2*1024*1024;
  const statuses=['submitted','returned','approved','approved_with_conditions'];
  let envelope=null, mode='author', busy=false, rebuilding=false;
  let previousModuleKey='', disabledBefore=new WeakMap();
  const nativeBuild=window.buildModuleForms;
  const nativeGo=window.goToStep;
  const nativeRenderSummary=window.generateSummary;
  const dup=x=>JSON.parse(JSON.stringify(x));
  const now=()=>new Date().toISOString();
  const normalize=x=>String(x||'').trim();
  const str=(v,max=50000)=>typeof v==='string'&&v.length<=max;
  const namesEqual=(a,b)=>normalize(a).toLowerCase()===normalize(b).toLowerCase();
  function requireThat(ok,msg){if(!ok)throw Error(msg);}
  function canonical(x,depth=0){
    requireThat(depth<36,'Package nesting is too deep.');
    if(x===null||typeof x==='boolean'||typeof x==='string'||typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x);
    if(Array.isArray(x))return '['+x.map(y=>canonical(y,depth+1)).join(',')+']';
    requireThat(x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype,'Unsupported package value.');
    return '{'+Object.keys(x).sort().map(k=>{requireThat(!['__proto__','constructor','prototype'].includes(k),'Unsafe package key.');return JSON.stringify(k)+':'+canonical(x[k],depth+1);}).join(',')+'}';
  }
  async function hash(x){
    requireThat(!!globalThis.crypto?.subtle,'Secure browser context is required for SHA-256.');
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(x)));
    return Array.from(new Uint8Array(bytes)).map(b=>b.toString(16).padStart(2,'0')).join('');
  }
  const dt=x=>str(x,40)&&!isNaN(Date.parse(x));
  const validHash=x=>str(x,64)&&/^[a-f0-9]{64}$/.test(x);
  function assertControls(rows){
    requireThat(Array.isArray(rows)&&rows.length<5000,'Malformed control list.');
    const seen=new Set();
    for(const row of rows){requireThat(row&&str(row.key,900)&&!seen.has(row.key)&&(str(row.value)||typeof row.value==='boolean'),'Invalid or duplicate control value.');seen.add(row.key);}
  }
  function assertPills(rows){
    requireThat(Array.isArray(rows)&&rows.length<100,'Malformed radio selection list.');
    const seen=new Set();
    for(const row of rows){requireThat(row&&str(row.id,150)&&!seen.has(row.id)&&Number.isInteger(row.index)&&row.index>=-1&&row.index<100,'Invalid radio selection.');seen.add(row.id);}
  }
  function assertTasks(rows){
    requireThat(Array.isArray(rows)&&rows.length<500,'Malformed action items.');
    for(const t of rows) requireThat(t&&Number.isInteger(t.module)&&t.module>=1&&t.module<=8&&str(t.assignee,80)&&str(t.description,2000)&&str(t.descCn,2000)&&['high','medium','low'].includes(t.priority)&&str(t.status,40),'Invalid action item.');
  }
  function assertSnapshot(s){
    requireThat(s&&s.form===FORM&&Array.isArray(s.modules)&&s.modules.every(n=>Number.isInteger(n)&&n>=1&&n<=8)&&new Set(s.modules).size===s.modules.length&&Array.isArray(s.fields)&&s.fields.length<100,'Unexpected assessment format.');
    assertControls(s.static);assertControls(s.module);assertPills(s.pills);assertTasks(s.tasks);
    for(const f of s.fields)requireThat(f&&str(f.name,250)&&str(f.minScenario,20)&&str(f.consentMethod,40)&&str(f.remarks)&&str(f.purpose),'Invalid field assessment.');
  }
  function assertReviewDetails(d){requireThat(d&&str(d.preComment),'Invalid review details.');assertControls(d.controls);assertPills(d.pills);assertTasks(d.tasks);}
  function authorBody(e,r,prior){return {schema:SCHEMA,tool:'pipia',id:e.id,revision:r.revision,author:r.author,submittedAt:r.submittedAt,snapshot:r.snapshot,previousReviewDigest:prior?.review?.digest||null};}
  function reviewBody(e,r,q){return {schema:SCHEMA,tool:'pipia',id:e.id,revision:r.revision,authorDigest:r.digest,reviewer:q.reviewer,decision:q.decision,opinion:q.opinion,actions:q.actions,reviewedAt:q.reviewedAt,details:q.details};}
  async function validateReview(e){
    requireThat(e&&e.schema===SCHEMA&&e.tool==='pipia'&&str(e.id,100)&&/^[a-zA-Z0-9_-]+$/.test(e.id)&&statuses.includes(e.status)&&Array.isArray(e.revisions)&&e.revisions.length>0&&e.revisions.length<=40,'Not a valid PIPIA handoff package.');
    for(let i=0;i<e.revisions.length;i++){
      const r=e.revisions[i],prior=e.revisions[i-1];
      requireThat(r&&r.revision===i+1&&str(r.author,200)&&normalize(r.author)&&dt(r.submittedAt)&&validHash(r.digest),'Invalid revision record.');
      assertSnapshot(r.snapshot);
      requireThat(r.digest===await hash(authorBody(e,r,prior)),'Author snapshot integrity check failed.');
      if(r.review!==null){
        const q=r.review;requireThat(q&&str(q.reviewer,200)&&normalize(q.reviewer)&&!namesEqual(r.author,q.reviewer)&&['returned','approved','approved_with_conditions'].includes(q.decision)&&str(q.opinion)&&normalize(q.opinion)&&str(q.actions)&&dt(q.reviewedAt)&&validHash(q.digest),'Invalid review record.');
        if(q.decision!=='approved')requireThat(normalize(q.actions),'Changes or conditions are required.');
        assertReviewDetails(q.details);
        requireThat(q.digest===await hash(reviewBody(e,r,q)),'Review integrity check failed.');
      }
      if(i<e.revisions.length-1)requireThat(r.review?.decision==='returned','A new revision requires the prior record to be returned.');
    }
    const last=e.revisions.at(-1);
    requireThat(e.status===(last.review?.decision||'submitted'),'File status does not match reviewed history.');
    return e;
  }
  function reviewerControl(el){
    return !!(el.closest('.dpo-box,#step5,#dpoPreModuleRec')||/^(dpoName|dpoDept|dpoPos|dpo_|dpoPreModuleComment)/.test(el.id||'')||/^dpo_/.test(el.name||''));
  }
  function locked(reviewer){return mode==='author'?reviewer:mode==='reviewer'?!reviewer:true;}
  function controlList(part){
    return [...document.querySelector('div.container').querySelectorAll('input,select,textarea')].filter(el=>{
      if(['button','submit','file','reset','hidden','search'].includes(el.type)||el.classList.contains('ms-search')||el.id==='fieldSearch'||el.id==='purposeSearch')return false;
      if(part==='review')return reviewerControl(el);
      if(reviewerControl(el))return false;
      return part==='module'?!!el.closest('#moduleFormsContainer'):!el.closest('#moduleFormsContainer');
    });
  }
  function keyMap(part){
    const map=new Map(),counts=new Map();
    for(const el of controlList(part)){
      const group=el.closest('[id^="mb_m"],.step-section')?.id||'root';
      const kind=el.type||el.tagName.toLowerCase();
      const base=el.id?'id:'+el.id:[group,kind,el.name||'',el.getAttribute('placeholder')||'',kind==='checkbox'||kind==='radio'?el.value:'',el.getAttribute('data-task')||'',el.getAttribute('onchange')||''].join('|');
      const n=counts.get(base)||0;counts.set(base,n+1);map.set(base+'#'+n,el);
    }
    return map;
  }
  const readControls=part=>[...keyMap(part)].map(([key,el])=>({key,value:el.type==='checkbox'||el.type==='radio'?el.checked:String(el.value)}));
  function readPills(reviewer){
    return [...document.querySelector('div.container').querySelectorAll('.radio-pills[id]')].filter(g=>!!g.querySelector('span.radio-pill')&&reviewerControl(g)===reviewer).map(g=>({id:g.id,index:[...g.querySelectorAll('span.radio-pill')].findIndex(x=>x.classList.contains('selected'))}));
  }
  function applyControls(rows,part,strict=true){
    assertControls(rows);const map=keyMap(part);
    if(strict)requireThat(rows.length===map.size&&rows.every(r=>map.has(r.key)),'Form version differs; reopen the original version or prepare a fresh revision.');
    for(const row of rows){
      const el=map.get(row.key);if(!el)continue;
      if(el.type==='radio'||el.type==='checkbox'){requireThat(typeof row.value==='boolean','Checkbox/radio value mismatch.');el.checked=row.value;el.closest('.check-item')?.classList.toggle('selected',el.checked);const yn=el.closest('.yn-question');if(yn&&el.checked){yn.classList.remove('yn-answered-yes','yn-answered-no');yn.classList.add(el.value==='yes'?'yn-answered-yes':'yn-answered-no');}}
      else {requireThat(typeof row.value==='string','Text value mismatch.');if(el.tagName==='SELECT')requireThat([...el.options].some(o=>o.value===row.value)||row.value===''&&el.options.length===0,'Unknown option in file.');el.value=row.value;}
    }
  }
  function applyPills(rows,reviewer,strict=true){
    assertPills(rows);const actual=readPills(reviewer);if(strict)requireThat(rows.length===actual.length&&rows.every(r=>actual.some(a=>a.id===r.id)),'Radio selections differ from this form version.');
    for(const row of rows){const group=$(row.id);if(!group||reviewerControl(group)!==reviewer)continue;const pills=[...group.querySelectorAll('span.radio-pill')];requireThat(row.index<pills.length,'Unknown radio option.');pills.forEach((p,i)=>p.classList.toggle('selected',i===row.index));}
  }
  function tasksSnapshot(){return actionTasks.map(t=>({module:Number(t.module),assignee:String(t.assignee||''),description:String(t.description||''),descCn:String(t.descCn||''),priority:String(t.priority||'medium'),status:String(t.status||'open')}));}
  function restoreTasks(rows){assertTasks(rows);actionTasks=rows.map((t,i)=>({...dup(t),id:'handoff_'+i}));renderTaskTracker();}
  function readFields(){return dataFields.map(f=>({name:String(f.name),minScenario:String(f.minScenario||''),consentMethod:String(f.consentMethod||''),remarks:String(f.remarks||''),purpose:String(f.purpose||'')}));}
  function applyFields(rows){
    requireThat(rows.length===dataFields.length&&rows.every((x,i)=>x.name===dataFields[i].name),'Selected data fields differ from this form version.');
    rows.forEach((x,i)=>{const f=dataFields[i];f.minScenario=x.minScenario;f.consentMethod=x.consentMethod;f.remarks=x.remarks;f.purpose=x.purpose;});
  }
  function moduleKey(){return Array.from(triggeredModules).sort((a,b)=>a-b).join(',')+'|'+dataFields.map(f=>f.name).join('|');}
  function buildFresh(keep=true){
    if(rebuilding)return;
    const key=moduleKey();if(previousModuleKey===key&&$('moduleFormsContainer').querySelector('.module-header'))return;
    const sameFields=previousModuleKey.split('|').slice(1).join('|')===key.split('|').slice(1).join('|');
    const b=keep?readControls('module').filter(x=>sameFields||!x.key.startsWith('mb_m1|')):[],r=keep?readControls('review').filter(x=>x.key.includes('dpo_m')||x.key.includes('mb_m')):[],pills=keep?readPills(false):[];
    rebuilding=true;try{nativeBuild();previousModuleKey=key;if(keep){applyControls(b,'module',false);applyControls(r,'review',false);applyPills(pills,false,false);}renderTaskTracker();}finally{rebuilding=false;}applyLocks();
  }
  function prepare(){
    recalcTriggers();buildFresh(true);
  }
  function snapshot(){
    prepare();
    const s={form:FORM,modules:Array.from(triggeredModules).sort((a,b)=>a-b),static:readControls('static'),module:readControls('module'),pills:readPills(false),fields:readFields(),tasks:tasksSnapshot()};assertSnapshot(s);return s;
  }
  function restoreBusiness(s){
    assertSnapshot(s);
    applyControls(s.static,'static');
    applyPills(s.pills,false,false);
    const other=document.querySelector('input[name=controller][value=other]');if($('controllerOther'))$('controllerOther').style.display=other?.checked?'block':'none';
    if($('priorRef'))$('priorRef').style.display=$('priorPipia')?.querySelectorAll('.radio-pill')[1]?.classList.contains('selected')?'block':'none';
    if($('moduleSelect'))$('moduleSelect').style.display=$('contentType')?.querySelectorAll('.radio-pill')[1]?.classList.contains('selected')?'block':'none';
    onPurposeCheckChange();onFieldCheckChange();applyFields(s.fields);recalcTriggers();
    requireThat(canonical(Array.from(triggeredModules).sort((a,b)=>a-b))===canonical(s.modules),'Trigger logic differs. Preserve the original package and reassess in a new version.');
    previousModuleKey='';buildFresh(false);applyControls(s.module,'module');applyPills(s.pills,false);restoreTasks(s.tasks);updateCompletenessUI();applyLocks();
  }
  function clearReview(){
    window._dpoPreModuleVal='';window.moduleRisks={};
    for(const el of controlList('review')){if(el.type==='checkbox'||el.type==='radio'){el.checked=false;el.closest('.check-item')?.classList.remove('selected');}else if(el.tagName==='SELECT')el.selectedIndex=0;else el.value='';}
    readPills(true).forEach(p=>{$(p.id)?.querySelectorAll('span.radio-pill').forEach(x=>x.classList.remove('selected'));});
    $('localReviewerName').value='';$('localOpinion').value='';$('localActions').value='';
  }
  function reviewDetails(){
    return {controls:readControls('review'),pills:readPills(true),tasks:tasksSnapshot(),preComment:String(window._dpoPreModuleVal||'')};
  }
  function restoreReview(q){
    assertReviewDetails(q.details);window._dpoPreModuleVal=q.details.preComment;renderDpoPreModuleRec();applyControls(q.details.controls,'review');applyPills(q.details.pills,true);restoreTasks(q.details.tasks);
    $('localReviewerName').value=q.reviewer;$('localOpinion').value=q.opinion;$('localActions').value=q.actions;
  }
  function lockElement(el,on){
    if(on){if(!disabledBefore.has(el))disabledBefore.set(el,!!el.disabled);if('disabled'in el&&!el.disabled)el.disabled=true;el.dataset.handoffLocked='1';el.setAttribute('aria-disabled','true');}
    else if(el.dataset.handoffLocked){if('disabled'in el)el.disabled=disabledBefore.get(el)||false;delete el.dataset.handoffLocked;el.removeAttribute('aria-disabled');disabledBefore.delete(el);}
  }
  function applyLocks(){
    for(const part of ['static','module','review'])for(const el of controlList(part))lockElement(el,locked(part==='review'));
    for(const g of document.querySelector('div.container').querySelectorAll('.radio-pills[id]'))for(const p of g.querySelectorAll('span.radio-pill'))lockElement(p,locked(reviewerControl(g)));
    for(const el of document.querySelectorAll('.header-actions button[onclick*="importRelationshipMap"],#taskTrackerBody button.remove-btn'))lockElement(el,mode!=='author');
    for(const id of ['localReviewerName','localOpinion','localActions','localReturn','localApprove','localApproveConditions'])lockElement($(id),mode!=='reviewer'||busy);
    $('localSubmit').disabled=mode!=='author'||busy;
    $('localDraftSave').disabled=mode!=='author'||busy;
    $('localDownload').disabled=!envelope||mode==='author'||busy;
    $('localImport').disabled=busy;
    $('localReviewControls').hidden=!(mode==='reviewer'||mode==='closed');
  }
  function statusText(msg){$('localReviewMessage').textContent=msg||'';}
  function refresh(){
    const last=envelope?.revisions.at(-1);let label=mode==='author'?'Business draft / 业务填写（草稿）':mode==='reviewer'?'DPO / Legal review / 审阅中':mode==='submitted'?'Submitted snapshot locked / 已提交（原记录锁定）':'Closed review record / 已完成（只读）';
    if(last)label+=' · '+(mode==='author'?'Next revision '+(last.revision+1):'Revision '+last.revision)+' / '+envelope.status;
    $('localReviewStatus').textContent=label;
    const host=$('localReviewHistory');host.textContent='';
    if(envelope){for(const r of envelope.revisions){const li=document.createElement('li');li.textContent='v'+r.revision+' · '+r.author+' · '+r.submittedAt+(r.review?' → '+r.review.decision+' by '+r.review.reviewer+' at '+r.review.reviewedAt+' · '+r.review.opinion+(r.review.actions?' · '+r.review.actions:''):' · awaiting review 待审');host.append(li);}}
    applyLocks();
  }
  function download(o,suffix){
    const json=JSON.stringify(o,null,2);requireThat(new Blob([json]).size<=MAX_BYTES,'Package exceeds 2 MB. Reduce large text values or start a separate record.');
    const blob=new Blob([json],{type:'application/json'}),a=document.createElement('a'),url=URL.createObjectURL(blob);
    a.href=url;a.download='LegalAIPay_PIPIA_'+suffix+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  }
  async function run(fn){if(busy)return;busy=true;applyLocks();try{await fn();}catch(err){statusText('Error / 错误: '+err.message);}finally{busy=false;refresh();}}
  async function submit(){
    requireThat(mode==='author','Only the business author can submit.');
    window.enterExpertMode();
    const author=normalize($('authorName').value);requireThat(author&&normalize($('refNo').value)&&normalize($('projectName').value),'Enter business author, reference and project name first / 请先填写业务填写人、编号和项目名称。');
    const s=snapshot();const e=envelope?dup(envelope):{schema:SCHEMA,tool:'pipia',id:crypto.randomUUID(),status:'submitted',revisions:[]};
    if(e.revisions.length)requireThat(e.status==='returned','A reviewed record must be returned before revision.');
    const prior=e.revisions.at(-1),r={revision:e.revisions.length+1,author,submittedAt:now(),snapshot:s,review:null};
    r.digest=await hash(authorBody(e,r,prior));e.revisions.push(r);e.status='submitted';await validateReview(e);
    download(e,'submitted_v'+r.revision);envelope=e;mode='submitted';clearReview();statusText('Submitted and locked. Share the downloaded JSON only with your authorized reviewer. / 提交已锁定，请仅向授权审阅人安全交接文件。');
  }
  async function finish(decision){
    requireThat(mode==='reviewer'&&envelope?.status==='submitted','Import a submitted package first.');
    const e=dup(envelope),r=e.revisions.at(-1);
    const reviewer=normalize($('localReviewerName').value)||normalize($('dpoName').value);
    const opinion=normalize($('localOpinion').value)||normalize($('dpoComments').value);
    const actions=normalize($('localActions').value)||normalize($('dpoChanges').value);
    requireThat(reviewer&&!namesEqual(r.author,reviewer)&&opinion,'Enter a reviewer name distinct from the author and a review opinion / 请填写不同于填写人的审阅人姓名及审阅意见。');
    if(decision!=='approved')requireThat(actions,'Record required changes or conditions / 请记录整改要求或批准条件。');
    $('dpoName').value=reviewer;$('dpoComments').value=opinion;$('dpoChanges').value=actions;
    const q={reviewer,decision,opinion,actions,reviewedAt:now(),details:reviewDetails()};
    q.digest=await hash(reviewBody(e,r,q));r.review=q;e.status=decision;await validateReview(e);
    download(e,decision+'_v'+r.revision);envelope=e;mode='closed';statusText('Review saved as a separate, integrity-checked file. Original submission unchanged. / 审阅已另存并核验；原始提交记录不变。');
  }
  async function saveDraft(){
    requireThat(mode==='author','Only the author can save a draft.');
    const data={schema:DRAFT,tool:'pipia',previous:envelope,snapshot:snapshot()};download(data,'draft');
    statusText('Draft saved locally, not submitted. / 草稿已保存，尚未提交。');
  }
  async function importPackage(file){
    requireThat(file&&file.size<=MAX_BYTES,'Select a JSON file under 2 MB.');
    let obj;try{obj=JSON.parse(await file.text());}catch{throw Error('Invalid JSON file.');}
    canonical(obj);
    if(obj.schema===DRAFT){requireThat(obj.tool==='pipia','Wrong tool package.');assertSnapshot(obj.snapshot);if(obj.previous){await validateReview(obj.previous);requireThat(obj.previous.status==='returned','Draft history is not returned.');}}
    else await validateReview(obj);
    if(normalize($('projectName').value)&&!confirm('Replace the current on-screen assessment with the selected file? 未保存的屏幕内容将替换，是否继续？'))return;
    const prior={envelope,mode,snapshot:snapshot(),review:reviewDetails(),panel:[$('localReviewerName').value,$('localOpinion').value,$('localActions').value]};
    try{
      mode='author';window.enterExpertMode();clearReview();
      if(obj.schema===DRAFT){restoreBusiness(obj.snapshot);envelope=obj.previous||null;mode='author';statusText('Draft restored locally / 草稿已恢复。');}
      else{
        const last=obj.revisions.at(-1);
        restoreBusiness(last.snapshot);envelope=obj;
        if(obj.status==='submitted'){mode='reviewer';statusText('Submitted fields are read-only. Fill the DPO review and choose a decision. / 原表锁定，请审阅并作出决定。');}
        else if(obj.status==='returned'){mode='author';statusText('Returned for changes. Edit the next revision; prior submission and review remain in the history. / 已退回；可修改下一版本，旧提交和审阅保留。');}
        else{restoreReview(last.review);mode='closed';statusText('Approved file opened read-only / 已批准文件以只读方式打开。');}
      }
      nativeGo(0);
    }catch(err){try{restoreBusiness(prior.snapshot);clearReview();if(prior.review){assertReviewDetails(prior.review);applyControls(prior.review.controls,'review',false);restoreTasks(prior.review.tasks);}envelope=prior.envelope;mode=prior.mode;[$('localReviewerName').value,$('localOpinion').value,$('localActions').value]=prior.panel;}catch{}throw err;}
  }
  function attachPanel(){
    if($('localReviewPanel'))return;
    const panel=document.createElement('section');panel.id='localReviewPanel';panel.className='no-print';
    panel.style.cssText='max-width:1100px;margin:16px auto;padding:16px;border:1px solid #b3d4fc;border-radius:12px;background:#f6faff;color:#17365f;';
    panel.innerHTML=`<h2 style="font-size:1.08rem;margin:0 0 6px;">Local author &amp; reviewer handoff / 本地填写人与审阅人交接</h2>
<p id="localReviewStatus" style="font-weight:700;"></p><p style="font-size:13px;">Only this browser and downloaded files are used. SHA-256 checks file integrity but does not authenticate identity, enforce server permissions or constitute an electronic signature. Share files only with authorized recipients. / 全程浏览器本地处理；摘要仅核对完整性，不验证真实身份、不提供服务器权限或电子签名。仅向授权人安全交接文件。</p>
<div style="display:flex;flex-wrap:wrap;gap:7px;margin:10px 0;"><button class="btn btn-secondary" type="button" id="localDraftSave">Save full draft / 保存完整草稿</button><button class="btn btn-primary" type="button" id="localSubmit">Submit to reviewer / 提交审阅</button><button class="btn btn-secondary" type="button" id="localImport">Import handoff or draft / 导入交接或草稿</button><input type="file" id="localFile" accept=".json,application/json" hidden><button class="btn btn-secondary" type="button" id="localDownload">Download current record / 下载当前记录</button></div>
<div id="localReviewControls" hidden><div class="form-group"><label class="form-label" for="localReviewerName">DPO / Legal reviewer 审阅人</label><input class="form-input" id="localReviewerName"></div><div class="form-group"><label class="form-label" for="localOpinion">Review opinion 审阅意见</label><textarea class="form-textarea" id="localOpinion"></textarea></div><div class="form-group"><label class="form-label" for="localActions">Required changes or conditions 整改要求或批准条件</label><textarea class="form-textarea" id="localActions"></textarea></div><p style="font-size:13px;">Review module ratings and DPO evaluation as needed. The reviewer decision records advice, not a verified legal sign-off. / 可在各模块及DPO页面填写意见。</p><div style="display:flex;gap:7px;flex-wrap:wrap;"><button class="btn btn-secondary" id="localReturn">Return for changes / 退回修改</button><button class="btn btn-secondary" id="localApproveConditions">Approve with conditions / 有条件批准</button><button class="btn btn-primary" id="localApprove">Approve / 批准</button></div></div>
<p role="status" aria-live="polite" id="localReviewMessage" style="font-size:13px;margin-top:10px;"></p><details><summary>Revision history / 版本与审阅记录</summary><ol id="localReviewHistory" style="font-size:13px;margin:8px 0 0 20px;overflow-wrap:anywhere;"></ol></details>`;
    document.querySelector('.header').after(panel);
    $('localSubmit').onclick=()=>run(submit);$('localDraftSave').onclick=()=>run(saveDraft);
    $('localImport').onclick=()=>$('localFile').click();$('localFile').onchange=e=>{const file=e.target.files[0];e.target.value='';if(file)run(()=>importPackage(file));};
    $('localDownload').onclick=()=>run(()=>download(envelope,envelope.status+'_v'+envelope.revisions.at(-1).revision));
    $('localReturn').onclick=()=>run(()=>finish('returned'));$('localApprove').onclick=()=>run(()=>finish('approved'));$('localApproveConditions').onclick=()=>run(()=>finish('approved_with_conditions'));
    for(const [a,b] of [['localReviewerName','dpoName'],['localOpinion','dpoComments'],['localActions','dpoChanges']]){for(const [x,y] of [[a,b],[b,a]])$(x).addEventListener('input',()=>{if(mode==='reviewer')$(y).value=$(x).value;});}
    window.exportJSON=()=>{if(mode==='author')run(saveDraft);else if(envelope)run(()=>download(envelope,envelope.status+'_v'+envelope.revisions.at(-1).revision));};
    window.loadJSON=()=>$('localFile').click();
    window.buildModuleForms=()=>buildFresh(true);
    window.goToStep=n=>{const r=nativeGo(n);if(n===4)prepare();applyLocks();return r;};
    window.generateSummary=()=>{const r=nativeRenderSummary();appendReviewSummary($('summaryGrid'));return r;};
    document.addEventListener('click',e=>{
      const t=e.target.closest('[data-handoff-locked],.check-item,.radio-pill,.yn-question,#taskTrackerBody button,.mode-card');
      if(!t)return;
      const c=t.matches('[data-handoff-locked]')?t:t.querySelector('[data-handoff-locked]');
      if(c||(mode!=='author'&&t.matches('.mode-card,#taskTrackerBody button'))){e.preventDefault();e.stopImmediatePropagation();}
    },true);
    let pending=false;
    new MutationObserver(()=>{if(!pending){pending=true;queueMicrotask(()=>{pending=false;applyLocks();});}}).observe(document.querySelector('.container'),{childList:true,subtree:true});
    refresh();
  }
  function appendReviewSummary(host){
    if(!host||!envelope)return;const old=host.querySelector('.local-review-summary');old?.remove();
    const r=envelope.revisions.at(-1),box=document.createElement('div');box.className='summary-item local-review-summary';
    box.textContent='Local handoff / 本地交接: v'+r.revision+' · '+envelope.status+' · '+r.author+(r.review?' · '+r.review.reviewer+' · '+r.review.opinion+' · '+r.review.actions:'')+' · declared local record, not verified signature / 非经身份验证签名';
    host.append(box);
  }
  window.pipiaLocalReviewSummary=()=>{if(!envelope)return '';const e=envelope,r=e.revisions.at(-1);return 'Local handoff v'+r.revision+' · '+e.status+' · Author: '+r.author+(r.review?' · Reviewer: '+r.review.reviewer+' · '+r.review.opinion+' · '+r.review.actions:'')+' (local declared record; no verified signature)';};
  document.addEventListener('DOMContentLoaded',attachPanel);
})();
