import { analyze } from '../analysis.js';
function synth({hz=3, a0=1, a1=1, dur=12, fps=30, noise=0.02, drop=0, pauseAt=null}) {
  const fr=[]; let ph=0;
  for (let i=0;i<dur*fps;i++){ const t=i/fps;
    const a = t<2 ? 0 : a0 + (a1-a0)*(t-2)/(dur-2);
    let h=hz; if (pauseAt && t>pauseAt && t<pauseAt+0.8) h=0;
    if (t>=2) ph += 2*Math.PI*h/fps;
    const r = 0.15 + a*(1-Math.cos(ph))/2 + (Math.random()-0.5)*noise*2;
    fr.push({t, ok: Math.random()>drop, r3:r, r2:r*0.9, cm:r*9, hs:0.15, edge:false, lum:120});
  } return fr; }
const show=(n,r)=>console.log(n, r.quality.grade, r.metrics && {taps:r.metrics.taps, rate:r.metrics.rate.toFixed(2), amp:r.metrics.ampMean.toFixed(2), fade:r.metrics.ampFade.toFixed(0), rCV:r.metrics.rhythmCV.toFixed(0), hes:r.metrics.hesitations, halts:r.metrics.halts}, r.quality.issues.map(i=>i.msg));
show('normal 3Hz', analyze(synth({})));
show('slow 1Hz', analyze(synth({hz:1})));
show('fade 1->0.3', analyze(synth({a1:0.3})));
show('drops 20%', analyze(synth({drop:0.2})));
show('pause', analyze(synth({pauseAt:6})));
show('5Hz 30fps', analyze(synth({hz:5})));
show('noise only', analyze(synth({a0:0,a1:0})));
