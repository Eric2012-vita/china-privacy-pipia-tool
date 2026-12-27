// LegalAIPay isolated PayPal sandbox test. Intentionally refuses live mode.
export const PLANS = Object.freeze({
  single: Object.freeze({ cents:499, price:'4.99', credits:1 }),
  bundle: Object.freeze({ cents:2000, price:'20.00', credits:5 })
});
const API_ORIGIN='https://api-m.sandbox.paypal.com';
const DAY=86400000;
class ApiError extends Error { constructor(status,message){super(message);this.status=status;} }
function requireValue(ok,status,message){if(!ok)throw new ApiError(status,message);}
function cents(amount){
  if(!amount||amount.currency_code!=='USD'||typeof amount.value!=='string'||!/^\d{1,7}(?:\.\d{1,2})?$/.test(amount.value))return null;
  const [d,f='']=amount.value.split('.');
  return Number(d)*100+Number(f.padEnd(2,'0'));
}
export function verifyOrder(order,row,merchantId,{capture=false}={}){
  const unit=order?.purchase_units?.[0];
  requireValue(order?.id===row.id && order.intent==='CAPTURE' &&
    order.purchase_units?.length===1 && unit.reference_id===row.reference &&
    unit.payee?.merchant_id===merchantId && cents(unit.amount)===row.expected_cents,
    409,'Payment details do not match the original order.');
  if(!capture)return unit;
  const captures=unit.payments?.captures||[];
  requireValue(order.status==='COMPLETED' && captures.length===1 &&
    captures[0].status==='COMPLETED' && captures[0].final_capture===true &&
    !!captures[0].id && cents(captures[0].amount)===row.expected_cents,
    409,'Payment has not been verified as completed.');
  return captures[0].id;
}
async function hash(secret){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret)))].map(n=>n.toString(16).padStart(2,'0')).join('');}
function secret(){return [...crypto.getRandomValues(new Uint8Array(32))].map(n=>n.toString(16).padStart(2,'0')).join('');}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
async function body(req){const value=await req.text();requireValue(value.length<=4096,413,'Request too large.');try{return JSON.parse(value);}catch{throw new ApiError(400,'Invalid JSON.');}}
function publicOrder(row){
  const valid=!!(row.capture_id&&row.paid_at&&row.expires_at>Date.now());
  return {orderId:row.id,plan:row.plan,status:row.capture_id?'PAID':'PENDING',valid,remaining:valid?row.remaining:0,expiresAt:row.expires_at||null};
}
function credentials(b){
  requireValue(typeof b?.orderId==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(b.orderId)&&typeof b.secret==='string'&&/^[a-f0-9]{64}$/.test(b.secret),400,'Invalid order credentials.');
}
export function d1Repo(db){
  const bind=(q,...args)=>db.prepare(q).bind(...args);
  return {
    async find(id,h){return bind('SELECT * FROM payment_orders WHERE id=? AND secret_hash=?',id,h).first();},
    async insert(row){await bind('INSERT INTO payment_orders(id,reference,secret_hash,plan,expected_cents,created_at) VALUES(?,?,?,?,?,?)',row.id,row.reference,row.secret_hash,row.plan,row.expected_cents,row.created_at).run();},
    async paid(row,captureId,now){await bind('UPDATE payment_orders SET capture_id=?,paid_at=?,expires_at=?,remaining=? WHERE id=? AND capture_id IS NULL',captureId,now,now+90*DAY,PLANS[row.plan].credits,row.id).run();return this.find(row.id,row.secret_hash);},
    async redeem(row,requestId,now){
      // Insert and the debit trigger run atomically; a repeated request ID never debits twice.
      await bind('INSERT OR IGNORE INTO payment_redemptions(order_id,request_id,redeemed_at) SELECT id,?,? FROM payment_orders WHERE id=? AND capture_id IS NOT NULL AND expires_at>? AND remaining>0',requestId,now,row.id,now).run();
      const seen=await bind('SELECT request_id FROM payment_redemptions WHERE order_id=? AND request_id=?',row.id,requestId).first();
      return {redeemed:!!seen,row:await this.find(row.id,row.secret_hash)};
    }
  };
}
export function sandboxProvider(env,fetcher=fetch){
  requireValue(env.PAYPAL_MODE==='sandbox',503,'Sandbox mode must be explicitly selected.');
  requireValue(!!(env.PAYPAL_CLIENT_ID&&env.PAYPAL_CLIENT_SECRET&&env.PAYPAL_MERCHANT_ID),503,'Sandbox merchant credentials not configured.');
  let token=null;
  async function access(){
    if(token)return token;
    const r=await fetcher(API_ORIGIN+'/v1/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+btoa(env.PAYPAL_CLIENT_ID+':'+env.PAYPAL_CLIENT_SECRET),'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'});
    requireValue(r.ok,502,'Could not authenticate to PayPal sandbox.');
    const b=await r.json();requireValue(!!b.access_token,502,'PayPal sandbox did not issue a token.');return token=b.access_token;
  }
  async function call(path,method='GET',payload,requestId){
    const headers={Authorization:'Bearer '+await access(),'Content-Type':'application/json','Prefer':'return=representation'};
    if(requestId)headers['PayPal-Request-Id']=requestId;
    const r=await fetcher(API_ORIGIN+path,{method,headers,...(payload?{body:JSON.stringify(payload)}:{})});
    if(!r.ok)throw new ApiError(502,'PayPal sandbox request could not be completed; check the order status and retry safely.');
    return r.json();
  }
  return {
    create: (plan,reference,origin)=>call('/v2/checkout/orders','POST',{intent:'CAPTURE',purchase_units:[{reference_id:reference,amount:{currency_code:'USD',value:plan.price}}],payment_source:{paypal:{experience_context:{shipping_preference:'NO_SHIPPING',user_action:'PAY_NOW',return_url:origin+'/return',cancel_url:origin+'/cancel'}}}},reference),
    get:id=>call('/v2/checkout/orders/'+encodeURIComponent(id)),
    capture:(id,reference)=>call('/v2/checkout/orders/'+encodeURIComponent(id)+'/capture','POST',{},'capture-'+reference)
  };
}
export function makeHandler({repo,provider,origin,merchantId}){
  async function authenticated(b){
    credentials(b);const row=await repo.find(b.orderId,await hash(b.secret));
    requireValue(!!row,404,'Order not found.');return row;
  }
  return async function(request){
    try{
      const u=new URL(request.url);
      requireValue(u.origin===origin,400,'Wrong site origin.');
      if(request.method==='GET'&&['/','/return','/cancel'].includes(u.pathname))return pageResponse();
      requireValue(request.method==='POST'&&request.headers.get('Origin')===origin,403,'Request must originate from the sandbox page.');
      requireValue((request.headers.get('Content-Type')||'').startsWith('application/json'),415,'JSON required.');
      const b=await body(request);
      if(u.pathname==='/api/create'){
        requireValue(typeof b?.plan==='string'&&Object.hasOwn(PLANS,b.plan),400,'Unknown plan.');
        const plan=PLANS[b.plan],reference=crypto.randomUUID(),s=secret();
        const order=await provider.create(plan,reference,origin);
        const approval=order?.links?.find(x=>x.rel==='payer-action'||x.rel==='approve')?.href;
        let approvalURL;try{approvalURL=new URL(approval);}catch{}
        requireValue(typeof order?.id==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(order.id)&&approvalURL?.protocol==='https:'&&approvalURL.hostname==='www.sandbox.paypal.com',502,'Invalid PayPal sandbox approval response.');
        await repo.insert({id:order.id,reference,secret_hash:await hash(s),plan:b.plan,expected_cents:plan.cents,created_at:Date.now()});
        return json({orderId:order.id,secret:s,approvalUrl:approvalURL.href});
      }
      const row=await authenticated(b);
      if(u.pathname==='/api/status')return json(publicOrder(row));
      if(u.pathname==='/api/capture'){
        if(row.capture_id)return json(publicOrder(row));
        let order=await provider.get(row.id);
        verifyOrder(order,row,merchantId);
        if(order.status==='APPROVED'){
          try{await provider.capture(row.id,row.reference);}catch{/* A lost response must not double-charge; fetch authoritative order below. */}
          order=await provider.get(row.id);
        }
        const captureId=verifyOrder(order,row,merchantId,{capture:true});
        return json(publicOrder(await repo.paid(row,captureId,Date.now())));
      }
      if(u.pathname==='/api/redeem'){
        requireValue(typeof b.requestId==='string'&&/^[A-Za-z0-9_-]{16,80}$/.test(b.requestId),400,'Invalid request ID.');
        requireValue(publicOrder(row).valid,402,'No verified, unexpired payment.');
        const r=await repo.redeem(row,b.requestId,Date.now());
        requireValue(r.redeemed,402,'No export credits remain.');
        return json({...publicOrder(r.row),testExport:'SANDBOX TEST ONLY — dummy export permitted by verified payment and redeemed credit.'});
      }
      return json({error:'Not found.'},404);
    }catch(e){return json({error:e instanceof ApiError?e.message:'Sandbox payment processing failed.'},e instanceof ApiError?e.status:500);}
  };
}
function pageResponse(){
 const nonce=secret();
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LegalAIPay PayPal sandbox</title><style>body{font:16px system-ui;max-width:640px;margin:30px auto;padding:16px;color:#17243b}button,select{font:inherit;padding:10px;margin:6px;border:1px solid #bcc7d7;border-radius:8px}pre{white-space:pre-wrap;background:#eff5fa;padding:15px}#sample{background:#eef8f0;padding:20px}@media print{body>*{display:none!important}#sample:not([hidden]){display:block!important}}</style><h1>PayPal sandbox test</h1><p>TEST ONLY: no real money, no confidential data. The provider must confirm the order and capture; until then the server refuses export.</p><select id="plan"><option value="single">Single — $4.99 (1 credit)</option><option value="bundle">Bundle — $20 (5 credits)</option></select><button id="start">Start sandbox checkout</button><button id="status">Check status</button><button id="export" disabled>Redeem test export</button><button id="print" disabled>Print redeemed sample</button><pre id="info">No verified payment.</pre><p id="sample" hidden></p><script nonce="${nonce}">
const info=document.getElementById('info'),sample=document.getElementById('sample'),exp=document.getElementById('export'),print=document.getElementById('print');
let session;try{session=JSON.parse(sessionStorage.getItem('lap-sandbox-order')||'null');}catch{}
async function api(action,b){const r=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(!r.ok)throw Error(j.error);return j;}
function render(j){info.textContent=j.status+' | '+j.remaining+' remaining credit(s)';exp.disabled=!j.valid||j.remaining<1;}
function error(e){info.textContent=e.message;}
document.getElementById('start').onclick=async()=>{try{const j=await api('create',{plan:document.getElementById('plan').value});session={orderId:j.orderId,secret:j.secret};sessionStorage.setItem('lap-sandbox-order',JSON.stringify(session));location.assign(j.approvalUrl)}catch(e){error(e)}};
document.getElementById('status').onclick=async()=>{try{if(!session)throw Error('No sandbox order in this tab.');render(await api('status',session));}catch(e){error(e)}};
exp.onclick=async()=>{exp.disabled=true;try{const requestId=crypto.randomUUID();const j=await api('redeem',{...session,requestId});sample.textContent=j.testExport;sample.hidden=false;print.disabled=false;render(j)}catch(e){error(e);document.getElementById('status').click()}};
print.onclick=()=>{if(!sample.hidden)window.print()};
if(location.pathname==='/return'&&session){const token=new URL(location.href).searchParams.get('token');if(token===session.orderId)api('capture',session).then(render).catch(error);else info.textContent='Unknown payment return; no credit granted.';}
else if(location.pathname==='/cancel')info.textContent='Cancelled. No credit granted.';
</script></html>`;
 return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
}
export default {async fetch(req,env){
 try{
  requireValue(env.PAYPAL_MODE==='sandbox'&&typeof env.SANDBOX_ORIGIN==='string'&&env.SANDBOX_ORIGIN.startsWith('https://')&&env.PAYMENTS,503,'Sandbox is not configured.');
  return makeHandler({repo:d1Repo(env.PAYMENTS),provider:sandboxProvider(env),origin:env.SANDBOX_ORIGIN,merchantId:env.PAYPAL_MERCHANT_ID})(req);
 }catch(e){return json({error:e instanceof ApiError?e.message:'Sandbox not configured.'},503);}
}};
