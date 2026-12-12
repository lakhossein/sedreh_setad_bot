import {call} from '../http/json-request.mjs';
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
