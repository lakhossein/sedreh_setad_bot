export class ServiceError extends Error {
  constructor(service, operation, status) { super(service+' '+operation+' '+status); this.status=status; }
}
export async function call(fetcher, url, {service, operation, headers={}, payload, form, timeout=20, method='POST'}) {
  try {
    const response=await fetcher(url,{method,headers:{...headers,...(payload&&!form?{'content-type':'application/json'}:{})},
      body:form??(payload?JSON.stringify(payload):undefined), redirect:'error', signal:AbortSignal.timeout(timeout*1000)});
    if(!response.ok) throw new ServiceError(service,operation,response.status);
    const data=await response.json();
    if(service==='Bale') {
      if(data.ok!==true) throw new ServiceError(service,operation,'not-confirmed');
      return data.result;
    }
    return data;
  } catch(e) {
    if(e instanceof ServiceError) throw e;
    throw new ServiceError(service,operation,'unavailable');
  }
}
