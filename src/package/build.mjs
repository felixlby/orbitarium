import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { parseTLE } from '../../web/orbits/tle-loader.js';
import { readPackage } from '../../web/data/package.js';
import { overlayOrbit } from './sources.mjs';

async function sidecar(path, key) {
  const text = (await readFile(path, 'utf8')).trim();
  const match = /^CLE\.register\("([^"]+)",\s*([\s\S]*)\);?$/.exec(text);
  if (!match || match[1] !== key) throw new Error('Invalid data sidecar: ' + path);
  return JSON.parse(match[2]);
}

// Overlays use the same stable target ID as the packaged catalog. A replacement wins only inside this edition.
export async function buildPackage({ data, tle, overlays = [], out }) {
  const catalog = await sidecar(resolve(data, 'catalog.js'), 'catalog');
  const core = await sidecar(resolve(data, 'core.js'), 'core');
  const targets = new Map(catalog.targets.map(t => [t.id, {
    id: t.id, name: t.label || t.name, norad: t.norad, horizons_id: t.horizons_id,
    regime: t.regime, source: 'catalog', orbit: null, trail: t.trail,
  }]));
  const members = {}, files = {};
  function add(path, value) {
    const raw = strToU8(JSON.stringify(value));
    members[path] = raw;
    files[path] = { bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
  }
  const { frame, units, window, built_utc, now_utc, mu } = core.meta;
  if (frame !== 'ICRF' || units?.pos !== 'km' || units?.vel !== 'km/s') throw new Error('Unsupported context coordinates.');
  add('context.json', { ...core, meta: { frame, units, window, built_utc, now_utc, mu } });
  for (const key of catalog.chunks) {
    if (!/^targets-[\w-]+$/.test(key)) throw new Error('Invalid catalog chunk');
    const chunk = await sidecar(resolve(data, key + '.js'), key);
    const tracks = {};
    for (const [id, payload] of Object.entries(chunk.targets)) {
      if (!payload.track || !targets.has(id)) continue;
      targets.get(id).orbit = { kind: 'samples', file: key + '.json', key: id };
      tracks[id] = payload.track;
    }
    add(key + '.json', tracks);
  }
  if (tle) {
    const raw = tle.endsWith('.js') ? await sidecar(tle, 'leoCatalog') : await readFile(tle, 'utf8');
    const result = parseTLE(raw);
    if (!result.satellites.length) throw new Error(result.firstInvalid || 'Empty TLE catalog');
    if (result.invalid) console.warn('Skipped invalid legacy TLE records:', result.invalid, result.firstInvalid);
    const byNorad = new Map([...targets.values()].filter(t => t.norad).map(t => [String(t.norad), t]));
    const records = {};
    for (const sat of result.satellites) {
      const id = sat.catalogId, row = byNorad.get(id) || { id: 'leo-' + id, name: sat.name, norad: id, regime: 'OTHER', category: sat.category };
      records[id] = [sat.tle1, sat.tle2];
      const orbit = { kind: 'tle', file: 'tle.json', key: id };
      if (row.orbit) row.alternateTle = orbit;
      else Object.assign(row, { source: 'keeptrack', orbit });
      targets.set(row.id, row);
    }
    add('tle.json', records);
  }
  const extra = Object.create(null);
  let packetIndex = 0;
  for (const path of overlays) {
    const rows = JSON.parse(await readFile(path, 'utf8'));
    for (const row of rows) {
      const { id, name, source, track, regime, retrieved } = overlayOrbit(row);
      const target = targets.get(id) || { id, name, regime: regime || 'OTHER' };
      if (target.orbit?.kind === 'tle') target.alternateTle = target.orbit;
      if (target.orbit?.kind === 'samples') (target.priorSampleOrbits ??= []).push(target.orbit);
      const key = String(packetIndex++);
      Object.assign(target, { source, retrieved, orbit: { kind: 'samples', file: 'online.json', key } });
      targets.set(id, target);
      extra[key] = track;
    }
  }
  if (Object.keys(extra).length) add('online.json', extra);
  add('catalog.json', { targets: [...targets.values()], regimes: catalog.regimes });
  members['manifest.json'] = strToU8(JSON.stringify({ schema: 'orbitarium/1', frame: 'ICRF', time: 'UTC', position: 'km',
    velocity: 'km/s', built: core.meta.built_utc, packaged: new Date().toISOString(), window: core.meta.window, files }));
  const bytes = zipSync(members, { level: 6 });
  await readPackage(bytes);
  await mkdir(dirname(out), { recursive: true });
  const tmp = out + '.' + randomUUID() + '.tmp';
  try { await writeFile(tmp, bytes); await rename(tmp, out); } finally { await rm(tmp, { force: true }); }
  console.log('Packaged', targets.size, 'targets in', out);
  return bytes;
}
