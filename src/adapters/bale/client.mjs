import {call} from '../http/json-request.mjs';
export class Bale {
  constructor(token, fetcher=fetch) {
    if(!/^(?:\d+:[\w-]+|hsurr:[A-Za-z0-9_-]+)$/.test(token??'')) throw new Error('BALE_TOKEN');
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
