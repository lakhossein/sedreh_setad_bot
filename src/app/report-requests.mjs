import {selectReport,titleForReport,documentForReport} from '../domain/report-catalog.mjs';
import {snapshotTime} from '../domain/report-range.mjs';
import {nav,refreshRange} from '../ui/menu.mjs';
import {catalogNav} from '../ui/catalog-menu.mjs';

// Report selection and durable enqueueing only; file verification and uploads are worker tasks.
export function makeReportRequests({owner,bale,originals,processAcknowledged,span}) {
  const downloadName='فایل‌های اصلی فینتو | PDF و Excel';
  async function queueExport(updateId,range,alreadyAcknowledged=false){
    let status;
    try {status=originals.request(updateId,range);}
    catch {
      await bale.send(owner,'ثبت دانلود در صف قطعی نشد. خروجی جایگزین ارسال نشد.',refreshRange(range));
      return;
    }
    if(status==='duplicate')return;
    if(status==='full'){
      await bale.send(owner,'صف دانلود پر است. این درخواست ثبت نشد؛ کمی بعد دوباره امتحان کنید.',refreshRange(range));
      return;
    }
    if(status!=='queued')throw new Error('invalid-export-status');
    if(alreadyAcknowledged)return;
    try{
      await bale.send(owner,'درخواست دانلود فایل‌های اصلی فینتو ثبت شد و در صف پردازش است.\nشمارهٔ پیگیری: '+updateId+span(range),nav);
    }catch{/* job is durable; never retry an ambiguous receipt */}
  }
  async function reportRange(updateId,range,{update=false}={}){
    if(!originals){
      await bale.send(owner,'دانلود فایل‌های اصلی فینتو هنوز راه‌اندازی نشده است.',nav);
      return;
    }
    let available=false;
    if(!update)try {available=originals.peek(range);}
    catch {
      await bale.send(owner,'وضعیت فایل‌های اصلی در دسترس نیست. کمی بعد دوباره امتحان کنید.',refreshRange(range));
      return;
    }
    if(!available){
      await queueExport(updateId,range);
      return;
    }
    await processAcknowledged(updateId,'zip',range,async()=>{
      let stored;
      try {stored=typeof originals.cachedAsync==='function'?await originals.cachedAsync(range):originals.cached(range);}
      catch {/* unreadable originals are treated as a cache miss */}
      if(!stored){await queueExport(updateId,range,true);return;}
      const delivered=await bale.archive(owner,stored.bytes,range,downloadName+'\n'+snapshotTime(stored.captured)+'\nشمارهٔ پیگیری: '+updateId);
      if(!Number.isSafeInteger(delivered?.message_id))throw new Error('unconfirmed-delivery');
    });
  }
  async function queueCatalog(updateId,spec,acknowledged=false){
    let status;
    try{status=originals.requestReport(updateId,spec);}
    catch{
      await bale.send(owner,'ثبت درخواست دانلود قطعی نشد. فایل جایگزین ارسال نشد.',catalogNav);return;
    }
    if(status==='duplicate')return;
    if(status==='full'){
      await bale.send(owner,'صف دانلود پر است. این درخواست ثبت نشد؛ کمی بعد دوباره امتحان کنید.',catalogNav);return;
    }
    if(status!=='queued')throw new Error('invalid-catalog-status');
    if(!acknowledged)try{
      await bale.send(owner,titleForReport(spec)+'\nدرخواست ثبت شد و در صف دانلود است.\nشمارهٔ پیگیری: '+updateId,catalogNav);
    }catch{/* the durable request stands, and an ambiguous receipt is never resent */}
  }
  async function reportFromCatalog(updateId,selection,update){
    const spec=selectReport(selection);
    if(!originals){
      await bale.send(owner,'دانلود خروجی اصلی فینتو هنوز فعال نیست.',catalogNav);return;
    }
    let available=false;
    if(!update)try {available=originals.peekReport(spec);}
    catch {
      await bale.send(owner,'وضعیت فایل‌های اصلی در دسترس نیست. کمی بعد دوباره امتحان کنید.',catalogNav);
      return;
    }
    if(!available){
      await queueCatalog(updateId,spec);return;
    }
    await processAcknowledged(updateId,'catalog',spec.range,async()=>{
      let stored;
      try {stored=typeof originals.cachedReportAsync==='function'?await originals.cachedReportAsync(spec):originals.cachedReport(spec);}catch{/* never trust missing or unverified content */}
      if(!stored){await queueCatalog(updateId,spec,true);return;}
      const {name,mime}=documentForReport(spec);
      const caption=titleForReport(spec)+'\n'+snapshotTime(stored.captured)+'\nشمارهٔ پیگیری: '+updateId;
      const delivered=await bale.document(owner,stored.bytes,name,caption,mime);
      if(!Number.isSafeInteger(delivered?.message_id)||delivered.message_id<1)throw new Error('unconfirmed-catalog-delivery');
    });
  }
  return {reportRange,reportFromCatalog};
}
