import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const api='https://tapi.bale.ai';
const modes=Object.freeze({
  getMe:'interactive',getWebhookInfo:'interactive',sendMessage:'interactive',editMessageText:'interactive',
  answerCallbackQuery:'control',getUpdates:'poll'
});
const bulk=new Set(['sendPhoto','sendDocument']);
const maxPacket=32*1024;
const maxLine=7*1024*1024;
const worker=fileURLToPath(new URL('./bale-transport.py',import.meta.url));
const transportError=()=>new Error('Bale transport unavailable; no resend');
const abortError=()=>new Error('Bale transport timed out; no resend');

function environment(token) {
  // Keep network/certificate settings without passing unrelated application secrets.
  const keys=['PATH','HOME','LANG','LC_ALL','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY',
    'http_proxy','https_proxy','all_proxy','no_proxy','SSL_CERT_FILE','SSL_CERT_DIR','CURL_CA_BUNDLE'];
  return { ...Object.fromEntries(keys.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]])),
    BALE_TOKEN:token };
}

class Lane {
  constructor(launch, capacity) {
    this.launch=launch;this.capacity=capacity;
    this.queue=[];this.active=null;this.child=null;this.closed=false;
    this.lastTime=-Infinity;this.seq=0;
    this.buffer='';this.scheduled=false;
  }

  request(method,payload,{timeoutMs,signal}) {
    if(this.closed||this.queue.length+Number(Boolean(this.active))>=this.capacity)
      return Promise.reject(transportError());
    if(signal?.aborted)return Promise.reject(abortError());
    return new Promise((resolve,reject)=>{
      const req={id:++this.seq,method,payload,timeoutMs,signal,resolve,reject,
        start:performance.now(),timer:null,abort:null};
      req.abort=()=>{
        if(this.active===req){
          // It may already be on the wire. Never replay it; close only this lane.
          this.fail(this.child,abortError());
        }else{
          const idx=this.queue.indexOf(req);
          if(idx>=0){this.queue.splice(idx,1);this.complete(req,abortError());}
        }
      };
      req.timer=setTimeout(req.abort,timeoutMs);
      if(signal)signal.addEventListener('abort',req.abort,{once:true});
      this.queue.push(req);
      this.schedule();
    });
  }

  complete(req,error,result) {
    clearTimeout(req.timer);
    req.signal?.removeEventListener('abort',req.abort);
    if(error)req.reject(error); else req.resolve(result);
  }

  schedule() {
    if(this.scheduled||this.closed)return;
    this.scheduled=true;
    queueMicrotask(()=>{
      this.scheduled=false;
      this.pump();
    });
  }

  connect() {
    const child=this.launch();
    this.child=child;
    this.buffer='';
    child.stdout.setEncoding('ascii');
    child.stdout.on('data',chunk=>this.receive(child,chunk));
    child.stdin.on('error',()=>this.fail(child));
    child.on('error',()=>this.fail(child));
    child.on('close',()=>this.fail(child));
    return child;
  }

  fail(child,error=transportError()) {
    if(!child||child!==this.child)return;
    this.child=null;
    this.buffer='';
    this.lastTime=-Infinity;
    const req=this.active;
    this.active=null;
    if(req)this.complete(req,error);
    child.kill();
    this.schedule();
  }

  pump() {
    if(this.closed||this.active||!this.queue.length)return;
    const req=this.active=this.queue.shift();
    const remain=Math.floor(req.timeoutMs-(performance.now()-req.start));
    if(remain<1){
      this.active=null;this.complete(req,abortError());this.schedule();return;
    }
    try {
      const child=this.child??this.connect();
      child.stdin.write(JSON.stringify({id:req.id,method:req.method,payload:req.payload,timeoutMs:remain})+'\n');
    }catch {
      if(this.child)this.fail(this.child);
      else {this.active=null;this.complete(req,transportError());this.schedule();}
    }
  }

  receive(child,chunk) {
    if(child!==this.child)return;
    this.buffer+=chunk;
    if(this.buffer.length>maxLine){this.fail(child);return;}
    const i=this.buffer.indexOf('\n');
    if(i<0)return;
    const line=this.buffer.slice(0,i), extra=this.buffer.slice(i+1);
    this.buffer='';
    const req=this.active;
    let receipt;
    try{receipt=JSON.parse(line);}catch{this.fail(child);return;}
    if(extra||!req||receipt?.id!==req.id){this.fail(child);return;}
    this.active=null;
    this.lastTime=performance.now();
    if(receipt.error){
      this.complete(req,transportError());
    }else if(Number.isInteger(receipt.status)&&receipt.status>=200&&receipt.status<=599&&
        !(receipt.status>=300&&receipt.status<400)&&typeof receipt.body==='string'&&
        Number.isFinite(receipt.elapsedMs)&&Number.isInteger(receipt.newConnections)){
      try{
        const body=[204,205,304].includes(receipt.status)?null:receipt.body;
        this.complete(req,null,{response:new Response(body,{status:receipt.status}),
          elapsedMs:receipt.elapsedMs,newConnections:receipt.newConnections});
      }catch{this.complete(req,transportError());}
    } else {
      // A corrupt private worker receipt does not justify repeating the prior request.
      this.complete(req,transportError());
      this.fail(child);
    }
    this.schedule();
  }

