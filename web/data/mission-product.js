// Older Orbitarium mission adapters stored HTTP Last-Modified as "published".
// Only reinterpret products from those adapters. User-declared publication dates remain intact.
const legacyProviders = new Set(['NASA SSCWeb','NASA SPDF','NASA FDF via ESA SPICE','NASA/STScI MAST',
  'NASA/ESA SOHO','ESA SPICE','NOAA SWPC']);

export function calibrateProduct(p,src,retrieved) {
  if (!p || p.timeSchema===2) return p;
  const legacy=typeof src==='string' && legacyProviders.has(src.replace(/^mission:/,''));
  return {...p,timeSchema:2,publishedUtc:legacy?null:p.publishedUtc,fileModifiedUtc:legacy?p.publishedUtc:null,
    observationCutoffUtc:null,coverageStartUtc:null,coverageEndUtc:p.predictionThroughUtc || p.reconstructedThroughUtc || null,
    retrievedUtc:retrieved || null};
}

export const productFields=[
  ['Mission publication','publishedUtc'],['File modification','fileModifiedUtc'],['Observation data cutoff','observationCutoffUtc'],
  ['Product coverage begins','coverageStartUtc'],['Product coverage ends','coverageEndUtc'],
  ['Reconstructed through','reconstructedThroughUtc'],['Prediction through','predictionThroughUtc'],['Local retrieval','retrievedUtc'],
];

export function productTimeText(value) {
  const ms=Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : 'Not reported（未公布）';
}
