import {request} from 'node:http';

// On the Muse host, provider tokens live in the Secure Vault and reach a
// request only as an `hsurr:` surrogate that the egress proxy swaps for the
// real credential on approved hosts. When BALE_TOKEN / FINTO_TOKEN are set in
// the environment (the documented standalone deployment) they win and no
// surrogate is fetched.
export const SURROGATE_CONNECTORS=Object.freeze({
  BALE_TOKEN:'custom.bale-sedreh-setad',
  FINTO_TOKEN:'custom.finto',
});

export function fetchSurrogate(name,{
  socketPath=process.env.JARVIS_AUTHD_SOCK||'/run/hatch/auth/authd.sock',timeoutMs=5000,
}={}) {
  return new Promise((resolve,reject)=>{
    const body=JSON.stringify({name});
    const req=request({
      socketPath,path:'/v1/credentials/surrogate',method:'POST',
      headers:{host:'authd.local','content-type':'application/json',
        'content-length':Buffer.byteLength(body),connection:'close'},
      timeout:timeoutMs,
    },res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>{
        try{
          if(res.statusCode!==200)throw new Error('authd-status');
          const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const entry=(payload.credentials??[]).find(e=>e?.name==='access_token');
          const surrogate=String(entry?.surrogate??'').trim();
          if(!/^hsurr:[A-Za-z0-9_-]+$/.test(surrogate))throw new Error('authd-surrogate');
          resolve(surrogate);
        }catch(e){reject(e);}
      });
    });
    req.on('timeout',()=>req.destroy(new Error('authd-timeout')));
    req.on('error',reject);
    req.end(body);
  });
}

// Returns a copy of env with any missing token filled from its Secure Vault
// surrogate. `need` limits which tokens are resolved (pairing needs only Bale).
export async function resolveTokens(env=process.env,{
  need=['BALE_TOKEN','FINTO_TOKEN'],fetch=fetchSurrogate,
}={}) {
  const resolved={...env};
  for(const key of need){
    if(resolved[key])continue;
    const connector=SURROGATE_CONNECTORS[key];
    if(!connector)throw new Error('unknown-token:'+key);
    resolved[key]=await fetch(connector);
  }
  return resolved;
}
