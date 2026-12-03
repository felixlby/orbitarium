import {openStaticCatalog} from '../data/live-catalog.js';

// Begin revalidating the orbit catalogs while the browser downloads the renderer and textures.
openStaticCatalog(JSON.parse(document.getElementById('live-data').textContent)).catch(()=>{});
import('./main.js').catch(error=>{
  document.getElementById('status').textContent='Could not load the map renderer. '+error.message;
});
