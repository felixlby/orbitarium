import { getTles, isDesktop, writeRecords } from '../data/import-store.js';
import { mergeRecord, parseTLE, parseTLEWithProgress } from '../orbits/tle-loader.js';

export async function readCatalogFiles(files,onProgress) {
  const records = new Map();
  let invalid = 0, duplicates = 0, skipped = 0, firstInvalid = '';
  for (const [index,file] of Array.from(files).entries()) {
    const path = file.webkitRelativePath || file.name;
    if (!/\.(?:tle|2le|3le|txt|json)$/i.test(file.name)) { skipped++; continue; }
    try {
      const label='File '+(index+1)+' of '+files.length+' · '+path;
      onProgress?.('Reading '+label);
      const result = await parseTLEWithProgress(await file.text(),onProgress &&
        (fraction=>onProgress('Parsing '+label,fraction)));
      invalid += result.invalid;
      duplicates += result.duplicates;
      if (result.firstInvalid) firstInvalid ||= path + ' · ' + result.firstInvalid;
      for (const sat of result.satellites) {
        sat.origin = path;
        if (records.has(sat.catalogId)) duplicates++;
        mergeRecord(records, sat);
      }
    } catch (err) {
      skipped++;
      firstInvalid ||= path + ' · ' + err.message;
    }
  }
  if (!records.size) throw new Error(firstInvalid || 'No supported TLE files in the selection.');
  return {satellites: [...records.values()], invalid, duplicates, skipped, firstInvalid};
}

export function fromStoredTles(rows) {
  if (!rows.length) return [];
  const parsed = parseTLE(JSON.stringify(rows)).satellites;
  const meta = new Map(rows.map(r=>[r.catalogId,r]));
  for (const sat of parsed) {
    const row=meta.get(sat.catalogId);
    sat.origin=row.origin;
    sat.category=row.category;
  }
  return parsed;
}

export async function restoreCatalog() {
  return isDesktop() ? fromStoredTles(await getTles()) : [];
}

export function saveCatalog(satellites) {
  const tle=satellites.map(({catalogId,name,category,tle1,tle2,origin})=>({catalogId,name,category,tle1,tle2,origin}));
  return writeRecords({tle,source:satellites[0]?.origin || 'TLE import'});
}
