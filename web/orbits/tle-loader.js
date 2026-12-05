import { twoline2satrec } from 'satellite.js';
const alphabet = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

// The international designator contains the launch year but no month or day.
const firstLaunchMs = Date.UTC(1957,9,4,19,28,34);
export function earliestTleTime(line1) {
  const launch = line1.slice(9,14);
  if (!/^\d{5}$/.test(launch) || launch.endsWith('000')) return firstLaunchMs;
  const year = Number(launch.slice(0,2));
  return Math.max(firstLaunchMs,Date.UTC(year < 57 ? 2000+year : 1900+year,0,1));
}

export function readTle(line1, line2, rawName) {
  if (typeof line1 !== 'string' || typeof line2 !== 'string')
    throw new Error('Each record needs tle1 and tle2 strings');
  const id = line1.slice(2, 7);
  if (!/^1 /.test(line1) || !/^2 /.test(line2) || !/^[\dA-HJ-NP-Z]\d{4}$/.test(id.trimStart().padStart(5,'0')) || line2.slice(2, 7) !== id)
    throw new Error('Mismatched TLE line numbers or catalog IDs');
  for (const line of [line1, line2]) {
    if (line.length !== 69 || !/\d/.test(line[68])) throw new Error('Invalid TLE length or checksum digit for ' + id);
    const sum = [...line.slice(0, 68)].reduce((a,c) => a + (c === '-' ? 1 : Number(c) || 0), 0);
    if (sum % 10 !== Number(line[68])) throw new Error('TLE checksum mismatch for ' + id);
  }
  const epochDay=Number(line1.slice(20,32));
  const angles=[line2.slice(8,16),line2.slice(17,25),line2.slice(34,42),line2.slice(43,51)];
  if (!/^\d{2}$/.test(line1.slice(18,20)) || !(epochDay >= 1 && epochDay < 367) ||
      !angles.every(x=>x.trim() && Number.isFinite(Number(x))) || Number(angles[0])<0 || Number(angles[0])>180 ||
      !/^\d{7}$/.test(line2.slice(26,33)) || !(Number(line2.slice(52,63))>0)) throw new Error('Invalid orbital elements for '+id);
  const sat = twoline2satrec(line1, line2);
  if (![sat.jdsatepoch, sat.no, sat.ecco, sat.inclo].every(Number.isFinite)) throw new Error('Invalid TLE for ' + id);
  const norm = id.trimStart().padStart(5,'0');
  const catalogId = String(alphabet.indexOf(norm[0]) * 10000 + Number(norm.slice(1)));
  return {satrec: sat, catalogId, tle1: line1, tle2: line2, earliestMs:earliestTleTime(line1),
    periodMinutes: 1440 / Number(line2.slice(52, 63)), name: String(rawName ?? '').trim() || 'NORAD ' + catalogId};
}

export function elementCategory(row, name) {
  const type = String(row.type ?? row.OBJECT_TYPE ?? '').toUpperCase();
  if (type === '1' || type === 'PAYLOAD')
    return ['+', 'P', 'B', 'S', 'X'].includes(row.status ?? row.OPS_STATUS_CODE) ? 'payload' : 'inactivePayload';
  if (type === '2' || type === 'ROCKET BODY' || /\bR\/B\b/i.test(name)) return 'rocketBody';
  if (type === '3' || type === 'DEBRIS' || /\b(DEB|DEBRIS)\b/i.test(name)) return 'debris';
  return 'unknown';
}

// A dated orbit and its display metadata may come from different files (2LE has no name).
export function mergeRecord(records, sat) {
  const old = records.get(sat.catalogId);
  if (old && sat.satrec.jdsatepoch <= old.satrec.jdsatepoch) return false;
  if (old && sat.name === 'NORAD ' + sat.catalogId) sat.name = old.name;
  if (old && sat.category === 'unknown') sat.category = old.category;
  records.set(sat.catalogId, sat);
  return true;
}

