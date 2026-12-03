export const defaultVisibility = Object.freeze({ mode:'physical', showTleLabels: true, markerSizePx: 2, bodyScale:1, haloSize:4, haloBrightness:1,
  maxLabels:'auto', minLabelSignal:0, labelSort:'notability' });

export function needsLabelSignal(settings) {
  return settings.maxLabels !== 0 && (settings.minLabelSignal > 0 || settings.labelSort === 'brightness');
}

export function changeVisibility(current, settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.keys(settings).some(key => key!=='brightness' && !Object.hasOwn(defaultVisibility, key))) {
    throw new TypeError('Unknown satellite visibility setting.');
  }
  const next = { ...current, ...settings };
  // Drop the retired body exposure from older configurations and saved preferences.
  delete next.brightness;
  if (!['marker','physical'].includes(next.mode)) throw new RangeError('Expected marker or physical display mode.');
  if (typeof next.showTleLabels !== 'boolean') {
    throw new TypeError('Expected a boolean for showTleLabels.');
  }
  if (!Number.isFinite(next.markerSizePx) || next.markerSizePx <= 0 || next.markerSizePx > 32)
    throw new RangeError('Expected a marker diameter greater than 0 and at most 32 CSS pixels.');
  if (!Number.isFinite(next.bodyScale) || next.bodyScale<0.1 || next.bodyScale>100)
    throw new RangeError('Expected satellite body scale between 0.1 and 100.');
  if (!Number.isFinite(next.haloBrightness) || next.haloBrightness < 0 || next.haloBrightness > 64)
    throw new RangeError('Expected halo brightness between 0 and 64.');
  if (!Number.isFinite(next.haloSize) || next.haloSize<0 || next.haloSize>128)
    throw new RangeError('Expected a halo size between 0 and 128 body radii.');
  if (next.maxLabels!=='auto' && next.maxLabels!==null && (!Number.isSafeInteger(next.maxLabels) || next.maxLabels<0))
    throw new RangeError('Expected auto, null or a nonnegative integer label limit.');
  if (!Number.isFinite(next.minLabelSignal) || next.minLabelSignal<0 || next.minLabelSignal>1)
    throw new RangeError('Expected a label signal threshold between 0 and 1.');
  if (!['brightness','notability','updated'].includes(next.labelSort))
    throw new RangeError('Expected brightness, notability or updated label order.');
  return Object.freeze(next);
}
