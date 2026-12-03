import { positionTrack } from '../../web/orbits/sscweb.js';

// Accept serialized provider results at the collector boundary. The map reads only the common packet.
export function overlayOrbit(row) {
  const { id, source } = row;
  const payload = row.object || row;
  const name = row.name || payload.catalog?.name || row.desig;
  let track = payload.track;
  if (source === 'sscweb' && row.positions) {
    const p = row.positions;
    const result = positionTrack(p.mission || id, p.dates, p.axes, p.step_s, -Infinity, Infinity);
    track = { center:result.center, dtype:'f64', segments:result.segments.map(s => ({
      t0_ms:s.t0_ms, n:s.n, step_s:s.step_s, quality:s.quality, src:s.src, join_before:s.join,
      rv:Buffer.from(s.rv.buffer,s.rv.byteOffset,s.rv.byteLength).toString('base64'),
    })) };
  }
  if (!id || !name || !['horizons','sscweb','request'].includes(source) || !track?.segments?.length)
    throw new Error('Invalid overlay record: ' + (id || 'missing target ID'));
  return { id,name,source,track,regime:row.regime || payload.catalog?.regime,retrieved:row.retrieved || payload.request?.fetched_utc };
}
