import { imagerySource } from './imagery-source.js';

// Request the next level when the preview's equatorial texels are wider than a device pixel.
export function refineEarthImagery(view) {
  const {assets, renderer, camera, bodies} = view;
  if (assets.preview || (!assets.earthDetail && !assets.nightDetail) || view.refiningEarth || performance.now() < (view.retryEarthAt || 0)) return;
  if (renderer.capabilities.maxTextureSize < 8192 || (navigator.deviceMemory && navigator.deviceMemory < 4)) return;
  const range = Math.max(camera.near, camera.position.distanceTo(bodies.earth.position) - 1);
  const focalPixels = view.height * renderer.getPixelRatio() * camera.projectionMatrix.elements[5] / 2;
  if (2 * Math.PI * focalPixels / range < Math.min(assets.earth.naturalWidth,assets.night.naturalWidth)) return;

  view.refiningEarth = true;
  replaceTextures(view).finally(() => { view.refiningEarth = false; });
}

async function replaceTextures(view) {
  // Decode/upload one image at a time. A failed request leaves the matching preview visible.
  const {assets} = view;
  for (const [key, detail, channel] of [['earth','earthDetail','map'], ['night','nightDetail','emissiveMap']]) {
    if (!assets[detail]) continue;
    const image = new Image();
    try { image.src = await imagerySource(assets[detail]); await image.decode(); }
    catch { view.retryEarthAt = performance.now() + 60000; continue; }
    assets[key] = image;
    assets[detail] = null;
    // A catalog refresh can replace the globe while the image is downloading.
    const texture = view.bodies.earth.material[channel];
    texture.dispose();
    texture.image = image;
    texture.needsUpdate = true;
    view.projectAgain = view.redraw = true;
  }
}
