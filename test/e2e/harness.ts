import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// A stand-in Camoucat browser: pages emit canned responses (from
// FAKE_ROUTES_JSON) on goto/type/click, cookies come from FAKE_COOKIES_JSON,
// the embedded Apollo cache from FAKE_CACHE_JSON, meta tags from
// FAKE_META_JSON, cart lines from FAKE_CART_JSON, and listInstalled reads
// FAKE_INSTALLED_JSON. Kept free of backticks and template placeholders so
// it can live inside this template literal.
const FAKE_BROWSER = `
const routes=()=>{try{return JSON.parse(process.env.FAKE_ROUTES_JSON||'[]')}catch{return[]}};
const buttonSpecs=()=>{try{return JSON.parse(process.env.FAKE_BUTTONS_JSON||'[]')}catch{return[]}};
const cookieList=()=>{try{return JSON.parse(process.env.FAKE_COOKIES_JSON||'[]')}catch{return[]}};
const metaMap=()=>{try{return JSON.parse(process.env.FAKE_META_JSON||'{}')}catch{return{}}};
const cacheRaw=()=>{try{return JSON.parse(process.env.FAKE_CACHE_JSON||'{}')}catch{return{}}};
const cartInit=()=>{try{return JSON.parse(process.env.FAKE_CART_JSON||'[]')}catch{return[]}};
const clone=(v)=>JSON.parse(JSON.stringify(v));
class FakeResponse{
  constructor(url,json,postData){this._url=url;this._json=json;this._post=postData||'';}
  url(){return this._url;}
  status(){return 200;}
  async json(){ if(this._json&&this._json.__throw) throw new Error('unreadable body'); return clone(this._json); }
  request(){ const self=this; return {postData:()=>self._post, headers:()=>({})}; }
  headers(){return {};}
}
function matchSimple(el,part){
  const m=/^([a-z]*)(?:\\[([a-z-]+)(\\^=|\\*=|=)"([^"]*)"( i)?\\])?$/.exec(part.trim());
  if(!m) return el.tag===part.trim();
  const tag=m[1],attr=m[2],op=m[3],val=m[4];
  if(tag&&el.tag!==tag) return false;
  if(!attr) return true;
  const actual=el.getAttribute(attr);
  if(actual===null) return false;
  if(op==='^=') return actual.toLowerCase().startsWith((val||'').toLowerCase());
  if(op==='*=') return actual.toLowerCase().includes((val||'').toLowerCase());
  if(op==='=') return actual===(val||'');
  return true;
}
class El{
  constructor(tag,attrs,kids,onclick){
    this.tag=tag; this.attrs=attrs||{}; this.kids=kids||[]; this._onclick=onclick;
    this.parentElement=null; this.clicks=0;
    this.checked=this.attrs.checked==='true';
    for(const k of this.kids) if(k instanceof El) k.parentElement=this;
  }
  get textContent(){ return this.kids.map((k)=>typeof k==='string'?k:k.textContent).join(''); }
  get innerText(){ return this.textContent+(this._extraText?this._extraText():''); }
  get value(){ return this.attrs.value??''; }
  set value(v){ this.attrs.value=String(v); }
  get disabled(){ return this.attrs.disabled==='true'; }
  getAttribute(n){ return n in this.attrs?this.attrs[n]:null; }
  click(){ this.clicks++; if(this.tag==='input'&&this.attrs.type==='checkbox') this.checked=!this.checked; if(this._onclick) this._onclick(this); }
  getBoundingClientRect(){ return {x:0,y:0,width:0,height:0}; }
  focus(){} select(){}
  descendants(){ const els=this.kids.filter((k)=>k instanceof El); return els.flatMap((k)=>[k,...k.descendants()]); }
  ancestors(){ const out=[]; let n=this.parentElement; while(n){out.push(n); n=n.parentElement;} return out; }
  querySelectorAll(sel){
    const parts=sel.split(',').map((s)=>s.trim()).filter(Boolean);
    const out=[];
    for(const part of parts){
      const segs=part.split(/\\s+/);
      const wanted=segs[segs.length-1];
      for(const el of this.descendants()){
        if(!matchSimple(el,wanted)) continue;
        if(segs.length>1&&!el.ancestors().some((a)=>a.tag===segs[0])) continue;
        if(!out.includes(el)) out.push(el);
      }
    }
    return out;
  }
  querySelector(sel){ return this.querySelectorAll(sel)[0]||null; }
}
function svgEl(d){ return new El('svg',{},[new El('path',{d:d})]); }
function cartPayload(ctx){
  const byShop=new Map();
  for(const l of ctx.cart){
    if(l.removed) continue;
    if(!byShop.has(l.shopid)) byShop.set(l.shopid,{shopid:l.shopid,shopName:l.shopName,products:[]});
    byShop.get(l.shopid).products.push({
      parent_id:String(l.itemid), product_id:String(l.modelid??l.itemid), cart_id:l.cartId,
      product_name:l.name, product_price:l.price,
      product_price_data:{final_price:l.price, base_price:l.before||l.price},
      product_quantity:l.qty, checkbox_state:!!l.ticked,
      product_url:'https://www.tokopedia.com/'+l.shopDomain+'/x-'+l.itemid,
    });
  }
  const groups=[...byShop.values()].map((g)=>({group_shop_v2_cart:[{shop:{shop_id:String(g.shopid),shop_name:g.shopName},cart_details:[{products:g.products}]}]}));
  return [{data:{cart_revamp_v4:{data:{available_section:{available_group:groups},unavailable_section:[],promotion_data:{promotion_info:{voucher_infos:[{voucher_id:'771',voucher_code:'',calculated_benefit_value:10000,benefit_type:'discount'}]}}}}}}];
}
function buttonText(ctx,spec){
  if(spec.textDynamic==='follow') return ctx.following?'Mengikuti':'Follow';
  return spec.text??'';
}
function makeButton(ctx,page,spec){
  const attrs={};
  if(spec.ariaLabel) attrs['aria-label']=spec.ariaLabel;
  if(spec.disabled) attrs.disabled='true';
  const kids=[];
  if(spec.svgPath) kids.push(svgEl(spec.svgPath));
  kids.push(buttonText(ctx,spec));
  const el=new El('button',attrs,kids,()=>page._buttonClick(spec));
  el._spec=spec;
  return el;
}
class FakeLocator{
  constructor(page,sel,idx){this.page=page;this.sel=sel;this._idx=idx||0;}
  _resolve(){
    const page=this.page, sel=this.sel, ctx=page.ctx;
    const doc=page._doc();
    if(sel==='input[type="number"]') return doc.qtyInputs;
    if(sel.startsWith('input[placeholder')) return [new El('input',{placeholder:'Cari di Tokopedia'})];
    if(sel.startsWith('button:text-is(')){ const t=sel.slice(sel.indexOf('"')+1,sel.lastIndexOf('"')); return doc.buttons.filter((b)=>(b.textContent||'').trim()===t); }
    if(sel.startsWith('button[aria-label^=')){ const pre=(sel.match(/"([^"]*)"/)||[])[1].toLowerCase(); return doc.buttons.filter((b)=>(b.getAttribute('aria-label')||'').toLowerCase().startsWith(pre)); }
    if(sel.includes('svg path')){ const m=sel.match(/\\[d\\^="([^"]*)"\\]/); const pre=m?m[1]:''; return doc.buttons.filter((b)=>{const p=b.querySelector('svg path'); return p&&p.getAttribute('d').startsWith(pre);}); }
    if(sel.startsWith('button:has-text(')){ const t=sel.slice(sel.indexOf('"')+1,sel.lastIndexOf('"')); return doc.buttons.filter((b)=>(b.textContent||'').includes(t)); }
    if(sel.startsWith('text=')){ const t=sel.slice(5); return doc.all.filter((e)=>(e.textContent||'').includes(t)); }
    if(sel.includes('otifikasi')){ return doc.buttons.filter((b)=>/notifikasi/i.test(b.getAttribute('aria-label')||'')); }
    return doc.root.querySelectorAll(sel);
  }
  first(){ return this; }
  nth(i){ const l=new FakeLocator(this.page,this.sel,i); return l; }
  async click(){ const el=this._resolve()[this._idx]; if(!el) throw new Error('locator.click: no element for '+this.sel); el.click(); }
  async fill(v){ const el=this._resolve()[this._idx]; if(!el) throw new Error('locator.fill: no element for '+this.sel); el.value=String(v); }
  async count(){ return this._resolve().length; }
  async inputValue(){ const el=this._resolve()[this._idx]; return el?el.value:''; }
}
class FakePage{
  constructor(ctx){this.ctx=ctx;this._closed=false;this._url='about:blank';this.listeners={};this.waiters=[];this._typed='';}
  isClosed(){return this._closed}
  async close(){this._closed=true; this.ctx._pages=this.ctx._pages.filter((p)=>p!==this);}
  context(){return this.ctx}
  url(){return this._url}
  _isCartPage(){ const u=new URL(this._url); return u.pathname==='/cart'; }
  _deliver(resp){
    for(const f of this.listeners.response??[]) { try{f(resp);}catch(e){} }
    for(const w of [...this.waiters]){
      Promise.resolve().then(()=>w.pred(resp)).then((ok)=>{
        if(ok){ this.waiters=this.waiters.filter((x)=>x!==w); w.resolve(resp); }
      }).catch(()=>{});
    }
  }
  _emitEntry(entry){
    const resp=new FakeResponse(
      entry.url.split('{query}').join(encodeURIComponent(this._typed)),
      entry.json,
      (entry.postData||'').split('{query}').join(this._typed),
    );
    queueMicrotask(()=>this._deliver(resp));
  }
  emitRoutes(){
    for(const r of routes()){
      if(r.action) continue;
      if(!this._url.includes(r.page??'')) continue;
      const entry=Object.assign({},r);
      if(r.dynamic==='cart') entry.json=cartPayload(this.ctx);
      else if(r.dynamic==='wishlist') entry.json=[{data:{ProductWishlistQuery:!!this.ctx.wishlist}}];
      else entry.json=clone(r.json);
      this._emitEntry(entry);
    }
  }
  emitAction(name){
    for(const r of routes()){
      if(r.action!==name) continue;
      this._emitEntry(Object.assign({},r,{json:clone(r.json)}));
    }
  }
  _emitUpdateResp(url,postData,json){ queueMicrotask(()=>this._deliver(new FakeResponse(url,json,postData))); }
  _buttonClick(spec){
    const ctx=this.ctx;
    switch(spec.onClick){
      case 'variant': ctx._selected.add(spec.text); this.emitRoutes(); break;
      case 'qtyPlus': ctx._pdpQty=(ctx._pdpQty??1)+1; break;
      case 'qtyMinus': ctx._pdpQty=Math.max(0,(ctx._pdpQty??1)-1); break;
      case 'add': this.emitAction('add'); break;
      case 'wishlist': ctx.wishlist=!ctx.wishlist; this.emitAction('wishlist'); break;
      case 'follow': ctx.following=!ctx.following; this.emitAction('follow'); break;
      case 'checkout': this._url='https://www.tokopedia.com/cart/checkout?t_id=1'; this.emitRoutes(); break;
      case 'claim': this.emitAction('claim'); break;
      case 'detail': this.emitAction('orderdetail'); break;
      case 'tab': this.emitRoutes(); break;
      case 'none': break;
      default: this.emitRoutes();
    }
  }
  _cartRows(){
    const ctx=this.ctx, page=this;
    const rows=[];
    for(const line of ctx.cart){
      if(line.removed) continue;
      const box=new El('input',{type:'checkbox',checked:line.ticked?'true':'false'},[],(el)=>{
        line.ticked=el.checked;
        page._emitUpdateResp('https://gql.tokopedia.com/graphql/set_cartlist_checkbox_state',
          JSON.stringify([{variables:{params:[{cart_id:line.cartId,checkbox_state:line.ticked}]}}]),
          [{data:{set_cartlist_checkbox_state:{status:'OK'}}}]);
      });
      if(line.ticked) box.checked=true;
      const qty=new El('input',{type:'number',value:String(line.qty)});
      const minus=new El('button',{},[svgEl('M17.41 12.5H6.75c-.41 0-.75.34-.75.75')],()=>{
        line.qty=Math.max(0,line.qty-1); page._emitUpdateResp('https://gql.tokopedia.com/graphql/update_cart_v2',JSON.stringify([{variables:{carts:[{cart_id:String(line.cartId),quantity:line.qty,product_id:String(line.modelid??line.itemid)}]}}]),[{data:{update_cart_v2:{status:'OK',data:{status:true,error:''}}}}]);
      });
      const plus=new El('button',{},[svgEl('M12.75 6.67a.75.75 0 1 0-1.5 0')],()=>{
        line.qty=line.qty+1; page._emitUpdateResp('https://gql.tokopedia.com/graphql/update_cart_v2',JSON.stringify([{variables:{carts:[{cart_id:String(line.cartId),quantity:line.qty,product_id:String(line.modelid??line.itemid)}]}}]),[{data:{update_cart_v2:{status:'OK',data:{status:true,error:''}}}}]);
      });
      const trash=new El('button',{},[svgEl('M20 5.25h-5.24a.7.7 0 0 0-.7-.7')],()=>{ line.removed=true; page.emitRoutes(); });
      const nameSpan=new El('span',{},[line.name+(line.variant?' '+line.variant:'')]);
      const row=new El('div',{},[
        new El('div',{},[box]),
        new El('div',{},[nameSpan]),
        new El('div',{},[minus,qty,plus]),
        trash,
      ]);
      rows.push({row,box,qty,minus,plus,trash});
    }
    return rows;
  }
  _doc(){
    const ctx=this.ctx, page=this;
    const specs=buttonSpecs().filter((b)=>!b.page||page._url.includes(b.page));
    const buttons=specs.map((s)=>makeButton(ctx,page,s));
    const cartRows=page._isCartPage()?page._cartRows():[];
    const qtyInput=new El('input',{type:'number',value:String(ctx._pdpQty??1)});
    const qtyBox=new El('div',{},[qtyInput]);
    const all=[...buttons];
    const qtyInputs=[];
    if(page._isCartPage()){ for(const r of cartRows){ all.push(r.row); qtyInputs.push(r.qty); } }
    else if(page._url.includes('mouse-wireless')||page._url.includes('/product/')){ qtyInputs.push(qtyInput); all.push(qtyBox); }
    const root=new El('body',{},all);
    root._extraText=()=>[...ctx._selected].map((s)=>'Terpilih: '+s).join(' ');
    const doc={
      body:root, root,
      buttons:[...buttons,...cartRows.flatMap((r)=>[r.minus,r.plus,r.trash])],
      qtyInputs,
      all:[...all,...cartRows.flatMap((r)=>[r.row,r.box,r.qty,r.minus,r.plus,r.trash])],
      querySelectorAll(sel){
        if(sel==='script'){
          const cache=clone(cacheRaw());
          for(const k of Object.keys(cache)){
            if(k.includes('shopInfoByID')&&cache[k]&&typeof cache[k]==='object'){
              cache[k]=Object.assign({},cache[k],{favoriteData:Object.assign({},cache[k].favoriteData,{alreadyFavorited:ctx.following?1:0})});
            }
          }
          return [{textContent:'window.__cache = '+JSON.stringify(cache)}];
        }
        if(sel==='button') return doc.buttons;
        if(sel==='input[type="checkbox"]') return cartRows.map((r)=>r.box);
        if(sel==='input[type="number"]') return qtyInputs;
        if(sel==='a'||sel==='a, button, [role="tab"], [role="button"]') return doc.buttons;
        return root.querySelectorAll(sel);
      },
      querySelector(sel){
        if(sel.includes('meta[')){
          const keys=[...sel.matchAll(/(?:property|name)="([^"]+)"/g)].map((m)=>m[1]);
          const hit=keys.find((k)=>k in metaMap());
          return hit?{getAttribute:(n)=>n==='content'?metaMap()[hit]:null}:null;
        }
        if(sel==='input') return qtyInputs[cartRows.length?0:0]||qtyInput;
        const found=doc.querySelectorAll(sel);
        return found[0]||null;
      },
    };
    return doc;
  }
  _withDoc(fn,arg){
    const prev=globalThis.document;
    globalThis.document=this._doc();
    try{ return fn(arg); } finally { globalThis.document=prev; }
  }
  async goto(url){
    this._url=url;
    this.ctx._pdpQty=1;
    this.ctx._selected.clear();
    if(process.env.FAKE_GOTO_FAIL) throw new Error('net::ERR_FAILED (fake goto failure)');
    this.emitRoutes();
    return null;
  }
  async waitForResponse(pred,opts){
    const timeout=opts?.timeout??30000;
    return new Promise((resolve,reject)=>{
      const w={pred,resolve}; this.waiters.push(w);
      setTimeout(()=>{ this.waiters=this.waiters.filter((x)=>x!==w); reject(new Error('Timeout '+timeout+'ms exceeded')); },timeout);
    });
  }
  on(ev,fn){ (this.listeners[ev]??=[]).push(fn); }
  off(ev,fn){ this.listeners[ev]=(this.listeners[ev]??[]).filter((f)=>f!==fn); }
  locator(sel){ return new FakeLocator(this,sel,0); }
  mouse={move:async()=>{},wheel:async()=>{},click:async()=>{}};
  keyboard={type:async(text)=>{this._typed+=text; this.emitRoutes();},press:async()=>{}};
  async focus(){}
  async waitForSelector(){return {};}
  async waitForTimeout(){}
  async bringToFront(){}
  async evaluate(fn,arg){ return this._withDoc(fn,arg); }
  async waitForFunction(fn,arg){ const r=this._withDoc(fn,arg); if(!r) throw new Error('Timeout waiting for function'); return {}; }
}
class FakeContext{
  constructor(){
    this._pages=[];
    this.cart=cartInit();
    this.wishlist=false;
    this.following=false;
    this._pdpQty=1;
    this._selected=new Set();
  }
  on(){return this;}
  pages(){return this._pages;}
  async cookies(){return cookieList();}
  async newPage(){const p=new FakePage(this); this._pages.push(p); return p;}
  async close(){for(const p of this._pages)p._closed=true; this._pages=[];}
}
export const Camoucat=async()=>{process.env.FAKE_INSTALLED_JSON=JSON.stringify([{version:{version:'159.0',build:'beta.46'},path:'/fake/camoucat',isActive:true}]);return new FakeContext();};
export const listInstalled=()=>{try{return JSON.parse(process.env.FAKE_INSTALLED_JSON||'[]')}catch{return[]}};
`;
const fakeUrl = 'data:text/javascript,' + encodeURIComponent(FAKE_BROWSER);
const hooks =
  'const stub=' +
  JSON.stringify(fakeUrl) +
  ";export const resolve=(s,c,n)=>s==='camoucat'?{url:stub,shortCircuit:true}:n(s,c);";
