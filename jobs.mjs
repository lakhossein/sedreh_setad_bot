export class BackgroundJobs {
 constructor({parallel=1,capacity=8}={}) {
   if(!Number.isSafeInteger(parallel)||!Number.isSafeInteger(capacity)||parallel<1||capacity<parallel)throw new Error('invalid worker limit');
   this.parallel=parallel;this.capacity=capacity;this.running=0;this.waiting=[];
 }
 offer(run){
   if(typeof run!=='function'||this.running+this.waiting.length>=this.capacity)return null;
   const queued=this.running+this.waiting.length>=this.parallel;
   let begin,finish;
   const ready=new Promise(r=>{begin=r;}),done=new Promise(r=>{finish=r;});
   this.waiting.push({ready,run,finish});
   queueMicrotask(()=>this.drain());
   return {queued,begin,done};
 }
 drain(){
  while(this.running<this.parallel&&this.waiting.length){
    const job=this.waiting.shift();this.running++;
    void job.ready.then(job.run).then(()=>job.finish(true),()=>job.finish(false)).finally(()=>{
      this.running--;this.drain();
    });
  }
 }
}
