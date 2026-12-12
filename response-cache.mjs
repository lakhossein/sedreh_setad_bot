import {performance} from 'node:perf_hooks';

const monotonicNow=()=>performance.now();
const maxKeyBytes=1024;

function integer(value,min,max) {
  if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError('Invalid response cache bounds');
  return value;
}

function checkedKey(key) {
  if(typeof key!=='string'||!key||Buffer.byteLength(key)>maxKeyBytes)
    throw new TypeError('Invalid response cache key');
  return key;
}

function freezeJson(value) {
  if(value&&typeof value==='object') {
    for(const nested of Object.values(value))freezeJson(nested);
    Object.freeze(value);
  }
  return value;
}

function copyBytes(source) {
  // A dedicated backing store, not a view into either the cached bytes or Node's shared slab.
  const target=new Uint8Array(source.byteLength);
  target.set(source);
  return Buffer.from(target.buffer);
}

class TtlLru {
  constructor({ttlMs,maxEntries,maxBytes,now}) {
    this.ttl=integer(ttlMs,0,2_147_483_647);
    this.limit=integer(maxEntries,0,1024);
    this.byteLimit=integer(maxBytes,0,256*1024*1024);
    this.now=now;
    this.entries=new Map();
    this.bytes=0;
  }

  drop(key) {
    const entry=this.entries.get(key);
    if(!entry)return;
    this.entries.delete(key);
    this.bytes-=entry.size;
    if(entry.timer)clearTimeout(entry.timer);
  }

  get(key) {
    const found=this.entries.get(key);
    if(!found)return undefined;
    if(this.now()>=found.until){this.drop(key);return undefined;}
    this.entries.delete(key);
    this.entries.set(key,found);
    return found;
  }

  put(key,value,size) {
    if(!this.ttl||!this.limit||!this.byteLimit||size>this.byteLimit)return;
    const now=this.now();
    for(const [old,entry] of this.entries)if(now>=entry.until)this.drop(old);
    this.drop(key);
    while(this.entries.size>=this.limit||this.bytes+size>this.byteLimit)
      this.drop(this.entries.keys().next().value);
    const entry={value,size,until:now+this.ttl};
    this.entries.set(key,entry);
    this.bytes+=size;
    if(this.now===monotonicNow) {
      // Even when there is no more traffic, discard expired private reports from RAM.
      entry.timer=setTimeout(()=>{if(this.entries.get(key)===entry)this.drop(key);},this.ttl);
      entry.timer.unref();
    }
  }

  clear(){for(const key of this.entries.keys())this.drop(key);}
}

/** In-process, read-only response memo. Call only after the request's authorization check. */
export function makeResponseCache({
  viewTtlMs=2000,maxViewEntries=64,maxViewBytes=512*1024,
  zipTtlMs=120000,maxZipEntries=6,maxZipBytes=48*1024*1024,maxZipPending=4,
  now=monotonicNow,
}={}) {
  if(typeof now!=='function')throw new TypeError('Invalid response cache clock');
  const views=new TtlLru({ttlMs:viewTtlMs,maxEntries:maxViewEntries,maxBytes:maxViewBytes,now});
  const zips=new TtlLru({ttlMs:zipTtlMs,maxEntries:maxZipEntries,maxBytes:maxZipBytes,now});
  const pendingLimit=integer(maxZipPending,1,64);
  const pending=new Map();

  return Object.freeze({
    // Synchronous JSON view, detached from and not able to mutate the provider's originals.
    view(key,build) {
      checkedKey(key);
      const found=views.get(key);
      if(found)return found.value;
      const provided=build();
      if(provided===undefined)return undefined;
      if(typeof provided?.then==='function') {
        void Promise.resolve(provided).catch(()=>{});
        throw new TypeError('Response views must be synchronous');
      }
      const json=JSON.stringify(provided);
      if(json===undefined)throw new TypeError('Response views must be JSON values');
      const value=freezeJson(JSON.parse(json));
      views.put(key,value,Buffer.byteLength(json));
      return value;
    },

    clearViews(){views.clear();},

    // The caller's key must encode the exact selected range and immutable snapshot identity.
    async zip(key,render) {
      checkedKey(key);
      const found=zips.get(key);
      if(found)return copyBytes(found.value);
      let work=pending.get(key);
      if(!work) {
        if(pending.size>=pendingLimit)throw new Error('Too many response renders in progress');
        work=Promise.resolve().then(()=>render()).then(bytes=>{
          if(!(bytes instanceof Uint8Array)||bytes.byteLength===0)
            throw new TypeError('Response renderer must return nonempty bytes');
          const value=copyBytes(bytes);
          zips.put(key,value,value.byteLength);
          return value;
        }).finally(()=>pending.delete(key));
        pending.set(key,work);
      }
      return copyBytes(await work);
    },
  });
}
