import { stationSolution } from '../orbits/station-modules.js';

export const defaultOrbitSettings = Object.freeze({
  timelineDays:7, scrubGain:0.25, trailStyle:'forecast', trailWindow:'auto', pastHours:6, futureHours:6
});
export const trailDashPx=6,trailGapPx=4;
export function isDashedTrail(style,future) {
  return style==='dashed' || (style==='forecast' && future);
}

export function changeOrbitSettings(current, update) {
  const next={...current,...update};
  if (![.25,1,7,30,365].includes(next.timelineDays) || ![.0625,.25,1].includes(next.scrubGain) || !['forecast','solid','dashed'].includes(next.trailStyle) ||
      !['auto','custom'].includes(next.trailWindow) || ![next.pastHours,next.futureHours].every(h=>Number.isFinite(h) && h>=0 && h<=168))
    throw new RangeError('Invalid orbit or timeline settings.');
  return next;
}

export function trailSpan(target,settings,time) {
  if (settings.trailWindow==='auto') return stationSolution(target.stationMember,time)?.target.span || target.span;
  return {past:settings.pastHours*3600,future:settings.futureHours*3600};
}
