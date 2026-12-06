import {bindPassChart} from '../../web/map/pass-chart.js';
import {geodeticSite,groundObserver} from '../../web/map/ground-observer.js';

// Accelerate twilight through a single above-horizon pass. Its sunlit
// observing window peaks well before the target reaches geometric maximum.
export async function probePassChartReference() {
  const site=geodeticSite(0,0),rad=Math.PI/180,range={t0_ms:0,t1_ms:220000};
  const sunTrack={segments:[{...range,sample(t,out) {
    const h=(12-t/2000)*rad;
    out[0]=site.position[0]+1.5e8*Math.sin(h);out[1]=1.5e8*Math.cos(h);
  }}]};
  const target={id:'probe',track:{segments:[range]}};
  const catalog={world:{t0:0,t1:range.t1_ms,sunTrack,earthQuaternion:(t,q)=>q.identity()},
    stateAt(target,t,out) {
      const h=70*(1-((t-120000)/90000)**2)*rad;
      out[0]=site.position[0]+1000*Math.sin(h);out[1]=1000*Math.cos(h);return true;
    }};
  const at=groundObserver(catalog,target,site);
  const panel=document.createElement('section');
  document.body.append(panel);
  try {
    let playhead=0;
    const chart=bindPassChart(panel,()=>({diameterM:3,albedo:.3}),t=>{
      playhead=t;chart.update(catalog,target,site,t);
    });
    const el=attr=>panel.querySelector('['+attr+']');
    async function waitFor(fn) {
      for (let n=0;n<200;n++) {
        if (fn()) return;
        await new Promise(r=>setTimeout(r,10));
      }
      throw Error(el('data-pass').textContent+' / '+el('data-week-status').textContent);
    }
    function snapshot() {
      const geometry=at(playhead,true),canvas=el('data-pass-sky');
      return {playhead,reference:Date.parse(canvas.dataset.skyUtc),sky:el('data-sky-time').textContent,
        summary:el('data-pass').textContent,light:el('data-pass-light').textContent,stars:Number(canvas.dataset.skyStars),
        sun:geometry.sunElevation.toFixed(1)+'°',lit:(geometry.lit*100).toFixed(0)+'%'};
    }
    chart.update(catalog,target,site,0);
    await waitFor(()=>!el('data-week-pass').disabled);
    const jumps={};
    for (const key of ['peak','start','stop','visible']) {
      const btn=el('data-week-jump="'+key+'"');
      if (btn.disabled) throw Error('Unavailable '+key+' in '+el('data-week-status').textContent);
      btn.click();jumps[key]=snapshot();
    }
    const window={start:48000,peak:58000,stop:61000};
    playhead=window.peak;
    chart.showWindow(catalog,target,site,window);
    await waitFor(()=>el('data-pass').textContent.includes('Observing window (gold)'));
    chart.update(catalog,target,site,window.peak+1000);
    return {...jumps,tonight:snapshot()};
  } finally {panel.remove();}
}