export const useStub =
  'data:text/javascript,' +
  encodeURIComponent(
    "import { register } from 'node:module';register('data:text/javascript,'+encodeURIComponent(" +
      JSON.stringify(hooks) +
      '));',
  );

interface JsonRpcResponse {
  result?: any;
  error?: { message?: string };
}

export class McpClient {
  proc: ChildProcess;
  home: string;
  stderr = '';
  responses = new Map<number, JsonRpcResponse>();
  waiters = new Map<number, { resolve: (r: JsonRpcResponse) => void }>();
  buffer = '';
  nextId = 1;

  constructor(envExtra: Record<string, string> = {}) {
    this.home = mkdtempSync(path.join(os.tmpdir(), 'verdanze-e2e-'));
    this.proc = spawn(process.execPath, ['--import', 'tsx', '--import', useStub, 'src/index.ts'], {
      cwd: ROOT,
      env: {
        ...process.env,
        HOME: this.home,
        NODE_OPTIONS: `--import ${useStub}`,
        VERDANZE_PROFILE_DIR: path.join(this.home, 'profile'),
        ...envExtra,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stderr?.on('data', (d: Buffer) => (this.stderr += d.toString()));
    this.proc.stdout?.setEncoding('utf8');
    this.proc.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg: JsonRpcResponse & { id?: number };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }
        if (msg.id !== undefined) {
          this.responses.set(msg.id, msg);
          this.waiters.get(msg.id)?.resolve(msg);
          this.waiters.delete(msg.id);
        }
      }
    });
  }

  call(method: string, params?: unknown, timeoutMs = 60000): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const promise = new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.waiters.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      });
    });
    const req: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params !== undefined) req.params = params;
    this.proc.stdin?.write(JSON.stringify(req) + '\n');
    return promise;
  }

  async init(): Promise<void> {
    await this.call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '0' },
    });
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }

  async toolsCall(name: string, arguments_: Record<string, unknown> = {}): Promise<any> {
    const res = await this.call('tools/call', { name, arguments: arguments_ });
    assert.ok(res.result, `tool ${name} returned RPC error: ${JSON.stringify(res.error)}`);
    return res.result;
  }

  async close(): Promise<void> {
    this.proc.stdin?.end();
    await Promise.race([once(this.proc, 'exit'), new Promise((r) => setTimeout(r, 5000))]).catch(
      () => {},
    );
    this.proc.kill('SIGKILL');
    rmSync(this.home, { recursive: true, force: true });
  }
}

