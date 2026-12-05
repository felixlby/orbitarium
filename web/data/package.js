import { unzipSync, strFromU8 } from 'fflate';
import { decode, decodeTrack } from '../loader.js';
import { readTle } from '../orbits/tle-loader.js';
import legacyElementOrigins from '../assets/legacy-element-origins.json' with {type:'json'};

const sources = new Set(['catalog', 'keeptrack', 'horizons', 'sscweb', 'request', 'mission']);
const limit = 192 * 1024 * 1024;

// Two legacy TLE members were matched line-for-line against the published KeepTrack
// snapshot and the origin-tagged local CelesTrak records. Identify their exact bytes.
export function elementOrigin(ref, manifest) {
  if (typeof ref.origin==='string' && ref.origin) return ref.origin;
  const known=legacyElementOrigins[manifest.files?.[ref.file]?.sha256];
  return known?.overrides?.[ref.key] ?? known?.default;
}

export function checkedTrack(raw, label, retrievedUtc) {
  if (!['f32','f64'].includes(raw?.dtype) || !['earth','moon'].includes(raw.center) || !raw.segments?.length)
    throw new Error('Invalid trajectory header: ' + label);
  const track = decodeTrack(raw,retrievedUtc);
  let previous = -Infinity;
  for (const seg of track.segments) {
    if (!Number.isInteger(seg.n) || seg.n < 2 || !(seg.step_s > 0) || !Number.isFinite(seg.t0_ms + seg.t1_ms)
      || seg.t0_ms < previous - 1 || !seg.rv.every(Number.isFinite)) throw new Error('Invalid trajectory samples: ' + label);
    previous = seg.t1_ms;
  }
  return track;
}

const missionPriority = { final: 3, reconstructed: 3, operational: 2, prediction: 1 };
function preferred(incoming, current) {
  const rank = (missionPriority[incoming.product?.kind] || 0) - (missionPriority[current.product?.kind] || 0);
  if (rank) return rank > 0;
  const versionTime = p => Date.parse(p?.publishedUtc || p?.fileModifiedUtc || p?.retrievedUtc);
  const number = value => Number.isFinite(value) ? value : -Infinity;
  const left=number(versionTime(incoming.product)), right=number(versionTime(current.product));
  if (left!==right) return left>right;
  return number(Date.parse(incoming.product?.retrievedUtc)) >= number(Date.parse(current.product?.retrievedUtc));
}

// A clipped interval still interpolates on its original sample grid.
function without(segment, winner) {
  const {t0_ms:start,t1_ms:end} = winner;
  if (segment.t1_ms < start || segment.t0_ms > end ||
      (segment.t1_ms === start && (segment.openEnd || winner.openStart)) ||
      (segment.t0_ms === end && (segment.openStart || winner.openEnd))) return [segment];
  const pieces = [];
  if (segment.t0_ms < start) pieces.push({...segment,t1_ms:start,openEnd:!winner.openStart});
  if (segment.t1_ms > end) pieces.push({...segment,t0_ms:end,openStart:!winner.openEnd,gridStart:segment.gridStart ?? segment.t0_ms});
  return pieces;
}

export function mergeTracks(previous, incoming) {
  if (!previous) return incoming;
  let retained = previous.segments.map(s => ({...s, center:s.center ?? previous.center}));
  let added = [];
  for (const segment of incoming.segments) {
    let candidates = [{...segment,center:segment.center ?? incoming.center}];
    for (const old of retained) {
      if (!preferred(segment,old)) candidates = candidates.flatMap(piece => without(piece,old));
    }
    for (const candidate of candidates) retained = retained.flatMap(old => without(old,candidate));
    added = added.concat(candidates);
  }
  const segments = retained.concat(added).sort((a,b) => a.t0_ms - b.t0_ms);
  return {...incoming, segments, t0_ms:segments[0].t0_ms, t1_ms:segments.at(-1).t1_ms};
}

