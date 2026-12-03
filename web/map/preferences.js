// The published configuration supplies defaults. Browser storage holds personal
// display choices only; each section can be restored independently.
const prefix = 'orbitarium.settings.v1.';
const configElement = typeof document !== 'undefined' && document.getElementById('map-config');
export const configuration = configElement ? JSON.parse(configElement.textContent) : {};

export function preference(key, fallback) {
  try { return JSON.parse(localStorage.getItem(prefix+key)) ?? fallback; }
  catch { return fallback; }
}
export function savePreference(key,value) {
  try { localStorage.setItem(prefix+key,JSON.stringify(value)); } catch { /* private/read-only browser */ }
}
export function initialSettings(key,defaults,validate) {
  const base = validate(defaults,configuration[key] || {});
  try { return validate(base,preference(key,{})); } catch { return base; }
}
