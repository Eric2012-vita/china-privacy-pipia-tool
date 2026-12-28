const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../us-compliance/index.html'),'utf8');
const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(x=>x[1]).filter(Boolean);
function fixture(input,year=2027){
 const defaults={company:'Synthetic example',preparedBy:'',revenue:'unknown',volume:'lt25k',sells:'no',smb:'unsure',caCoverage:'unknown',caDecision:'unknown',caHuman:'unknown'};
 const nodes={};
 for (const [id,value] of Object.entries({...defaults,...input})) {
   nodes[id]={value:typeof value==='string'?value:'',checked:value===true,style:{},classList:{add(){},remove(){}}}
 }
 const node=id=>nodes[id]||=( {style:{},classList:{add(){},remove(){}}});
 const btn={classList:{add(){},remove(){}}};
 const sandbox={document:{readyState:'loading',addEventListener(){},getElementById:node,querySelectorAll(q){return q==='.stateBox:checked'?(input.states||[]).map(value=>({value})):[]},querySelector(){return btn}},Date:class extends Date{getFullYear(){return year}},console};
 sandbox.window=sandbox;
 vm.createContext(sandbox);
 scripts.forEach(s=>vm.runInContext(s,sandbox));
 sandbox.generate();
 return {ctx:sandbox, text:[sandbox.outputs.summary,sandbox.outputs.todo,sandbox.outputs.export,sandbox.__pkBuildMd(),sandbox.__pkMemoMd(),sandbox.__kitAll()]};
}
const covered={states:['CA'],admt:true,caCoverage:'yes',caDecision:'yes',caHuman:'replace',revenue:'high'};
const verify=(input,status,pattern)=>{
 const {ctx,text}=fixture(input);
 assert.equal(ctx.caAdmt()?.status??null,status);
 for(const t of text){if(pattern)assert.match(t,pattern);else assert.doesNotMatch(t,/California ADMT:|January 1, 2027; new in-scope uses/);}
 return {ctx,text};
};
let yes=verify(covered,'covered',/January 1, 2027/);
for(const t of yes.text.slice(1))assert.match(t,/pre-use notice/i);
assert.match(yes.text[3],/§ 7221\(b\)/);
assert.match(yes.text[3],/verified access requests/i);
assert.match(yes.text[3],/Article 10 risk assessment separately/i);
assert.match(yes.text[3],/15 business days/);
assert.match(yes.text[3],/## Risk register/);
assert.match(yes.text[3],/Appendix: starter templates/);
assert.equal(yes.ctx.__pkRiskRows().find(x=>x[0]==='California ADMT')[2],'High');
verify({...covered,admt:false,ai:true,caDecision:'no',sells:'some'},'outside',/advertising alone is excluded/);
verify({...covered,caCoverage:'unknown'},'review',/not a confirmed obligation/);
verify({...covered,states:['VA']},null,null);
verify({...covered,admt:false,ai:false},null,null);
verify({...covered,caHuman:'review'},'outside',/qualifying substantive human involvement/);
verify({...covered,caHuman:'unknown'},'review',/not a confirmed obligation/);
verify({...covered,caCoverage:'no'},'outside',/confirmed CCPA non-coverage/);
verify({...covered,states:[],nationwide:true,caCoverage:'unknown'},'review',/not a confirmed obligation/);
verify({...covered,states:['CA'],admt:false,ai:true,caDecision:'unknown',caHuman:'unknown'},'review',/not a confirmed obligation/);
console.log('PASS 10 ADMT scope cases; summary, checklist, export packet, risk memo, and appendix consistent');
assert.equal(yes.ctx.caRevenueCriterion(2026,'middle'),'yes');
assert.equal(yes.ctx.caRevenueCriterion(2027,'middle'),'no');
assert.equal(yes.ctx.caRevenueCriterion(2027,'high'),'yes');
assert.equal(yes.ctx.caRevenueCriterion(2026,'low'),'no');
assert.equal(yes.ctx.caRevenueCriterion(2029,'high'),'unknown');
for(const year of [2026,2027]){
 const x=fixture({states:['CA'],revenue:'middle'},year);
 assert.equal(x.ctx.assess('CA').status,year===2026?'likely':'unlikely');
 assert.match(x.ctx.assess('CA').why,year===2026?/over \$26,625,000/:/over \$28,488,750/);
}
assert.equal(fixture({states:['CA'],revenue:'low',volume:'gte100k'}).ctx.assess('CA').status,'review');
assert.equal(fixture({states:['CA'],revenue:'unknown'}).ctx.assess('CA').status,'review');
console.log('PASS 9 revenue threshold and CA PI-volume boundary checks');
