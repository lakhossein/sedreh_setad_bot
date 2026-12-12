export class ServiceError extends Error {
  constructor(service, operation, status) { super(service+' '+operation+' '+status); this.status=status; }
}
async function call(fetcher, url, {service, operation, headers={}, payload, form, timeout=20, method='POST'}) {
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
export class Bale {
  constructor(token, fetcher=fetch) {
    if(!/^\d+:[\w-]+$/.test(token??'')) throw new Error('BALE_TOKEN');
    this.token=token; this.fetcher=fetcher;
  }
  do(operation,payload,form,timeout) {
    return call(this.fetcher,`https://tapi.bale.ai/bot${this.token}/${operation}`,{service:'Bale',operation,payload,form,timeout});
  }
  me(){return this.do('getMe',{});}
  webhook(){return this.do('getWebhookInfo',{});}
  updates(offset){return this.do('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query']},null,35);}
  answer(id,text){return this.do('answerCallbackQuery',{callback_query_id:id,...(text?{text}:{} )});}
  send(owner,text,reply_markup){return this.do('sendMessage',{chat_id:owner,text,reply_markup,protect_content:true});}
  edit(owner,message_id,text,reply_markup){return this.do('editMessageText',{chat_id:owner,message_id,text,reply_markup});}
  photo(owner,data,caption){
    const form=new FormData();
    form.set('chat_id',owner);form.set('protect_content','true');form.set('caption',caption);
    form.set('photo',new Blob([data],{type:'image/png'}),'sedreh-summary.png');
    return this.do('sendPhoto',undefined,form,45);
  }
  document(owner,data,name,caption,mime){
    if(!/^finto-[a-z0-9_-]+\.(?:zip|xlsx)$/.test(name)||
       !['application/zip','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(mime))throw new Error('document-format');
    const form=new FormData();
    form.set('chat_id',owner);form.set('protect_content','true');form.set('caption',caption);
    form.set('document',new Blob([data],{type:mime}),name);
    return this.do('sendDocument',undefined,form,120);
  }
  archive(owner,data,range,source){
    const form=new FormData();
    form.set('chat_id',owner); form.set('protect_content','true');
    form.set('caption',`گزارش ساعات کاری پرسنل فعال | ${range.from} تا ${range.to}${source?'\n'+source:''}`);
    form.set('document',new Blob([data],{type:'application/zip'}),`attendance-${range.from.replaceAll('/','-')}-${range.to.replaceAll('/','-')}.zip`);
    return this.do('sendDocument',undefined,form,120);
  }
}
function rows(resp){
  if(!Array.isArray(resp?.data)||resp.next_page_url||resp.links?.next||
     (Number(resp.meta?.last_page??1)>1)||(Number(resp.last_page??1)>1)||
     Number(resp.total??resp.meta?.total??0)>resp.data.length) throw new Error('unexpected-or-paged-data');
  return resp.data;
}
export class Finto {
  constructor(token,fetcher=fetch) {
    if(!token||/[\r\n]/.test(token)) throw new Error('FINTO_TOKEN');
    this.token=token;this.fetcher=fetcher;
  }
  get(path,params=[],payload) {
    const qs=new URLSearchParams(params).toString();
    const url=`https://attapi.finto.ir/api/v1/custom/${path}${qs?'?'+qs:''}`;
    return call(this.fetcher,url,{method:payload?'POST':'GET',service:'Finto',operation:path.split('/').at(-1),
      headers:{token:this.token,accept:'application/json'},payload,timeout:35});
  }
  async persons(active){ return rows(await this.get('persons',active?[['is_active','1']]:[])); }
  async config(){ const r=await this.get('request-config'); if(!Array.isArray(r)) throw new Error('type-config'); return r; }
  async groups(){return rows(await this.get('groups'));}
  async requests(range,type,groups,persons) {
    if(!persons.length || !groups.length) throw new Error('filters-empty');
    return rows(await this.get('requests',[
      ['from',range.from.replaceAll('/','-')],['to',range.to.replaceAll('/','-')],['status','0'],...(Array.isArray(type)?type:[type]).map(t=>['type[]',t]),
      ...groups.map(g=>['groups[]',g]),...persons.map(p=>['persons[]',p])
    ]));
  }
  async timesheet(range,ids){
    if(!ids.length) throw new Error('no-persons');
    const path=[range.from,range.to].map(x=>x.replaceAll('/','-')).join('/');
    const result=[];
    for(let i=0;i<ids.length;i+=30) result.push(...rows(await this.get(path+'/timesheet',[],{persons:ids.slice(i,i+30)})));
    return result;
  }
}