  idleFor(ms) {
    return !this.closed&&!this.active&&!this.queue.length&&performance.now()-this.lastTime>=ms;
  }

  close() {
    this.closed=true;
    for(const req of this.queue.splice(0))this.complete(req,transportError());
    if(this.child)this.fail(this.child);
  }
}

export class WarmBaleTransport {
  constructor(token,{python='/usr/bin/python3',workerFile=worker,fetcher=fetch,
                    capacity=12,keepAliveMs=12000}={}) {
    if(!/^(?:[0-9]{1,32}:[A-Za-z0-9_-]{1,180}|hsurr:[A-Za-z0-9_-]{1,180})$/.test(token??'')||
       !Number.isInteger(capacity)||capacity<1||capacity>64||
       !Number.isInteger(keepAliveMs)||keepAliveMs<0||keepAliveMs>120000)
      throw new Error('Invalid Bale transport options');
    const launch=()=>spawn(python,[workerFile],
      { env:environment(token),stdio:['pipe','pipe','ignore'],windowsHide:true });
    this.lanes=Object.fromEntries(Object.values(modes).filter((v,i,a)=>a.indexOf(v)===i)
      .map(k=>[k,new Lane(launch,capacity)]));
    this.base=api+'/bot'+token+'/';
    this.fetcher=fetcher;this.keepAliveMs=keepAliveMs;this.warmTimer=null;this.closed=false;
    this.fetch=this.fetch.bind(this);
  }

  send(lane,operation,payload,{signal,timeoutMs=20000}={}) {
    if(this.closed||!this.lanes[lane]||!Object.hasOwn(modes,operation)||
        !payload||typeof payload!=='object'||Array.isArray(payload)||
        !Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)
      return Promise.reject(transportError());
    // Snapshot calling code's object before enqueue; reject oversize and unsupported data.
    try{
      const packet=JSON.stringify(payload);
      if(!packet||Buffer.byteLength(packet)>maxPacket)return Promise.reject(transportError());
      const queued=JSON.parse(packet);
      if(!queued||typeof queued!=='object'||Array.isArray(queued))return Promise.reject(transportError());
      return this.lanes[lane].request(operation,queued,{timeoutMs,signal});
    }catch{return Promise.reject(transportError());}
  }

  request(operation,payload={},options={}) {
    return this.send(modes[operation],operation,payload,options);
  }

  async fetch(url,options={}) {
    if(this.closed||typeof url!=='string'||!url.startsWith(this.base)||options.method!=='POST')
      throw transportError();
    const operation=url.slice(this.base.length);
    if(bulk.has(operation)&&options.body instanceof FormData)
      return this.fetcher(url,{...options,redirect:'error'});
    if(!Object.hasOwn(modes,operation)||typeof options.body!=='string'||
        Buffer.byteLength(options.body)>maxPacket)throw transportError();
    let payload;
    try{payload=JSON.parse(options.body);}catch{throw transportError();}
    const receipt=await this.request(operation,payload,
      {signal:options.signal,timeoutMs:operation==='getUpdates'?35000:20000});
    return receipt.response;
  }

  async prewarm() {
    const names=Object.keys(this.lanes);
    const reports=await Promise.all(names.map(async name=>{
      const r=await this.send(name,'getMe',{});
      const data=r.response.ok?await r.response.json():null;
      if(data?.ok!==true||data.result?.is_bot!==true)throw transportError();
      return {lane:name,elapsedMs:r.elapsedMs,newConnections:r.newConnections};
    }));
    if(this.keepAliveMs&&!this.warmTimer&&!this.closed){
      this.warmTimer=setInterval(()=>{
        // A poll lane in normal use is already kept busy. Idle pings are read-only.
        for(const name of names){
          if(this.lanes[name].idleFor(this.keepAliveMs))
            void this.send(name,'getMe',{}).catch(()=>{});
        }
      },this.keepAliveMs);
      this.warmTimer.unref();
    }
    return reports;
  }

  close() {
    if(this.closed)return;
    this.closed=true;
    if(this.warmTimer)clearInterval(this.warmTimer);
    for(const lane of Object.values(this.lanes))lane.close();
  }
}
