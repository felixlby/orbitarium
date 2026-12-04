import { readFile } from 'node:fs/promises';

export async function brandAssets() {
  const asset=name=>readFile(new URL('../../web/assets/'+name,import.meta.url),'utf8');
  const [svg,template]=await Promise.all([asset('orbitarium.svg'),asset('startup.html')]);
  return {
    favicon:'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64'),
    startup:template.replace('{{MARK}}',()=>svg.trim())
  };
}
