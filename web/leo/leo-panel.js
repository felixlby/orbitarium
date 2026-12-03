import { isDesktop } from '../data/import-store.js';
import { inject, registered } from '../loader.js';
import { escapeHtml, rangeText, glyphClass, DIRECTORY_SOURCES } from '../ui/format.js';
import { RE_KM } from '../states.js';
import { LEOSatellites, OBJECT_TYPES } from './leo-satellites.js';
import { mergeRecord, parseTLEWithProgress, loadTLEFromURL, TLE_SOURCES } from '../orbits/tle-loader.js';
import { readCatalogFiles, restoreCatalog, saveCatalog } from './catalog-import.js';

const PAGE_SIZE = 50;
const GROUP = DIRECTORY_SOURCES.keeptrack;
const countNoun = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');
const ORBITS = { all: 'All orbits', low: 'Low Earth orbit', synchronous: 'Geosynchronous', polar: 'Polar / near-polar' };

export class LeoDirectory {
  constructor(bundled, world, attach, changed) {
    this.sources = { ...(bundled ? { local: { name: 'KeepTrack catalog' } } : {}), ...(isDesktop()?TLE_SOURCES:{}) };
    this.source = bundled ? 'local' : 'stations';
    this.defaultColor = world.regimes.get('OTHER').color;
    this.catalogColors = new Map(world.targets.filter(T => T.cat.norad).map(T => [String(Number(T.cat.norad)), T.css]));
    this.layer = new LEOSatellites();
    this.attach = attach;
    this.changed = changed;
    this.records = new Map();
    this.world = world;
    this.jobs = Promise.resolve();
    this.groupVisible = false;
    this.orbit = 'all';
    this.page = 0;
    this.query = '';
    this.open = false;
    this.visible = 0;
    this.message = '';
  }

  merge(satellites, origin) {
    const changed = [];
    let added = 0;
    for (const sat of satellites) {
      const old = this.records.get(sat.catalogId);
      if (!mergeRecord(this.records, sat)) continue;
      if (!old) added++;
      sat.id = 'leo-' + sat.catalogId;
      sat.origin ||= origin;
      sat.css = this.catalogColors.get(sat.catalogId) || this.defaultColor;
      sat.visible = old?.visible ?? (this.groupVisible || !!this.showOnLoad);
      sat.search = [sat.name, sat.catalogId, sat.low && 'LEO low earth orbit', sat.synchronous && 'GEO geosynchronous', sat.polar && 'polar'].filter(Boolean).join(' ').toLowerCase();
      changed.push(sat);
    }
    return {changed, added, updated: changed.length - added};
  }

  rebuild() {
    const sats = [...this.records.values()];
    this.layer.points?.removeFromParent();
    this.layer.loadSatellites(sats);
    this.visible = sats.filter(s => s.visible).length;
    this.layer.points.visible = !!this.visible;
    for (const T of this.world.targets) {
      if (T.cat.norad) T.catalogTLE = this.records.get(String(Number(T.cat.norad)));
    }
    this.attach(this.layer.points, !!this.showOnLoad);
    this.page = 0;
  }

  enqueue(label, key, read) {
    const work = async () => {
      this.pending = key || 'files';
      this.importFraction = null;
      this.failedSource = null;
      this.error = false;
      this.message = 'Reading ' + label + '…';
      this.changed();
      let saved = [], storageNotice = '';
      if (!this.restored) {
        this.restored = true;
        try { saved = await restoreCatalog(); }
        catch { storageNotice = ' Saved TLEs could not be read.'; }
      }
      let data;
      try {
        data = await read(fraction=>{
          this.importFraction=fraction;
          const bar=document.querySelector('[data-leo-progress]');
          if (fraction == null) bar?.removeAttribute('value');
          else if (bar) bar.value=fraction;
        });
      } catch (e) {
        this.error = true;
        this.failedSource = key;
        this.message = label + ' · ' + e.message;
      }
      try {
        this.importFraction=null;
        document.querySelector('[data-leo-progress]')?.removeAttribute('value');
        if (isDesktop() && key !== 'local' && data?.satellites.length) {
          for (const sat of data.satellites) sat.origin ||= label;
          await saveCatalog(data.satellites);
        }
        const restored = this.merge(saved, 'Saved TLE');
        const result = this.merge(data?.satellites || [], label);
        if (restored.changed.length || result.changed.length) this.rebuild();
        if (data) {
          if (key) this.source = key;
          const kept = data.satellites.length - result.changed.length + (data.duplicates || 0);
          this.message = [label, result.added + ' added', result.updated + ' updated', kept + ' older or equal',
            data.invalid && countNoun(data.invalid, 'invalid record'), data.skipped && countNoun(data.skipped, 'file') + ' skipped',
            data.firstInvalid, saved.length && countNoun(saved.length, 'saved TLE') + ' read'].filter(Boolean).join(' · ');
        }
      } catch(error) { this.error=true; this.message='Local database: '+error.message; } finally {
        this.message += storageNotice;
        this.groupVisible ||= !!this.showOnLoad;
        this.pending = null;
        this.showOnLoad = false;
        this.changed();
      }
    };
    this.jobs = this.jobs.then(work, work);
    return this.jobs;
  }