export function validateContext(core,catalog,manifest) {
  if (!core || !Array.isArray(catalog?.targets)) throw new Error('Missing orbit catalog or Earth–Moon context.');
  if (core.meta?.frame !== manifest.frame || core.meta.units?.pos !== manifest.position || core.meta.units?.vel !== manifest.velocity ||
    !Array.isArray(catalog.regimes) || catalog.regimes.some(r => !r?.key || !/^#[a-f0-9]{6}$/i.test(r.color)))
    throw new Error('Invalid context or regime metadata.');
  const start = Date.parse(core.meta.window.start_utc), stop = Date.parse(core.meta.window.stop_utc), now = Date.parse(core.meta.now_utc);
  if (!(start < stop && start <= now && now <= stop && start === Date.parse(manifest.window.start_utc)
    && stop === Date.parse(manifest.window.stop_utc))) throw new Error('Inconsistent package time window.');
  for (const body of ['sun','moon']) {
    const track = checkedTrack(core[body].track, body);
    if (track.center !== 'earth' || track.t0_ms > start || track.t1_ms < stop ||
        track.segments.some((s,i,a) => i && s.t0_ms > a[i-1].t1_ms + 1)) throw new Error('Incomplete ' + body + ' ephemeris.');
  }
  const q = core.earth.quat, rotations = decode(q.xyzw,'f64');
  if (!Number.isInteger(q.n) || q.n < 2 || !(q.step_s > 0 && q.t0_ms <= start && q.t0_ms + (q.n-1)*q.step_s*1000 >= stop)
    || rotations.length !== q.n*4 || !rotations.every(Number.isFinite)) throw new Error('Invalid Earth orientation.');
}

export async function readPackage(input) {
  if (input.byteLength > limit) throw new Error('Package exceeds the size limit.');
  let total = 0;
  const names = new Set();
  const files = unzipSync(new Uint8Array(input), { filter(entry) {
    total += entry.originalSize;
    if (!/^[a-zA-Z0-9_-]+\.json$/.test(entry.name) || names.has(entry.name) || total > limit || names.size > 512)
      throw new Error('Invalid package member: ' + entry.name);
    names.add(entry.name);
    return true;
  } });
  function json(name) {
    if (!Object.hasOwn(files, name)) throw new Error('Missing package member: ' + name);
    try { return JSON.parse(strFromU8(files[name])); } catch { throw new Error('Invalid JSON in ' + name); }
  }
  const manifest = json('manifest.json');
  if (manifest.schema !== 'orbitarium/1') throw new Error('Unsupported package version: ' + manifest.schema);
  if (manifest.frame !== 'ICRF' || manifest.time !== 'UTC' || manifest.position !== 'km' || manifest.velocity !== 'km/s')
    throw new Error('Unsupported frame, time scale or units.');
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) throw new Error('Invalid package file manifest.');
  const contents = new Map();
  for (const [name, expected] of Object.entries(manifest.files)) {
    const data = files[name];
    if (!data || !expected || data.length !== expected.bytes) throw new Error('Missing or incomplete file: ' + name);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (Array.from(hash, x => x.toString(16).padStart(2,'0')).join('') !== expected.sha256) throw new Error('Checksum mismatch: ' + name);
    contents.set(name, json(name));
  }
  if (contents.size + 1 !== names.size) throw new Error('Unlisted file in package.');
  const core = contents.get('context.json'), catalog = contents.get('catalog.json');
  validateContext(core,catalog,manifest);
  const ids = new Set();
  function orbit(ref, row) {
    const member = contents.get(ref.file);
    if (!member || !Object.hasOwn(member, ref.key)) throw new Error('Missing orbit for ' + row.id);
    const value = member[ref.key];
    if (ref.kind === 'samples') return { track: checkedTrack(value,row.id,ref.retrievedUtc || (ref===row.orbit ? row.retrieved : null)) };
    if (ref.kind !== 'tle' || !Array.isArray(value) || value.length !== 2) throw new Error('Invalid orbit type for ' + row.id);
    const sat = readTle(value[0], value[1], row.name);
    sat.origin=elementOrigin(ref,manifest);
    if (sat.satrec.error || String(row.norad) !== sat.catalogId) throw new Error('Invalid TLE identity: ' + row.id);
    return { sat };
  }
  const targets = catalog.targets.map(row => {
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id) || typeof row.name !== 'string' || !row.name || !sources.has(row.source))
      throw new Error('Invalid or duplicate target: ' + row.id);
    ids.add(row.id);
    const main = row.orbit && orbit(row.orbit, row);
    if (row.priorSampleOrbits) {
      if (!main?.track || !Array.isArray(row.priorSampleOrbits) || row.priorSampleOrbits.some(ref => ref?.kind !== 'samples'))
        throw new Error('Invalid prior trajectory references: ' + row.id);
      const previous = row.priorSampleOrbits.reduce((old,ref) => mergeTracks(old,orbit(ref,row).track), null);
      main.track = mergeTracks(previous,main.track);
    }
    return { ...row, ...main, ...(row.alternateTle && { alternate: orbit(row.alternateTle, row) }) };
  });
  return { manifest, core, regimes: catalog.regimes, targets };
}