export function pingDaemon(home: string): Promise<number | null> {
  const sockPath = path.join(home, '.verdanze', 'daemon.sock');
  return new Promise((resolve) => {
    const s = net.createConnection(sockPath);
    let buf = '';
    const done = (v: number | null) => {
      s.destroy();
      resolve(v);
    };
    s.once('connect', () => s.write(JSON.stringify({ id: 1, method: 'ping' }) + '\n'));
    s.on('data', (d: Buffer) => {
      buf += d.toString();
      const line = buf.split('\n')[0];
      try {
        done((JSON.parse(line) as { result?: { pid?: number } }).result?.pid ?? null);
      } catch {
        done(null);
      }
    });
    s.once('error', () => done(null));
    s.setTimeout(2000, () => done(null));
  });
}

export async function waitFor(fn: () => Promise<boolean>, what: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`timed out waiting for ${what}`);
}

export function runCli(
  args: string[],
  envExtra: Record<string, string>,
  stdinText?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['build/cli.js', ...args], {
      cwd: ROOT,
      env: { ...process.env, ...envExtra },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
    proc.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('exit', (code) => resolve({ code, stdout, stderr }));
    if (stdinText !== undefined) proc.stdin?.end(stdinText);
  });
}

/** Meta tags the fake PDP ships. */
export const FAKE_META = {
  'og:title': 'Mouse Wireless di Logi Official | Tokopedia',
  'product:price:amount': '304920',
  'twitter:data2': 'Jakarta',
  'og:description': 'A nice mouse.',
};