function* parseBatches(text) {
  const value = text.trim(), records = new Map();
  if (!value) throw new Error('Empty catalog');
  if (/^<(?:!doctype\s+html|html)\b/i.test(value)) throw new Error('Expected a TLE catalog but received HTML');
  let invalid = 0, duplicates = 0, firstInvalid = '';
  function reject(location, reason) {
    invalid++;
    if (!firstInvalid) firstInvalid = location + ' · ' + reason;
  }
  function add(line1, line2, name, location, row = {}) {
    try {
      const sat = readTle(line1, line2, name);
      const apogeeKm = sat.satrec.alta * 6378.135;
      if (!Number.isFinite(apogeeKm) || sat.satrec.error) throw new Error('SGP4 initialization failed for ' + sat.catalogId);
      sat.low = apogeeKm > 0 && apogeeKm <= 2000;
      sat.synchronous = Math.abs(sat.periodMinutes / 1436.07 - 1) <= 0.02;
      sat.inclination = sat.satrec.inclo * 180 / Math.PI;
      sat.polar = Math.abs(sat.inclination - 90) <= 10;
      sat.category = elementCategory(row, sat.name);
      if (records.has(sat.catalogId)) duplicates++;
      mergeRecord(records, sat);
    } catch (error) { reject(location, error.message); }
  }
  if (value.startsWith('[') || value.startsWith('{')) {
    let rows;
    try { rows = JSON.parse(value); }
    catch (error) { throw new Error('Invalid JSON · ' + error.message); }
    if (!Array.isArray(rows)) throw new Error('Expected a KeepTrack JSON array');
    for (const [i, r] of rows.entries()) {
      if (i%256===0) yield i/rows.length;
      add(r?.tle1 ?? r?.TLE_LINE1, r?.tle2 ?? r?.TLE_LINE2, r?.name ?? r?.OBJECT_NAME, 'Record ' + (i + 1), r);
    }
  } else {
    const lines = text.split(/\r?\n/).map((s, i) => ({line: s.trim(), number: i + 1}))
      .filter(({line}) => line && !line.startsWith('#'));
    let name = '', nextBatch = 0;
    for (let i = 0; i < lines.length; i++) {
      if (i>=nextBatch) { yield i/lines.length; nextBatch=i+512; }
      const {line, number} = lines[i], location = 'Line ' + number;
      if (line.startsWith('1 ')) {
        if (lines[i + 1]?.line.startsWith('2 ')) add(line, lines[++i].line, name, location);
        else reject(location, 'Missing TLE line 2');
        name = '';
      } else if (line.startsWith('2 ')) { reject(location, 'Missing TLE line 1'); name = ''; }
      else name = line.replace(/^0 +/, '');
    }
  }
  if (!records.size) throw new Error(firstInvalid || 'No satellite records found');
  return {satellites: [...records.values()], invalid, duplicates, firstInvalid};
}

export function parseTLE(text) {
  const batches=parseBatches(text);
  let step;
  do { step=batches.next(); } while (!step.done);
  return step.value;
}

export async function parseTLEWithProgress(text,onProgress) {
  if (!onProgress) return parseTLE(text);
  const batches=parseBatches(text);
  let lastUpdate=-Infinity;
  let step;
  while (!(step=batches.next()).done) {
    if (performance.now()-lastUpdate<24) continue;
    onProgress(step.value);
    await new Promise(resolve=>setTimeout(resolve,0));
    lastUpdate=performance.now();
  }
  onProgress(1);
  return step.value;
}

export async function loadTLEFromURL(url,onProgress) {
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(120000) }); }
  catch (e) { throw new Error(e.name === 'TimeoutError' ? 'The catalog request timed out.' : 'Could not reach the catalog. Check the connection or cross-origin restrictions.'); }
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return parseTLEWithProgress(await response.text(),onProgress);
}

export const TLE_SOURCES = {
  'active': {
    name: 'Active satellites',
    url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle',
  },
  'stations': {
    name: 'Space stations',
    url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle',
  },
  'starlink': {
    name: 'Starlink',
    url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle',
  },
  'oneweb': {
    name: 'OneWeb',
    url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=oneweb&FORMAT=tle',
  },
};
