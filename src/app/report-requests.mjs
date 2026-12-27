import {selectReport,titleForReport,documentForReport} from '../domain/report-catalog.mjs';
import {snapshotTime} from '../domain/report-range.mjs';
import {nav,refreshRange} from '../ui/menu.mjs';
import {catalogNav} from '../ui/catalog-menu.mjs';
import {sendBatch,verifyBatch} from './report-batch-delivery.mjs';
import {heading,sections} from '../domain/format.mjs';

// Report selection and durable enqueueing only; file verification and uploads are worker tasks.
export function makeReportRequests({owner,bale,originals,processAcknowledged,span}) {
  const downloadName=heading('فایل‌های اصلی فینتو | PDF و Excel');
  async function queueExport(updateId,range,alreadyAcknowledged=false,reuse=false){
    let status;
    try {status=originals.request(updateId,range,reuse?{reuse}:undefined);}
    catch {
      await bale.send(owner,'ثبت دانلود در صف قطعی نشد. خروجی جایگزین ارسال نشد.',refreshRange(range));
      return;
    }
    if(status==='duplicate')return;
    if(status!=='queued')throw new Error('invalid-export-status');
    if(alreadyAcknowledged)return;
    try{
      await bale.send(owner,sections(heading('درخواست دانلود فایل‌های اصلی فینتو ثبت شد و در صف پردازش است.'),
        'شمارهٔ پیگیری: '+updateId+span(range)),nav);
    }catch{/* job is durable; never retry an ambiguous receipt */}
  }
  async function useDurableCache(updateId,kind,range,navMarkup,reserve,read,send){
    if(typeof originals.claimSaved!=='function')return false;
    let status;
    try{status=reserve();}
    catch {
      await bale.send(owner,'ثبت درخواست دانلود قطعی نشد. فایل جایگزین ارسال نشد.',navMarkup);
      return true;
    }
    if(status==='duplicate')return true;
    if(status!=='queued')throw new Error('invalid-cache-queue-status');
    await processAcknowledged(updateId,kind,range,async()=>{
      if(!originals.claimSaved(updateId))return; // Durable row remains for the external worker.
      let entry;
      try{entry=await read();}catch{/* unreadable cache is not a valid export */}
      if(!entry){originals.requeueFresh(updateId);return;}
      originals.mark(updateId,'claimed','prepared');
      originals.mark(updateId,'prepared','sending');
      try{
        await send(entry);
        originals.mark(updateId,'sending','sent');
      }catch(e){originals.mark(updateId,'sending','uncertain');throw e;}
    },{durable:true});
    return true;
  }
  async function reportRange(updateId,range,{update=false}={}){
    if(!originals){
      await bale.send(owner,'دانلود فایل‌های اصلی فینتو هنوز راه‌اندازی نشده است.',nav);
      return;
    }
    let available=false;
    if(!update)try {available=originals.hasCachedBatch?.(range)||originals.peek(range);}
    catch {
      await bale.send(owner,'وضعیت فایل‌های اصلی در دسترس نیست. کمی بعد دوباره امتحان کنید.',refreshRange(range));
      return;
    }
    if(!available){
      await queueExport(updateId,range);
      return;
    }
    const read=async()=> {
      const batch=originals.cachedBatch?.(range);
      if(batch&&await verifyBatch(batch,originals.batches))return {batch};
      const stored=typeof originals.cachedAsync==='function'?await originals.cachedAsync(range):originals.cached(range);
      return stored?{stored}:null;
    };
    const send=async({batch,stored})=>{
      if(batch){await sendBatch({batch,storage:originals.batches,bale,owner,id:updateId,title:downloadName,alreadyVerified:true});return;}
      const delivered=await bale.archive(owner,stored.bytes,range,
        sections(downloadName,snapshotTime(stored.captured)+'\nشمارهٔ پیگیری: '+updateId));
      if(!Number.isSafeInteger(delivered?.message_id)||delivered.message_id<1)throw new Error('unconfirmed-delivery');
    };
    if(await useDurableCache(updateId,'zip',range,refreshRange(range),()=>originals.request(updateId,range,{reuse:true}),read,send))return;
    await processAcknowledged(updateId,'zip',range,async()=>{
      let entry;
      try{entry=await read();}catch{}
      if(!entry){await queueExport(updateId,range,true);return;}
      await send(entry);
    },{defer:()=>queueExport(updateId,range,false,true)});
  }
  async function queueCatalog(updateId,spec,acknowledged=false,reuse=false){
    let status;
    try{status=originals.requestReport(updateId,spec,reuse?{reuse}:undefined);}
    catch{
      await bale.send(owner,'ثبت درخواست دانلود قطعی نشد. فایل جایگزین ارسال نشد.',catalogNav);return;
    }
    if(status==='duplicate')return;
    if(status!=='queued')throw new Error('invalid-catalog-status');
    if(!acknowledged)try{
      await bale.send(owner,sections(titleForReport(spec),'درخواست ثبت شد و در صف دانلود است.\nشمارهٔ پیگیری: '+updateId),catalogNav);
    }catch{/* the durable request stands, and an ambiguous receipt is never resent */}
  }
  async function reportFromCatalog(updateId,selection,update){
    const spec=selectReport(selection);
    if(!originals){
      await bale.send(owner,'دانلود خروجی اصلی فینتو هنوز فعال نیست.',catalogNav);return;
    }
    let available=false;
    if(!update)try {available=originals.hasCachedReportBatch?.(spec)||originals.peekReport(spec);}
    catch {
      await bale.send(owner,'وضعیت فایل‌های اصلی در دسترس نیست. کمی بعد دوباره امتحان کنید.',catalogNav);
      return;
    }
    if(!available){
      await queueCatalog(updateId,spec);return;
    }
    const read=async()=> {
      const batch=originals.cachedReportBatch?.(spec);
      if(batch&&await verifyBatch(batch,originals.batches))return {batch};
      const stored=typeof originals.cachedReportAsync==='function'?await originals.cachedReportAsync(spec):originals.cachedReport(spec);
      return stored?{stored}:null;
    };
    const send=async({batch,stored})=>{
      if(batch){await sendBatch({batch,storage:originals.batches,bale,owner,id:updateId,title:titleForReport(spec),alreadyVerified:true});return;}
      const {name,mime}=documentForReport(spec);
      const caption=sections(titleForReport(spec),snapshotTime(stored.captured)+'\nشمارهٔ پیگیری: '+updateId);
      const delivered=await bale.document(owner,stored.bytes,name,caption,mime);
      if(!Number.isSafeInteger(delivered?.message_id)||delivered.message_id<1)throw new Error('unconfirmed-catalog-delivery');
    };
    if(await useDurableCache(updateId,'catalog',spec.range,catalogNav,()=>originals.requestReport(updateId,spec,{reuse:true}),read,send))return;
    await processAcknowledged(updateId,'catalog',spec.range,async()=>{
      let entry;
      try{entry=await read();}catch{}
      if(!entry){await queueCatalog(updateId,spec,true);return;}
      await send(entry);
    },{defer:()=>queueCatalog(updateId,spec,false,true)});
  }
  return {reportRange,reportFromCatalog};
}