/**
 * The merged fake Apollo cache: PDP basic info, variants, specs, media,
 * breadcrumb, the shop profile entry, and the category tree, in the live
 * key shapes. The shop entry's favoriteData is rewritten per launch state
 * by the fake browser (following or not).
 */
export const FAKE_CACHE = {
  pdpBasicInfo1: {
    productID: '111',
    shopID: '222',
    shopName: 'Logi Official',
    condition: 'NEW',
  },
  '$pdpBasicInfo1.stats': { rating: 4.87, countReview: 1234, countTalk: 100 },
  '$pdpBasicInfo1.txStats': { countSold: 1500, itemSoldFmt: '1,2rb' },
  pdpCategory1: {
    detail: [
      {
        id: '11044258',
        name: 'Elektronik',
        breadcrumbURL: 'https://www.tokopedia.com/p/elektronik',
      },
      {
        id: '11044364',
        name: 'Komputer & Aksesoris',
        breadcrumbURL: 'https://www.tokopedia.com/p/komputer-laptop/aksesoris-komputer-laptop',
      },
    ],
  },
  'pdpMainInfoX.components.0.data.0.price': { value: 304920, slashPriceFmt: 'Rp488.000' },
  'pdpMainInfoX.components.0.data.0.variant': { isVariant: true, parentID: '111' },
  'pdpMainInfoX.components.0.data.0.variants.0': {
    name: 'Warna',
    identifier: 'warna',
    option: [
      { productVariantOptionID: '10', value: 'Black' },
      { productVariantOptionID: '20', value: 'White' },
      { productVariantOptionID: '30', value: 'Grey' },
    ],
  },
  'pdpMainInfoX.components.0.data.0.children.0': {
    productID: '111',
    price: 304920,
    slashPriceFmt: 'Rp488.000',
    stock: { stock: '10', isBuyable: true },
    optionID: { type: 'json', json: ['10'] },
    optionName: { type: 'json', json: ['Black'] },
  },
  'pdpMainInfoX.components.0.data.0.children.1': {
    productID: '112',
    price: 400000,
    slashPriceFmt: 'Rp488.000',
    stock: { stock: '0', isBuyable: false },
    optionID: { type: 'json', json: ['20'] },
    optionName: { type: 'json', json: ['White'] },
  },
  'pdpMainInfoX.components.0.data.0.children.2': {
    productID: '113',
    price: 350000,
    slashPriceFmt: 'Rp488.000',
    stock: { stock: '5', isBuyable: true },
    optionID: { type: 'json', json: ['30'] },
    optionName: { type: 'json', json: ['Grey'] },
  },
  'pdpMainInfoX.components.1.data.0.content.0': { title: 'Brand', subtitle: 'Logi', applink: '' },
  'pdpMainInfoX.components.1.data.0.content.1': { title: 'Kondisi', subtitle: 'Baru', applink: '' },
  'pdpMainInfoX.components.2.data.0.productDetailDescription': {
    content: 'A nice mouse. '.repeat(50),
  },
  'pdpMainInfoX.components.3.data.0.media.0': {
    type: 'image',
    URLOriginal: 'https://img/1.jpg',
    URLThumbnail: 'https://img/1t.jpg',
  },
  'shopInfoByID1.result.0': {
    shopCore: { shopID: '222', name: 'Logi Official', domain: 'logi' },
    shopStats: { rating: 4.9 },
    favoriteData: { totalFavorite: 1000, alreadyFavorited: 0 },
    goldOS: { isOfficial: true, isGold: false, badge: '' },
    createInfo: { openSince: '2020-09-13T00:00:00.000Z' },
    closedInfo: {},
    activeProduct: 50,
  },
  AllCategoryResp1: {
    id: 11044258,
    name: 'Elektronik',
    identifier: 'elektronik',
    child: [{ id: 'AllCategoryResp2' }],
  },
  AllCategoryResp2: {
    id: 11044364,
    name: 'Komputer & Aksesoris',
    identifier: 'komputer-laptop_aksesoris-komputer-laptop',
    child: [{ id: 'AllCategoryResp3' }],
  },
  AllCategoryResp3: {
    id: 11044371,
    name: 'Monitor',
    identifier: 'komputer-laptop_aksesoris-komputer-laptop_monitor',
    child: [],
  },
};

