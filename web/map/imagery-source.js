// Hosted images follow the running viewer in the HTML stream. Local builds
// already supply data URLs directly. Wait only for the particular asset in use.
export async function imagerySource(source) {
  if (!source.startsWith('#')) return source;
  const id=source.slice(1);
  const value=() => document.getElementById(id)?.getAttribute('data-map-payload');
  const ready=value();
  if (ready != null) return ready;
  if (document.readyState!=='loading') throw new Error('Missing map asset '+id);
  return new Promise((resolve,reject)=>{
    const check=()=>{
      const data=value();
      if (data==null && document.readyState==='loading') return;
      observer.disconnect();
      document.removeEventListener('DOMContentLoaded',check);
      if (data!=null) resolve(data);
      else reject(new Error('Missing map asset '+id));
    };
    const observer=new MutationObserver(check);
    observer.observe(document.body,{childList:true});
    document.addEventListener('DOMContentLoaded',check);
  });
}
