// NASA SSC REST v2. Its location service returns geocentric J2000 positions (km) and UTC sample times.
const base = 'https://sscweb.gsfc.nasa.gov/WS/sscr/2/';
const ns = 'http://sscweb.gsfc.nasa.gov/schema';
const items = (node, tag) => Array.from(node.getElementsByTagNameNS(ns, tag));
const value = (node, tag) => node.getElementsByTagNameNS(ns, tag)[0]?.textContent.trim();
const referenceBodies = new Set('sun mercury venus moon mars jupiter saturn uranus neptune pluto comethalley comet21pgz l1sat'.split(' '));

async function readXml(path) {
  try {
    const r = await fetch(base + path, { headers: { Accept: 'application/xml' }, credentials: 'omit',
      cache: 'no-cache', signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 429 ? ' · request limit reached' : ''));
    const doc = new DOMParser().parseFromString(await r.text(), 'application/xml');
    if (doc.documentElement.namespaceURI !== ns) throw new Error('Unexpected response format');
    return doc;
  } catch (error) {
    throw new Error('SSCWeb: ' + (error.name === 'TimeoutError' ? 'the request timed out.' : error.message));
  }
}

export async function listMissions(start, end) {
  const doc = await readXml('observatories');
  const missions = items(doc, 'Observatory').map(row => ({
    id: value(row, 'Id'), name: value(row, 'Name'), start: Date.parse(value(row, 'StartTime')),
    end: Date.parse(value(row, 'EndTime')), resolution: Number(value(row, 'Resolution')),
  }));
  return missions.filter(m => m.name && /^[a-z0-9_-]+$/i.test(m.id || '') && !referenceBodies.has(m.id)
    && Number.isInteger(m.resolution) && m.resolution > 0 && m.start < end && start < m.end)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Transpose of the IAU 2000 frame-bias matrix (ERFA eraBp00), mean J2000 axes into GCRS axes.
const bias = [
  [0.9999999999999942, 7.078279477857337e-8, -8.056217380986972e-8],
  [-7.078279744199197e-8, 0.9999999999999969, -3.306040883980553e-8],
  [8.056217146976134e-8, 3.306041454222137e-8, 0.9999999999999962],
];

export function positionTrack(id, dates, axes, step, start, end) {
  if (axes.length !== 3 || axes.some(a => a.length !== dates.length)) throw new Error('SSCWeb returned incomplete coordinates.');
  const segments = [];
  let points = [], first = 0, last = -Infinity;
  function finish() {
    const n = points.length;
    if (n >= 2) {
      const rv = new Float64Array(n * 6);
      for (let i = 0; i < n; i++) {
        rv.set(points[i], 6 * i);
        const lo = Math.max(0, i - 1), hi = Math.min(n - 1, i + 1);
        for (let j = 0; j < 3; j++) rv[6*i + 3 + j] = (points[hi][j] - points[lo][j]) / ((hi - lo) * step);
      }
      segments.push({ t0_ms: first, t1_ms: first + (n - 1) * step * 1000, n, step_s: step,
        rv, src: 'sscweb:' + id, quality: 'ssc', join: segments.length ? 'gap' : 'start' });
    }
    points = [];
  }
  for (let i = 0; i < dates.length; i++) {
    const t = Date.parse(dates[i]);
    if (!(t > last)) throw new Error('Invalid or unordered SSCWeb sample times.');
    if (points.length && t - last !== step * 1000) finish();
    last = t;
    if (t < start || t > end) continue;
    const p = axes.map(a => a[i]);
    if (!p.every(x => Number.isFinite(x) && Math.abs(x) < 1e11) || !p.some(x => x !== 0)) {
      finish();
      continue;
    }
    if (!points.length) first = t;
    points.push(bias.map(([x, y, z]) => x*p[0] + y*p[1] + z*p[2]));
  }
  finish();
  if (!segments.length) throw new Error('No continuous SSCWeb samples for ' + id + ' in this scene window.');
  return { center: 'earth', segments, t0_ms: segments[0].t0_ms, t1_ms: segments.at(-1).t1_ms };
}

export async function fetchTrajectory(mission, windowStart, windowEnd) {
  const start = Math.max(windowStart, mission.start), end = Math.min(windowEnd, mission.end);
  if (!(end > start)) throw new Error('This SSCWeb product lies outside the scene window.');
  const factor = Math.max(1, Math.ceil((end - start) / (1000 * mission.resolution * 14000)));
  const stamp = t => new Date(t).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const doc = await readXml(`locations/${encodeURIComponent(mission.id)}/${stamp(start)},${stamp(end)}/geij2000/?resolutionFactor=${factor}`);
  const result = items(doc, 'Result')[0];
  if (!result || !['Success', 'ConditionalSuccess'].includes(value(result, 'StatusCode'))) {
    throw new Error('SSCWeb could not supply this trajectory: ' + (result && value(result, 'StatusSubCode') || 'invalid response'));
  }
  const data = items(result, 'Data')[0], coord = data && items(data, 'Coordinates')[0];
  if (!data) throw new Error('SSCWeb returned no samples for ' + mission.id + ' in this scene window.');
  if (!coord || value(data, 'Id') !== mission.id || value(coord, 'CoordinateSystem') !== 'GeiJ2000') {
    throw new Error('SSCWeb returned an unexpected spacecraft or coordinate system.');
  }
  const dates = items(data, 'Time').map(t => t.textContent.trim());
  const axes = ['X', 'Y', 'Z'].map(tag => items(coord, tag).map(v => Number(v.textContent.trim() || NaN)));
  return { id: mission.id, name: mission.name, retrieved: new Date().toISOString(),
    track: positionTrack(mission.id, dates, axes, mission.resolution * factor, start, end) };
}
