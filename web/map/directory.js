import { DIRECTORY_SOURCES, escapeHtml, utc } from '../ui/format.js';
import { RE_KM } from '../states.js';
import { QUALITY } from '../model.js';
import { stationSolution } from '../orbits/station-modules.js';
import { orbitCoverage } from '../orbits/catalog.js';
import { preference, savePreference } from './preferences.js';
import { missionNames, satellitePurpose } from './label-priority.js';
import { productFields,productTimeText } from '../data/mission-product.js';

const SWATCHES = {
  Silver:'#e4e6ed', Slate:'#aab8c7', Ice:'#88b6d2', Blue:'#7299dc',
  Periwinkle:'#a1b7fb', Violet:'#b7a3e8', Lilac:'#cd9bdf', Rose:'#d994b5',
  Teal:'#62b7b4', Mint:'#8ac9ac', Olive:'#a8bd77', Lime:'#c7d28f',
  Sand:'#d2ba82', Amber:'#e8be79', Copper:'#e6996f', Coral:'#eb938f',
};
const PAGE = 36;
const text = escapeHtml;
const groupingModes = ['source','orbit','type','purpose'];
const typeNames = {payload:'Satellites / payloads',rocket_body:'Rocket bodies',debris:'Debris',
  other:'Other objects',unknown:'Unknown type'};
const elementTypes = {payload:'payload',inactivePayload:'payload',rocketBody:'rocket_body',debris:'debris'};

function typeOf(target) {
  const explicit = typeof target.obj_type === 'string' ? target.obj_type.toLowerCase() : '';
  if (explicit && explicit !== 'unknown' && Object.hasOwn(typeNames,explicit)) return typeNames[explicit];
  for (const type of [target.sat?.category,target.category,target.alternate?.sat?.category]) {
    if (Object.hasOwn(elementTypes,type)) return typeNames[elementTypes[type]];
  }
  return typeNames.unknown;
}

function orbitOf(target, world) {
  if (!target.sat) return world.regimes.get(target.regime)?.label || 'Other';
  const {periodMinutes, satrec} = target.sat;
  if (Math.abs(periodMinutes / 1436.07 - 1) <= 0.02) return 'Geosynchronous';
  if (Math.abs(satrec.inclo * 180 / Math.PI - 90) <= 10) return 'Polar / near-polar';
  if (satrec.alta * RE_KM <= 2000) return 'Low Earth orbit';
  return satrec.ecco >= 0.25 ? 'Highly elliptical orbit' : 'Other Earth orbit';
}

