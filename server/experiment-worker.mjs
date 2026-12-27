// A disposable guest VM. User/model code never runs in V8, and there are
// deliberately no module loaders, host callbacks, filesystem or network APIs.
import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'

async function run() {
  const study = typeof workerData === 'object' ? workerData.study : null
  const qjs = await getQuickJS()
  const rt = qjs.newRuntime()
  rt.setMaxStackSize(384 * 1024)
  rt.setMemoryLimit(12 * 1024 * 1024)
  const deadline = Date.now() + 1200
  rt.setInterruptHandler(() => Date.now() > deadline)
  const vm = rt.newContext()
  try {
    const prelude = [
      '"use strict";',
      'const sum = xs=>xs.reduce((a,b)=>a+b,0), mean=xs=>sum(xs)/xs.length, sd=xs=>Math.sqrt(sum(xs.map(x=>(x-mean(xs))**2))/(xs.length-1));',
      'let __lines=[];const __text=v=>typeof v==="string"?v:JSON.stringify(v,(_k,x)=>typeof x==="bigint"?x.toString():typeof x==="number"&&!Number.isFinite(x)?String(x):x);',
      'const print=(...args)=>{if(__lines.length<128)__lines.push(args.map(__text).join(" ").slice(0,6000))};const console={log:print,table:print};',
      'Math.random=(()=>{let x=42;return ()=>((x=(Math.imul(x,1664525)+1013904223)>>>0)/4294967296)})();',
      ...(study
        ? [
            'globalThis.Date=undefined;globalThis.performance=undefined;',
            'const data=JSON.parse(' +
              JSON.stringify(study.input) +
              '),params=JSON.parse(' +
              JSON.stringify(study.parameters) +
              ');',
            'const stats=Object.freeze({mean,sd,median(xs){if(!xs.length)throw Error("empty");const a=[...xs].sort((x,y)=>x-y),m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2},',
            'fit(xs,ys){if(xs.length!==ys.length||xs.length<2)throw Error("paired samples required");const a=mean(xs),b=mean(ys),xx=sum(xs.map(x=>(x-a)**2)),xy=sum(xs.map((x,i)=>(x-a)*(ys[i]-b))),yy=sum(ys.map(y=>(y-b)**2));if(!xx)throw Error("no x variation");return {slope:xy/xx,intercept:b-a*xy/xx,r:yy?xy/Math.sqrt(xx*yy):null}},',
            'histogram(xs,bins){if(!Number.isInteger(bins)||bins<1||bins>100)throw Error("bins 1..100");const a=Math.min(...xs),b=Math.max(...xs),counts=Array(bins).fill(0);for(const x of xs)counts[b===a?0:Math.min(bins-1,Math.floor((x-a)/(b-a)*bins))]++;return {min:a,max:b,counts}}});',
          ]
        : []),
    ].join('\n')
    const script =
      prelude +
      '\ntry {const __result=eval(' +
      JSON.stringify(study ? workerData.code : workerData) +
      '); if(__result!==undefined&&__lines.length===0)print(__result); "ok:"+__lines.join("\\n").slice(0,6000)} catch(e){"error:"+String(e).slice(0,320)}'
    const out = vm.evalCode(script, 'experiment.js', { type: 'global' })
    if (out.error) {
      out.error.dispose()
      return {
        ok: false,
        body: Date.now() >= deadline ? '实验超过 1.2 秒，已停止。' : '实验中止，请缩小数据量或检查语法。',
      }
    }
    const value = out.value.consume(v => vm.getString(v))
    return value.startsWith('ok:') && value.slice(3).trim()
      ? { ok: true, body: value.slice(3, 6003) }
      : {
          ok: false,
          body: value.startsWith('error:')
            ? value.slice(6, 330)
            : '没有输出。可用 console.log 打印实验结果。',
        }
  } finally {
    vm.dispose()
    rt.dispose()
  }
}
run()
  .then(result => parentPort.postMessage(result))
  .catch(() => parentPort.postMessage({ ok: false, body: '实验未完成，请检查表达式或内存用量。' }))
