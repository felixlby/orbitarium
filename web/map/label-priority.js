import catalog from '../assets/label-missions.json' with {type:'json'};

export const missionNames = {
  station:'Space stations', navigation:'Navigation', astronomy:'Astronomy', communications:'Communications',
  weather:'Weather', earthObservation:'Earth observation', science:'Space science', deepSpace:'Deep-space exploration',
  spaceflight:'Human spaceflight & logistics', technology:'Technology & education', calibration:'Calibration',
  other:'Other missions', unknown:'Unknown purpose', nonPayload:'Non-payload objects',
};
const ranks={station:0,astronomy:1,navigation:2,communications:3,weather:4};
const byNorad=new Map();
for (const [mission,ids] of Object.entries(catalog.missions)) {
  for (const id of ids) byNorad.set(id,mission);
}
// GCAT lists both Queqiao relays under its general deep-space category. CNSA gives their primary communications role.
// https://www.cnsa.gov.cn/n6758823/n6758844/n10518102/n10518147/c10503942/content.html
for (const id of [43470,59276]) byNorad.set(id,'communications');

// Recognize common catalog aliases for new launches and records without catalog numbers.
const families=[
  ['station',/^(?:ISS(?:$|\s*\((?:ZARYA|NAUKA|ZVEZDA)\))|INTERNATIONAL SPACE STATION$|CSS\s*\((?:TIANHE|WENTIAN|MENGTIAN)\)|TIANGONG(?:[- ](?:1|2|SPACE STATION))?$|TIANHE(?:[- ]1)?$|SKYLAB(?: 1)?$|SALYUT[- ]\d|MIR CORE MODULE$)|中国空间站|天和核心舱|问天实验舱|梦天实验舱/i],
  ['astronomy',/\b(?:HUBBLE|HST|JWST|JAMES WEBB|CHANDRA|XMM[- ]NEWTON|EUCLID|GAIA|KEPLER|SPITZER|ASTROSAT|HITOMI|XRISM|AKARI|HISAKI|SPEKTR[- ](?:R|RG)|EINSTEIN PROBE|HUIYAN|HXMT|TESS|CHEOPS|SPACE TELESCOPE)\b|慧眼|爱因斯坦探针/i],
  ['navigation',/\b(?:GPS|NAVSTAR|GLONASS|GLONASS[- ]K|GALILEOSAT|GALILEO[- (]+(?:FOC|IOV|\d)|BEIDOU|BDS[- ]?[23]|COMPASS[- ](?:G|M|I)\d|QZSS|MICHIBIKI|NAVIC|IRNSS|NVS[- ]\d+|EGNOS|WAAS|GAGAN)\b|北斗|准天顶/i],
  ['communications',/\b(?:STARLINK|ONEWEB|IRIDIUM|INTELSAT|INMARSAT|EUTELSAT|ARABSAT|TURKSAT|TELSTAR|GLOBALSTAR|ORBCOMM|ASTRA|O3B|TELESAT|CHINASAT|ZHONGXING|TIANTONG|QIANFAN|SPACESAIL|GUOWANG|SATNET|YAHSAT|AMOS|JCSAT|SUPERBIRD|KOREASAT|EXPRESS[- ]AM|GONETS|YAMAL|INSAT|GSAT|NIGCOMSAT|BRASILSAT|ARSAT|AMAZONIA[- ]KUIPER|KUIPER)\b|千帆|天通|中星/i],
  ['weather',/\b(?:GOES|JPSS|NOAA[- ]?\d+|METOP|METEOSAT|METEOR[- ]M|ELEKTRO[- ]L|ARKTIKA[- ]M|FENGYUN|FY[- ]?[1-5][A-Z]?|HIMAWARI|GEO[- ]KOMPSAT[- ]2A|TIROS|DMSP|SUOMI NPP)\b|风云|ひまわり/i],
];

export function satellitePurpose(target) {
  const id=Number(target.norad), name=target.name || '';
  const objectType=typeof target.obj_type==='string' ? target.obj_type.toLowerCase() : '';
  if (/\b(?:DEB(?:RIS)?|R\/B|ROCKET BODY|FRAGMENT|TANK)\b/i.test(name) ||
      objectType==='rocket_body' || objectType==='debris' ||
      [target.category,target.sat?.category,target.alternate?.sat?.category].some(type=>type==='rocketBody' || type==='debris')) {
    return 'nonPayload';
  }
  const known=byNorad.get(id);
  if (known!==undefined) return known;
  // INSAT includes both meteorological and communications payloads.
  if (/\bINSAT[- ]3D(?:R|S)?\b/i.test(name)) return 'weather';
  if (/^KEPLER[- ]\d+\b/i.test(name)) return 'communications';
  for (const [mission,match] of families) if (match.test(name)) return mission;
  return 'unknown';
}

export function labelPriority(target) {
  return ranks[satellitePurpose(target)] ?? 5;
}