export const PDP_URL = 'https://www.tokopedia.com/logi/mouse-wireless-111';

const searchProduct = {
  id: '112',
  meta: { parentID: '111' },
  name: 'Mouse Wireless',
  url: PDP_URL,
  shop: { id: '222', name: 'Logi Official', city: 'Jakarta', tier: 2 },
  price: { number: 304920, original: 'Rp488.000', discountPercentage: 38 },
  rating: '4.87',
};

export const ROUTES = [
  {
    page: '/search?',
    url: 'https://gql.tokopedia.com/graphql/FilterSortProductQuery',
    json: [{ data: { filter_sort_product: { data: { filter: [], sort: [] } } } }],
  },
  {
    page: '/search?',
    url: 'https://gql.tokopedia.com/graphql/SearchProductV5Query',
    json: [
      {
        data: {
          searchProductV5: {
            header: { totalData: 1 },
            data: { products: [searchProduct] },
          },
        },
      },
    ],
  },
  {
    page: 'mouse-wireless',
    url: 'https://gql.tokopedia.com/graphql/productRatingAndTopics',
    json: [
      {
        data: {
          productrevGetProductRatingAndTopics: {
            rating: {
              ratingScore: 4.87,
              totalRating: 1234,
              totalRatingWithText: 500,
              totalRatingWithImage: 200,
              detail: [
                { rate: 5, totalReviews: 1000 },
                { rate: 4, totalReviews: 200 },
                { rate: 3, totalReviews: 20 },
                { rate: 2, totalReviews: 10 },
                { rate: 1, totalReviews: 4 },
              ],
            },
          },
        },
      },
    ],
  },
  {
    page: 'mouse-wireless',
    url: 'https://gql.tokopedia.com/graphql/PDPSecondaryInfo',
    json: [
      {
        data: {
          pdpMainInfo: {
            data: {
              shopInfo: {
                name: 'Logi Official',
                rating: 4.9,
                shopTier: 2,
                responseRate: 99,
                followerCount: 1000,
                productCount: 50,
              },
              shippingInfo: {
                shipFrom: 'Jakarta',
                shippingFee: 9000,
                freeShipping: true,
                freeShippingMinSpend: 150000,
                channels: [{ name: 'Reguler', edtText: 'Guaranteed by tomorrow' }],
              },
            },
          },
        },
      },
    ],
  },
  {
    page: 'mouse-wireless',
    url: 'https://gql.tokopedia.com/graphql/ProductWishlistQuery',
    dynamic: 'wishlist',
  },
  {
    page: '/product/',
    url: 'https://gql.tokopedia.com/graphql/RecomWidget',
    json: [
      {
        data: {
          productRecommendationWidget: {
            data: [
              {
                title: 'Produk Serupa',
                recommendation: [
                  {
                    idInt: 999,
                    name: 'Other Mouse',
                    priceInt: 200000,
                    shop: { id: '222', city: 'Jakarta' },
                  },
                ],
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: 'mouse-wireless',
    url: 'https://gql.tokopedia.com/graphql/productReviewList',
    json: [
      {
        data: {
          productrevGetProductReviewList: {
            list: [
              {
                productRating: 5,
                message: 'Great mouse',
                user: { fullName: 'buyer1' },
                isAnonymous: false,
                reviewCreateTime: 1771988322,
                likeDislike: { totalLike: 3 },
                imageAttachments: [{ imageUrl: 'https://img/1.jpg' }],
                videoAttachments: [],
                variantName: 'Black',
                reviewResponse: { message: 'Thanks' },
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/p/komputer-laptop',
    url: 'https://gql.tokopedia.com/graphql/SearchProductQuery',
    json: [
      {
        data: {
          CategoryProducts: {
            count: 1,
            data: [
              {
                id: '112',
                name: 'Mouse Wireless',
                url: PDP_URL,
                priceInt: 304920,
                originalPrice: 'Rp488.000',
                rating: 4.87,
                shopName: 'Logi Official',
                shopLocation: 'Jakarta',
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/search?st=shop',
    url: 'https://gql.tokopedia.com/graphql/AceSearchShopQuery',
    json: [
      {
        data: {
          aceSearchShop: {
            shops: [
              {
                shop_id: '222',
                shop_domain: 'logi',
                shop_name: 'Logi Official',
                is_official: true,
                shop_location: 'Jakarta',
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/logi',
    url: 'https://gql.tokopedia.com/graphql/GetShopDescription',
    json: [{ data: { getShopDescription: { result: [{ description: 'We sell mice.' }] } } }],
  },
  {
    page: '/logi',
    url: 'https://gql.tokopedia.com/graphql/ShopProducts',
    json: [
      {
        data: {
          GetShopProduct: {
            data: [
              {
                parent_id: '111',
                name: 'Mouse Wireless',
                price: { text_idr: 'Rp304.920' },
                campaign: { original_price_fmt: 'Rp488.000' },
                stats: { averageRating: 4.9 },
                product_url: PDP_URL,
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/logi',
    url: 'https://gql.tokopedia.com/graphql/VoucherListQuery',
    json: [
      {
        data: {
          getPublicMerchantVoucherList: {
            vouchers: [
              { promotionid: 1, voucher_code: 'SVC1', discount_value: 10000, min_spend: 100000 },
              { promotionid: 2, voucher_code: 'SVC2', discount_value: 20000, is_claimed_before: true },
              { promotionid: 3, voucher_code: 'SVC3', discount_value: 5000, percentage_used: 50 },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/discovery/deals',
    url: 'https://gql.tokopedia.com/graphql/DiscoveryComponentQuery',
    json: [
      {
        data: {
          componentInfo: {
            data: {
              component: {
                additional_info: {
                  sessions: [
                    { name: 'Flash Sale', startTime: 1790679600, endTime: 1790683200, isOngoing: true },
                  ],
                },
                data: [
                  {
                    product_id_str: '111',
                    shop_id_str: '222',
                    name: 'Mouse Wireless',
                    discounted_price: 'Rp100.000',
                    original_price_fmt: 'Rp200.000',
                    discount: '-50%',
                    stock: 5,
                    initialStock: 100,
                    rating: 4.5,
                    url_desktop: PDP_URL,
                  },
                ],
              },
            },
          },
        },
      },
    ],
  },
  {
    page: '/order-list',
    url: 'https://gql.tokopedia.com/graphql/GetOrderHistory',
    json: [
      {
        data: {
          uohOrders: {
            orders: [
              {
                verticalID: '999',
                orderStatus: 'Berhasil',
                totalAmount: 304920,
                shops: [
                  {
                    shopName: 'Logi',
                    items: [
                      {
                        productName: 'Mouse',
                        variantName: 'Black',
                        productID: 111,
                        shopID: 222,
                        quantity: 1,
                        price: 304920,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    ],
  },
  {
    action: 'orderdetail',
    url: 'https://gql.tokopedia.com/graphql/OrderDetailDigital',
    json: [
      {
        data: {
          orderDetail: {
            subtotal: 300000,
            rows: [
              { label: 'Tanggal Transaksi', value: '03 Nov 2026 09:42 WIB' },
              { label: 'Metode Pembayaran', value: 'QRIS' },
              { label: 'Total Pembayaran', value: 'Rp304.920' },
            ],
            items: [
              {
                productName: 'Mouse',
                variantName: 'Black',
                productID: 111,
                shopID: 222,
                quantity: 1,
                price: 304920,
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/payment/deposit',
    url: 'https://gql.tokopedia.com/graphql/GetBalance',
    json: [{ data: { MidasGetAllDepositAmount: { buyer_all: 5000 } } }],
  },
  {
    page: '/payment/deposit',
    url: 'https://gql.tokopedia.com/graphql/midas',
    json: [
      {
        data: {
          MidasGetDepositHistory: {
            content: [{ amount: 1000, description: 'Cashback', date: 1790679600 }],
          },
        },
      },
    ],
  },
  {
    page: '/payment/deposit',
    url: 'https://gql.tokopedia.com/graphql/GetFintechList',
    json: [{ data: {} }],
  },
  {
    page: '/promo/',
    url: 'https://gql.tokopedia.com/graphql/VoucherWalletQuery',
    json: [
      {
        data: {
          promotion_info: {
            voucher_infos: [
              {
                voucher_id: '771',
                voucher_code: 'SVC1',
                calculated_benefit_value: 10000,
                benefit_type: 'discount',
              },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/cart',
    url: 'https://gql.tokopedia.com/graphql/cart_revamp_v4',
    dynamic: 'cart',
  },
  {
    page: '/cart/checkout',
    url: 'https://gql.tokopedia.com/graphql/marketplace_checkout_page',
    json: [
      {
        data: {
          marketplace_checkout_page: {
            status: 'OK',
            data: {
              errors: [],
              error_code: 0,
              group_address: [
                {
                  group_shop: [
                    {
                      cart_string: '222-0-1-253308504',
                      group_information: { name: 'Logi' },
                      shipment_information: { estimation: '' },
                      group_shop_v2_saf: [
                        {
                          cart_details: [
                            {
                              products: [
                                {
                                  product_name: 'Mouse',
                                  product_price: 50000,
                                  product_quantity: 2,
                                  variant_description_detail: { variant_description: 'Black' },
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
              logistic: [
                {
                  unique_id: '222-0-1-253308504',
                  shipping_options: [
                    { name: 'Standard', sale_price: 9000, normal_price: 9000, is_selected: true },
                  ],
                },
              ],
              price_summary: {
                grand_total: { text: 'Total Tagihan', price: 109000 },
                price_component: [
                  { text: 'Total Harga (2 Barang)', final_price: 100000 },
                  { text: 'Total Ongkos Kirim', final_price: 9000 },
                ],
              },
              promo: { attempted_voucher_code: '', total_discount_amount: 0, total_shipping_discount: 0 },
              bonus: { show: false, amount: 0 },
            },
          },
        },
      },
    ],
  },
  {
    page: '/',
    url: 'https://gql.tokopedia.com/graphql/UniverseSuggestionUnifyQuery',
    postData: '{"variables":{"query":"{query}"}}',
    json: [
      {
        data: {
          universe_suggestion_unify: { data: [{ title: { text: 'mouse wireless' } }] },
        },
      },
    ],
  },
  {
    page: '/',
    url: 'https://gql.tokopedia.com/graphql/UniverseInitialStateUnifyQuery',
    json: [
      {
        data: {
          universe_initial_state_unify: {
            data: [
              { feature_id: 'popular_related', title: { text: 'mouse' } },
              { feature_id: 'recent_search', title: { text: 'secret-history' } },
            ],
          },
        },
      },
    ],
  },
  {
    page: '/',
    url: 'https://gql.tokopedia.com/graphql/NotifcenterDetail',
    json: [
      {
        data: {
          notifcenter_detail: {
            list: [
              {
                title: 'Order delivered',
                body: 'Rate your items',
                time: 1790679600,
                orderID: '999',
                type: 'order',
              },
            ],
          },
        },
      },
    ],
  },
  {
    action: 'add',
    url: 'https://gql.tokopedia.com/graphql/cart/add',
    postData: '{"sku_id":111}',
    json: [{ data: { add_to_cart: { status: 'OK' } } }],
  },
  {
    action: 'wishlist',
    url: 'https://gql.tokopedia.com/graphql/WishlistAddV2',
    json: [{ data: { WishlistAddV2: { status: 'OK' } } }],
  },
  {
    action: 'follow',
    url: 'https://gql.tokopedia.com/graphql/FollowShop',
    json: [{ data: { followShop: { status: 'OK' } } }],
  },
  {
    action: 'claim',
    url: 'https://gql.tokopedia.com/graphql/ClaimMerchantVoucher',
    json: [{ data: { claimMerchantVoucher: { status: 'OK', voucher_code: 'SVC1' } } }],
  },
];

export const FAKE_CART = [
  {
    itemid: '111',
    shopid: '222',
    shopName: 'Logi',
    shopDomain: 'logi',
    modelid: '111',
    name: 'Mouse',
    variant: 'Black',
    price: 50000,
    before: 80000,
    qty: 2,
    ticked: true,
    cartId: 555,
  },
];

export const FAKE_BUTTONS = [
  { ariaLabel: 'Notifikasi', onClick: 'tab' },
  { text: 'Transaksi', onClick: 'tab' },
  { text: 'Promo', onClick: 'tab' },
  { text: 'Info', onClick: 'tab' },
  { text: 'Semua', onClick: 'tab' },
  { text: 'Lihat Detail Transaksi', onClick: 'detail' },
  { text: 'Pilih', onClick: 'none' },
  { text: 'Black', page: 'mouse-wireless', onClick: 'variant' },
  { text: 'White', page: 'mouse-wireless', onClick: 'variant' },
  { text: 'Grey', page: 'mouse-wireless', onClick: 'variant' },
  { ariaLabel: 'Tambah 1', page: 'mouse-wireless', onClick: 'qtyPlus' },
  { ariaLabel: 'Kurangi 1', page: 'mouse-wireless', onClick: 'qtyMinus' },
  { text: '+ Keranjang', page: 'mouse-wireless', onClick: 'add' },
  { text: 'Beli Langsung', page: 'mouse-wireless', onClick: 'none' },
  { text: 'Wishlist', page: 'mouse-wireless', onClick: 'wishlist' },
  { text: 'Oke', page: 'mouse-wireless', onClick: 'none' },
  { text: '5 Bintang (1rb)', page: 'mouse-wireless', onClick: 'none' },
  { text: 'Dengan Media', page: 'mouse-wireless', onClick: 'none' },
  { text: 'Follow', textDynamic: 'follow', page: '/logi', onClick: 'follow' },
  { text: 'Produk', page: '/logi', onClick: 'tab' },
  { text: 'Klaim', page: '/logi', onClick: 'claim' },
  { text: 'Klaim', page: '/logi', onClick: 'claim' },
  { text: 'Pakai', page: '/logi', onClick: 'none' },
  { text: 'Beli (1)', page: '/cart', onClick: 'checkout' },
  { text: 'Hapus', page: '/cart', onClick: 'none' },
];

export function fakeEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    FAKE_ROUTES_JSON: JSON.stringify(ROUTES),
    FAKE_COOKIES_JSON: JSON.stringify([{ name: '_UUID_CAS_', value: '123456' }]),
    FAKE_CACHE_JSON: JSON.stringify(FAKE_CACHE),
    FAKE_META_JSON: JSON.stringify(FAKE_META),
    FAKE_CART_JSON: JSON.stringify(FAKE_CART),
    FAKE_BUTTONS_JSON: JSON.stringify(FAKE_BUTTONS),
    ...extra,
  };
}