  load(key) {
    const source = this.sources[key];
    if (!source || (!isDesktop() && key!=='local')) return;
    return this.enqueue(key === 'local' ? source.name : 'CelesTrak · ' + source.name, key, async progress => {
      if (key !== 'local') return loadTLEFromURL(source.url,progress);
      if (!registered('leoCatalog')) await inject('./keeptrack-catalog.js');
      if (!registered('leoCatalog')) throw new Error('Bundled catalog unavailable.');
      return parseTLEWithProgress(registered('leoCatalog'),progress);
    });
  }

  pickFiles(folder) {
    if (!isDesktop()) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) input.webkitdirectory = true;
    else input.accept = '.tle,.2le,.3le,.txt,.json';
    input.onchange = () => {
      const files = Array.from(input.files);
      if (files.length) void this.enqueue(countNoun(files.length, 'file'), null,
        progress=>readCatalogFiles(files,(_label,fraction)=>progress(fraction)));
    };
    input.click();
  }

  target(id) {
    const sat = id?.startsWith('leo-') && this.records.get(id.slice(4));
    if (sat && !sat.cat) {
      const orbit = [sat.low && 'LEO', sat.synchronous && 'Geosynchronous', sat.polar && 'Near-polar'].filter(Boolean).join(' · ');
      Object.assign(sat, { source: 'keeptrack', draw: true, label: sat.name, regime: {label: orbit || 'Earth orbit'},
        cat: {name: sat.name, norad: sat.catalogId, obj_type: OBJECT_TYPES[sat.category]},
        shape: sat.category === 'rocketBody' ? 1 : sat.category === 'debris' ? 2 : 0, state: new Float64Array(3), pos: new Float64Array(3) });
    }
    return sat;
  }

  setVisible(sat, on) {
    if (sat.visible === on) return;
    sat.visible = on;
    this.visible += on ? 1 : -1;
    if (!this.visible) this.groupVisible = false;
    this.layer.points.visible = this.visible > 0;
    this.layer.lastSecond = null;
  }

  toggle() {
    const sats = this.layer.satellites;
    if (!sats.length) {
      this.open = true;
      this.showOnLoad = !this.showOnLoad;
      if (!this.pending) this.load(this.source);
      else this.changed();
      return;
    }
    const before = this.visible;
    this.groupVisible = !before;
    for (const sat of sats) sat.visible = !before;
    this.visible = before ? 0 : sats.length;
    this.layer.points.visible = !!this.visible;
    this.layer.lastSecond = null;
    this.changed(!before && !!this.visible);
  }

  click(target) {
    const action = target.closest('[data-action]')?.dataset.action;
    if (action === 'fold') {
      this.open = !this.open;
      if (this.open && !this.layer.points && !this.pending) { this.load(this.source); return; }
    } else if (action === 'visibility') { this.toggle(); return; }
    else if (action === 'files' || action === 'folder') { this.pickFiles(action === 'folder'); return; }
    else if (action === 'refresh') { this.load(this.source); return; }
    else if (action === 'retry') { this.load(this.failedSource); return; }
    else if (action === 'prev') this.page--;
    else if (action === 'next') this.page++;
    else {
      return;
    }
    this.changed();
  }

  markup(query) {
    if (this.query !== query) { this.query = query; this.page = 0; }
    const sats = this.layer.satellites, expanded = this.open || !!query;
    const matches = [];
    if (expanded) for (let i = 0; i < sats.length; i++) {
      if ((this.orbit === 'all' || sats[i][this.orbit]) && sats[i].search.includes(query)) matches.push(i);
    }
    if (query && !matches.length && this.orbit === 'all' && (sats.length || (!this.pending && !this.error))) return '';
    const start = this.page * PAGE_SIZE, on = !!this.visible || !!this.showOnLoad;
    const html = [`<div class="grp" data-leo role="group" aria-label="${GROUP}">
      <div class="group-head" data-group="keeptrack" title="KeepTrack, CelesTrak and imported TLE files">
        <button class="eye" data-action="visibility" tabindex="-1" aria-label="Toggle all TLE satellites" aria-pressed="${on}">${on ? '◉' : '○'}</button>
        <i class="sw" style="--c:${this.defaultColor}"></i>
        <button class="gtog" data-action="fold" tabindex="-1" aria-expanded="${expanded}">${expanded ? '▾' : '▸'} ${GROUP}</button>
        <span class="count"><b data-leo-shown>0</b>/${sats.length}</span>
      </div>`];
    if (expanded) {
      const disabled = this.pending ? ' disabled' : '';
      if (this.pending) html.push(`<progress data-leo-progress max="1" aria-label="Import progress"${this.importFraction == null ? '' : ' value="'+this.importFraction+'"'}></progress>`);
      if (isDesktop()) {
        html.push(`<label class="leo-source fine">Merge source <select data-catalog aria-label="KeepTrack catalog source"${disabled}>`);
        for (const [key, source] of Object.entries(this.sources)) {
          html.push(`<option value="${key}" ${key === (this.sources[this.pending] ? this.pending : this.source) ? 'selected' : ''}>${source.name}</option>`);
        }
        html.push('</select></label>');
        html.push(`<div class="leo-source fine"><button type="button" data-action="files"${disabled}>Import files</button>
          <button type="button" data-action="folder"${disabled}>Import folder</button>
          <button type="button" data-action="refresh"${disabled}>Refresh source</button></div>`);
      }
      html.push('<label class="leo-source fine">Orbit filter <select data-orbit aria-label="Filter satellite list by orbit">');
      for (const [key, label] of Object.entries(ORBITS)) html.push(`<option value="${key}" ${this.orbit === key ? 'selected' : ''}>${label}</option>`);
      html.push('</select></label>');
      if (!matches.length && sats.length) html.push('<p class="note">No matching satellites.</p>');
      if (this.message) html.push(`<p role="status" class="${this.error ? 'caveat' : 'note'}">${escapeHtml(this.message)} ${this.failedSource ? '<button class="mini" data-action="retry">Retry</button>' : ''}</p>`);
      if (start) html.push('<button class="more" data-id="leo-prev" data-action="prev" tabindex="-1">Previous 50</button>');
      for (const index of matches.slice(start, start + PAGE_SIZE)) {
        const sat = this.target(sats[index].id);
        const label = escapeHtml(sat.name + ' · NORAD ' + sat.catalogId + ' · ' + OBJECT_TYPES[sat.category]);
        html.push(`<div class="row-target${sat.visible ? '' : ' off'}" data-id="leo-${sat.catalogId}" data-sat="${index}"
          role="option" tabindex="-1" aria-selected="false" aria-label="${label}, ${sat.visible ? 'shown' : 'hidden'}" title="${label}">
          <button class="eye" tabindex="-1" aria-hidden="true" aria-pressed="${sat.visible}">${sat.visible ? '◉' : '○'}</button>
          <i class="${glyphClass(sat)}" style="--c:${sat.css}"></i>
          <span class="name"><span class="nt">${escapeHtml(sat.name)}</span></span>
          <span class="badges"><b class="src">TLE</b></span><span class="range"></span><button class="focus" tabindex="-1" aria-hidden="true" title="Fly to (F)">⌖</button></div>`);
      }
      if (start + PAGE_SIZE < matches.length) html.push(`<button class="more" data-id="leo-next" data-action="next" tabindex="-1">Next ${Math.min(PAGE_SIZE, matches.length-start-PAGE_SIZE)} · ${matches.length} matches</button>`);
    }
    return html.join('') + '</div>';
  }

  refresh(el, selected) {
    const count = el.querySelector('[data-leo-shown]');
    if (!count) return;
    const groupEye = count.closest('.group-head').firstElementChild, on = !!this.visible || !!this.showOnLoad;
    groupEye.textContent = on ? '◉' : '○';
    groupEye.setAttribute('aria-pressed', String(on));
    const shown = String(this.visible ? this.layer.shown || 0 : 0);
    if (count.textContent !== shown) count.textContent = shown;
    for (const row of el.querySelectorAll('[data-sat]')) {
      const i = Number(row.dataset.sat), pos = this.layer.positions;
      const valid = this.layer.satellites[i].visible && this.layer.geometry.attributes.dotOpacity.array[i] > 0;
      const value = valid ? rangeText(RE_KM * Math.hypot(pos[3*i], pos[3*i+1], pos[3*i+2])) : '—';
      const sat = this.layer.satellites[i], range = row.querySelector('.range'), eye = row.firstElementChild;
      if (range.textContent !== value) range.textContent = value;
      row.classList.toggle('off', !sat.visible);
      row.classList.toggle('selected', selected === sat.id);
      row.setAttribute('aria-selected', String(selected === sat.id));
      row.setAttribute('aria-label', row.title + (sat.visible ? ', shown' : ', hidden'));
      eye.textContent = sat.visible ? '◉' : '○';
      eye.setAttribute('aria-pressed', String(sat.visible));
    }
  }
}