export function bindDirectory(root, getView, revealInspector) {
  const find = selector => root.querySelector(selector);
  const list = find('.orbit-directory'), search = find('.orbit-search input'), mode = find('[data-group-mode]');
  const inspector = find('.orbit-inspector'), focus = find('[data-focus-target]');
  const disclosure=find('[data-toggle-inspector]'), details=find('#orbit-inspector-details');
  let collapsed=preference('inspectorCollapsed',false)===true;
  const palette = find('#orbit-color-palette'), grid = find('.orbit-palette-grid');
  const saved = preference('directory',{});
  function pairs(key,valid) {
    return new Map((Array.isArray(saved[key]) ? saved[key] : []).filter(p=>Array.isArray(p) && typeof p[0]==='string' && valid(p[1])));
  }
  const paletteColor = color=>Object.values(SWATCHES).includes(color);
  const inspectorColor=find('[data-inspector-color]'),inspectorOrbit=find('[data-inspector-orbit]'),inspectorVisible=find('[data-inspector-visible]');
  inspectorColor.add(new Option('Group / catalog',''));
  for (const [name,color] of Object.entries(SWATCHES)) inspectorColor.add(new Option(name,color));
  const boolean = value=>typeof value==='boolean';
  const groupColors=pairs('groupColors',paletteColor), overrides=pairs('colors',paletteColor);
  const orbitGroups=pairs('orbitGroups',boolean), orbitTargets=pairs('orbitTargets',boolean);
  const hidden=new Set(Array.isArray(saved.hidden) ? saved.hidden : []), folds=new Map(), limits=new Map();
  mode.value=groupingModes.includes(saved.groupBy) ? saved.groupBy : 'source';
  function remember() {
    savePreference('directory',{groupBy:mode.value,groupColors:[...groupColors],colors:[...overrides],hidden:[...hidden],
      orbitGroups:[...orbitGroups],orbitTargets:[...orbitTargets]});
  }
  let groups, rows = new Map(), rendered = new Map(), choice = null, selected = null;
  const keyOf = name => mode.value + ':' + name;
  const groupColor = name => groupColors.get(keyOf(name));
  const colorOf = row => overrides.get(row.target.id) || groupColor(row[mode.value]) || row.defaultColor;
  function updateTrails() {
    const pinned=[];
    for (const row of rows.values()) {
      let value=orbitTargets.get(row.target.id);
      if (value===undefined) {
        for (const [key,on] of orbitGroups) if (row.groupKeys.includes(key)) value=on;
      }
      row.target.orbitEnabled=value;
      if (value && !row.target.hidden && (row.target.track || row.target.sat)) pinned.push(row.target);
    }
    getView().setPinnedTrails(pinned);
  }
  function orbitButton(attribute,name,pressed) {
    return `<button type="button" class="orbit-path-toggle" ${attribute} aria-pressed="${pressed}" title="Orbit · ${text(name)}" aria-label="Orbit · ${text(name)}">⌁</button>`;
  }

  function closePalette(restore = false) {
    if (!choice) return false;
    const trigger = choice;
    choice = null;
    palette.hidden = true;
    trigger.setAttribute('aria-expanded','false');
    if (restore) trigger.focus({preventScroll:true});
    return true;
  }
  grid.innerHTML = Object.entries(SWATCHES).map(([name,color]) =>
    `<button type="button" data-swatch="${color}" aria-label="${name}" title="${name}" style="--swatch:${color}"></button>`).join('');
  find('[data-close-palette]').addEventListener('click',() => closePalette(true));
  find('.orbit-sidebar').addEventListener('scroll',() => closePalette());
  window.addEventListener('resize',() => closePalette());
  root.addEventListener('click',event => {
    if (!palette.contains(event.target) && !event.target.closest('.orbit-color-chip')) closePalette();
  });

  function chip(label,color,attributes) {
    return `<button type="button" class="orbit-color-chip" ${attributes} data-color="${color || ''}" data-default="${!color}"
      aria-label="${text(label)}" title="${text(label)}" aria-haspopup="dialog" aria-controls="${palette.id}" aria-expanded="false"
      style="--chip:${color || 'transparent'}"></button>`;
  }
  function openPalette(trigger) {
    const same = choice === trigger;
    closePalette();
    if (same) return;
    choice = trigger;
    find('#orbit-color-title').textContent = trigger.title;
    for (const swatch of grid.children) swatch.setAttribute('aria-pressed',String(swatch.dataset.swatch === trigger.dataset.color));
    trigger.setAttribute('aria-expanded','true');
    palette.hidden = false;
    const {right,left,top} = trigger.getBoundingClientRect(), {width,height} = palette.getBoundingClientRect();
    palette.style.left = Math.max(7,right+7+width <= root.clientWidth-7 ? right+7 : left-width-7) + 'px';
    palette.style.top = Math.max(7,Math.min(top-3,root.clientHeight-height-7)) + 'px';
    (grid.querySelector('[aria-pressed="true"]') || grid.firstElementChild).focus({preventScroll:true});
  }

  function syncDisclosure() {
    details.hidden=collapsed;
    inspector.dataset.collapsed=String(collapsed);
    const title=collapsed ? 'Expand Introduction' : 'Collapse Introduction';
    disclosure.setAttribute('aria-expanded',String(!collapsed));
    disclosure.setAttribute('aria-label',title);
    disclosure.title=title;
    find('#orbit-preview-inspector').textContent=collapsed && selected ? selected.target.name : 'Introduction';
  }
  disclosure.addEventListener('click',()=>{
    collapsed=!collapsed;
    savePreference('inspectorCollapsed',collapsed);
    syncDisclosure();
    if (!collapsed) updateInspector();
  });
  function updateInspector() {
    if (!selected || collapsed) return;
    const {target} = selected;
    const custom = overrides.has(target.id);
    inspectorColor.value=overrides.get(target.id) || '';
    inspectorVisible.checked=!target.hidden;
    inspectorOrbit.checked=target.orbitEnabled===true;
    find('[data-target-color]').style.backgroundColor = target.color;
    find('[data-target-color-mode]').textContent = custom ? 'Custom color' : groupColor(selected[mode.value]) ? 'Group color' : 'Catalog color';
    find('[data-target-visibility]').textContent = target.hidden ? 'Hidden' : 'Shown';
    find('[data-reset-target-color]').hidden = !custom;
    const view = getView();
    const time = view.lastTime ?? view.timeAt();
    const {kind,segment,nearestMs,tleEpochMs} = orbitCoverage(target,time);
    const positioned = Boolean(view.markers.valid[view.markers.index.get(target.id)]);
    focus.disabled = target.hidden || !positioned;
    const stamp = ms => utc(ms) + ' UTC';
    let coverage, solution;
    if (tleEpochMs != null && !segment) {
      solution = 'SGP4 · Earth-centered TEME';
      const shared = stationSolution(target.stationMember,time);
      if (shared) {
        const source = shared.target.dataOrigin || shared.target.sat.origin;
        solution += ' · '+[shared.group.name+' shared orbit','NORAD '+shared.target.norad,source,stamp(shared.epoch)].filter(Boolean).join(' · ');
      }
      coverage = (target.sat.tle1 ? 'TLE' : 'OMM')+' epoch '+stamp(tleEpochMs);
      if (kind === 'none' || (view.markerTime === time && !positioned)) coverage = 'No trajectory at this time · ' + coverage;
    } else if (segment) {
      const center = (segment.center ?? target.track.center)==='moon' ? 'Moon' : 'Earth';
      coverage = stamp(segment.t0_ms) + ' → ' + stamp(segment.t1_ms);
      solution = [segment.src,
        QUALITY[segment.quality] || segment.quality,center+'-centered ICRF samples'].filter(Boolean).join(' · ');
      if (segment.product) {
        const product = segment.product;
        solution += ' · '+product.id+' · '+productFields.map(([label,key])=>label+' '+productTimeText(product[key])).join(' · ');
      }
    } else {
      coverage = 'No trajectory at this time · ' + (nearestMs == null ? 'No samples available' : 'Nearest sample ' + stamp(nearestMs));
    }
    if (target.archivedCatalogUtc) coverage+=' · Historical catalog identity from '+target.archivedCatalogUtc;
    find('[data-target-coverage]').textContent = coverage;
    const field = find('[data-target-solution]');
    field.parentElement.hidden = !solution;
    field.textContent = solution || '';
  }
  function showSelection(id) {
    selected = rows.get(id) || null;
    inspector.hidden = !selected;
    syncDisclosure();
    for (const item of list.querySelectorAll('[data-target-id]')) item.setAttribute('aria-pressed',String(item.dataset.targetId === id));
    if (!selected) return;
    const {target,orbit,identifier} = selected;
    find('[data-target-name]').textContent = target.name;
    find('[data-target-id]').textContent = identifier;
    find('[data-target-region]').textContent = orbit;
    find('[data-target-source]').textContent = target.dataOrigin || selected.source;
    updateInspector();
  }
  function recolor(entries) {
    const changed = [];
    for (const row of entries) {
      const color = colorOf(row), target = row.target;
      if (target.color !== color) { target.color = color; changed.push(target); }
    }
    if (changed.length) getView().setTargetAppearance(changed);
  }

  function render() {
    closePalette();
    if (!groups) return;
    const scroll = find('.orbit-sidebar').scrollTop;
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    rendered = new Map();
    const html = [];
    let openedFirst = false, matches = 0;
    for (const [name,members] of groups[mode.value]) {
      if ((mode.value==='type' || mode.value==='purpose') && !members.length) continue;
      const hits = terms.length ? members.filter(row => terms.every(term => row.search.includes(term))) : members;
      if (terms.length && !hits.length) continue;
      const key = keyOf(name), id = 'map-target-group-' + html.length, limit = limits.get(key) || PAGE;
      const open = folds.has(key) ? folds.get(key) : Boolean(terms.length || !openedFirst && hits.length);
      if (open) openedFirst = true;
      rendered.set(id,{name,key,hits});
      const shown = hits.reduce((sum,row) => sum + Number(!row.target.hidden),0);
      const enabled=members.reduce((n,row)=>n+Number(row.target.orbitEnabled===true),0);
      html.push(`<section class="orbit-group" data-group="${id}"><div class="orbit-group-head">
        <button type="button" class="orbit-group-toggle" data-fold="${id}" aria-expanded="${open}" aria-controls="${id}">
        ${text(name)}<small class="orbit-group-count" title="Shown / listed">${shown}/${hits.length}</small></button>
        ${orbitButton(`data-group-trail="${id}"`,name,enabled===0 ? false : enabled===members.length ? true : 'mixed')}
        ${chip(name + ' group color',groupColor(name),`data-group-chip="${id}"`)}</div>
        <div class="orbit-group-rows" id="${id}"${open ? '' : ' hidden'}>${open ? hits.slice(0,limit).map(row => {
          const {target,identifier} = row, id = text(target.id), name = text(target.name), visible = !target.hidden;
          return `<div class="orbit-target-row" data-visible="${visible}">
            <button type="button" class="orbit-target-button" data-target-id="${id}" aria-pressed="${selected === row}">
            <span>${name}</span><small>${text(identifier + ' · ' + row[mode.value === 'source' ? 'orbit' : 'source'])}</small></button>
            ${orbitButton(`data-target-trail="${id}"`,target.name,target.orbitEnabled===true)}
            <button type="button" class="orbit-target-visible" data-visibility="${id}" aria-pressed="${visible}" aria-label="${visible ? 'Hide' : 'Show'} ${name}">${visible ? '◉' : '○'}</button>
            ${chip(target.name + ' color',target.color,`data-target-chip="${id}"`)}</div>`;
        }).join('') : ''}${open && !hits.length ? '<p class="orbit-list-empty">No targets</p>' : ''}
        ${open && hits.length > limit ? `<button type="button" class="orbit-more" data-more="${id}">Show more · ${hits.length-limit} remaining</button>` : ''}</div></section>`);
      matches += hits.length;
    }
    list.innerHTML = html.join('');
    find('.orbit-no-results').hidden = matches !== 0;
    find('.orbit-sidebar').scrollTop = scroll;
  }

  grid.addEventListener('click',event => {
    const swatch = event.target.closest('[data-swatch]');
    if (!swatch || !choice) return;
    const {groupChip,targetChip} = choice.dataset;
    const color = swatch.dataset.swatch;
    if (groupChip) {
      const {name,key} = rendered.get(groupChip);
      groupColors.set(key,color);
      recolor(groups[mode.value].get(name));
    } else {
      overrides.set(targetChip,color);
      recolor([rows.get(targetChip)]);
    }
    remember(); closePalette(); render(); updateInspector();
    list.querySelector(groupChip ? `[data-group-chip="${groupChip}"]` : `[data-target-chip="${CSS.escape(targetChip)}"]`)?.focus({preventScroll:true});
  });
  list.addEventListener('click',event => {
    const button = event.target.closest('button');
    if (!button) return;
    const {visibility,targetId,fold,more} = button.dataset;
    if (button.dataset.groupTrail || button.dataset.targetTrail) {
      const on=button.getAttribute('aria-pressed')!=='true';
      if (button.dataset.targetTrail) orbitTargets.set(button.dataset.targetTrail,on);
      else {
        const group=rendered.get(button.dataset.groupTrail);
        orbitGroups.delete(group.key);
        orbitGroups.set(group.key,on);
        for (const row of groups[mode.value].get(group.name)) orbitTargets.delete(row.target.id);
      }
      const label=button.getAttribute('aria-label');
      updateTrails(); remember(); render(); updateInspector();
      list.querySelector(`button[aria-label="${CSS.escape(label)}"]`)?.focus({preventScroll:true});
    }
    else if (button.classList.contains('orbit-color-chip')) openPalette(button);
    else if (fold || more) {
      const group = rendered.get(fold || more);
      if (fold) folds.set(group.key,button.getAttribute('aria-expanded') === 'false');
      else limits.set(group.key,(limits.get(group.key) || PAGE) + PAGE);
      render();
      (list.querySelector(`[data-${fold ? 'fold' : 'more'}="${fold || more}"]`) ||
        list.querySelector(`[data-fold="${more}"]`))?.focus({preventScroll:true});
    } else if (visibility) {
      const {target}=rows.get(visibility);
      setShown(target,target.hidden);
      list.querySelector(`[data-visibility="${CSS.escape(target.id)}"]`)?.focus({preventScroll:true});
    } else if (targetId) {
      revealInspector();
      getView().select(targetId);
      showSelection(targetId);
      if (event.detail > 1) getView().focus(targetId);
    }
  });
  function setShown(target,shown) {
    const view=getView();
    target.hidden=!shown;
    if (shown) hidden.delete(target.id);
    else {
      hidden.add(target.id);
      if (view.following===target.id) view.following=null;
    }
    view.setTargetAppearance([target],false);
    if (target.orbitEnabled) updateTrails();
    remember();render();updateInspector();
  }
  inspectorVisible.addEventListener('change',()=>{if (selected) setShown(selected.target,inspectorVisible.checked);});
  inspectorOrbit.addEventListener('change',()=>{
    if (!selected) return;
    orbitTargets.set(selected.target.id,inspectorOrbit.checked);
    updateTrails();remember();render();updateInspector();
  });
  inspectorColor.addEventListener('change',()=>{
    if (!selected) return;
    if (inspectorColor.value) overrides.set(selected.target.id,inspectorColor.value);
    else overrides.delete(selected.target.id);
    recolor([selected]);remember();render();updateInspector();
  });
  search.addEventListener('input',() => { folds.clear(); limits.clear(); render(); });
  mode.addEventListener('change',() => {
    if (!groups) return;
    remember(); recolor(rows.values()); render(); updateInspector();
  });
  find('[data-reset-target-color]').addEventListener('click',() => {
    if (!selected) return;
    overrides.delete(selected.target.id);
    remember();
    recolor([selected]); render(); updateInspector();
    find('[data-close-inspector]').focus({preventScroll:true});
  });
  focus.addEventListener('click',() => { if (selected) getView().focus(selected.target.id); });

  return {
    closePalette, showSelection, updateInspector,
    useCatalog(catalog) {
      groups = {source:new Map(Object.values(DIRECTORY_SOURCES).map(name => [name,[]])),orbit:new Map(),
        type:new Map(Object.values(typeNames).map(name=>[name,[]])),
        purpose:new Map(Object.values(missionNames).map(name=>[name,[]]))};
      rows = new Map();
      for (const target of catalog.targets) {
        const source = DIRECTORY_SOURCES[target.source] || target.source, orbit = orbitOf(target,catalog.world), type = typeOf(target);
        const purpose = missionNames[satellitePurpose(target)];
        const identifier = target.norad ? 'NORAD ' + target.norad : target.horizons_id ? 'Horizons ' + target.horizons_id : target.ssc_id ? 'SSCWeb ' + target.ssc_id : target.id;
        const row = {target,source,orbit,type,purpose,identifier,defaultColor:target.color,
          search:[target.name,identifier,source,orbit,type,purpose,target.id,target.cospar].join(' ').toLowerCase()};
        row.groupKeys=groupingModes.map(mode=>mode+':'+row[mode]);
        rows.set(target.id,row);
        target.hidden = hidden.has(target.id);
        for (const key of groupingModes) {
          if (!groups[key].has(row[key])) groups[key].set(row[key],[]);
          groups[key].get(row[key]).push(row);
        }
      }
      recolor(rows.values());
      updateTrails();
      showSelection(getView().selected);
      render();
    },
  };
}
