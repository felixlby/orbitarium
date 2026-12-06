import { bodyTags } from './markers.js';
import { bindDirectory } from './directory.js';
import { defaultVisibility } from './visibility.js';
import { defaultSkyAppearance } from './catalog-stars.js';
import { defaultMapLayers } from './map-layers.js';
import { bindYearAxis } from './year-axis.js';
import { defaultOrbitSettings, changeOrbitSettings } from './orbit-settings.js';
import { configuration, initialSettings, preference, savePreference } from './preferences.js';

const day = new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
const arrowRates = [2,4,8,16,32,64];

export function bindWorkspace(root, canvas, getView, settingsApi, onPanel, onOrbitWindow) {
  const find = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const workspace = find('.orbit-workspace'), sidebar = find('.orbit-sidebar'), quick = find('.orbit-quick');
  const rail = all('[data-page]'), panels = all('[data-panel-view]');
  const form = find('.orbit-form'), fields = form.elements, references = all('#references input[type="checkbox"]');
  const referenceChoices = preference('references',configuration.references || []);
  for (const input of references) input.checked=Array.isArray(referenceChoices) && referenceChoices.includes(input.value);
  const time = find('[data-clock]'), date = find('[data-date]'), range = find('#map-time'), play = find('[data-play]');
  const rate = find('[data-rate]'), directionButtons = all('[data-direction]');
  const yearAxis = bindYearAxis(find('.orbit-year-axis'),range,seek);
  const fullscreen=find('[data-map-fullscreen]');
  fullscreen.hidden=!document.fullscreenEnabled;
  function syncFullscreen() {
    const active=document.fullscreenElement===root, label=active?'Exit fullscreen':'Fullscreen';
    fullscreen.setAttribute('aria-pressed',String(active));
    fullscreen.setAttribute('aria-label',label);
    fullscreen.title=label;find('[data-fullscreen-label]').textContent=label;
  }
  fullscreen.addEventListener('click',async()=>{
    try {
      if (document.fullscreenElement===root) await document.exitFullscreen();else await root.requestFullscreen();
      syncFullscreen();
    } catch {fullscreen.title='Fullscreen is unavailable in this window';}
  });
  document.addEventListener('fullscreenchange',syncFullscreen);
  let orbitSettings=initialSettings('orbits',defaultOrbitSettings,changeOrbitSettings);
  yearAxis.setDays(orbitSettings.timelineDays);
  yearAxis.setGain(orbitSettings.scrubGain);
  const narrow = matchMedia('(max-width:620px)');
  let displayedSecond, referenceWorld;
  const directory = bindDirectory(root,getView,() => { if (narrow.matches || root.dataset.mapMode==='flat') selectPanel(''); });
  const inspector=find('.orbit-inspector'), credits=find('[data-provenance]');
  const creditHome=document.createComment('map credits');
  credits.before(creditHome);
  const wide=matchMedia('(min-width:861px)');
  function syncDock() {
    const docked=root.dataset.mapMode!=='flat' && wide.matches && !inspector.hidden && inspector.dataset.collapsed!=='true';
    root.classList.toggle('with-floating-inspector',docked);
    if (docked && credits.parentElement!==inspector) inspector.append(credits);
    if (!docked && credits.parentElement===inspector) creditHome.after(credits);
  }
  new MutationObserver(syncDock).observe(inspector,{attributes:true,attributeFilter:['hidden','data-collapsed']});
  new MutationObserver(syncDock).observe(root,{attributes:true,attributeFilter:['data-map-mode']});
  wide.addEventListener('change',syncDock);

  function selectPanel(name) {
    directory.closePalette();
    workspace.dataset.panel = name;
    sidebar.hidden = !name;
    for (const panel of panels) panel.hidden = panel.dataset.panelView !== name;
    for (const button of rail) button.setAttribute('aria-expanded',String(button.dataset.page === name));
    sidebar.scrollTop = 0;
    onPanel?.(name);
  }
  function closePanel() {
    const active = workspace.dataset.panel;
    selectPanel('');
    rail.find(button => button.dataset.page === active)?.focus({preventScroll:true});
  }
  for (const button of rail) button.addEventListener('click',() => {
    const name = button.dataset.page;
    selectPanel(workspace.dataset.panel === name ? '' : name);
  });
  for (const button of all('[data-close-panel]')) button.addEventListener('click',closePanel);
  find('[data-close-inspector]').addEventListener('click',() => {
    getView()?.select(null);
    canvas.focus({preventScroll:true});
  });
  canvas.addEventListener('click',() => {
    if (workspace.dataset.panel && workspace.dataset.panel !== 'observe' && !getView()?.selected) selectPanel('');
  });
  document.addEventListener('click',event => {
    if (!quick.contains(event.target)) quick.querySelector('details[open]')?.removeAttribute('open');
  });
  root.addEventListener('keydown',event => {
    if (event.key !== 'Escape' || document.fullscreenElement) return;
    const menu = quick.querySelector('details[open]');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary').focus({preventScroll:true});
    } else if (directory.closePalette(true)) return;
    else if (!sidebar.hidden && !find('.orbit-inspector').contains(event.target)) closePanel();
    else getView()?.select(null);
  });

  function setBody(body) {
    const name = bodyTags[body].name;
    find('[data-body-label]').textContent = name;
    find('[data-body-label]').closest('summary').setAttribute('aria-label','Focus on a celestial body, ' + name + ' selected');
    for (const button of all('[data-body]')) button.setAttribute('aria-pressed',String(button.dataset.body === name));
  }
  for (const button of all('[data-body]')) button.addEventListener('click',() => {
    const body = button.dataset.body.toLowerCase();
    getView()?.focus(bodyTags[body].id);
    const menu = button.closest('details');
    menu.open = false;
    menu.querySelector('summary').focus({preventScroll:true});
  });
  for (const button of all('[data-frame]')) button.addEventListener('click',() => {
    const frame = button.dataset.frame.toLowerCase();
    if (!getView()) return;
    getView().setFrame(frame);
    find('[data-frame-label]').textContent = button.textContent;
    find('[data-frame-short]').textContent = button.dataset.frame;
    const menu = button.closest('details'), summary = menu.querySelector('summary');
    summary.setAttribute('aria-label','Reference frame, ' + button.textContent + ' selected');
    for (const choice of all('[data-frame]')) choice.setAttribute('aria-pressed',String(choice === button));
    menu.open = false;
    summary.focus({preventScroll:true});
  });

  function updateReferences() {
    getView()?.setReferences(references.filter(input => !input.disabled && input.checked).map(input => input.value));
  }
  function applyOrbitSettings(update) {
    orbitSettings=changeOrbitSettings(orbitSettings,update);
    savePreference('orbits',orbitSettings);
    yearAxis.setDays(orbitSettings.timelineDays);
    yearAxis.setGain(orbitSettings.scrubGain);
    getView()?.setTrailSettings(orbitSettings);
    onOrbitWindow?.();
    syncSettings();
  }
  function syncSettings() {
    const satellite = settingsApi.getSatelliteVisibility(), sky = settingsApi.getSkyAppearance();
    for (const row of all('[data-trail-hours]')) row.hidden=orbitSettings.trailWindow!=='custom';
    for (const [key,value] of Object.entries({...satellite,...sky,...settingsApi.getMapLayers(),...orbitSettings})) {
      if (key === 'maxLabels') continue;
      const input = fields[key];
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
    }
    fields.labelLimit.value = satellite.maxLabels === 'auto' ? 'auto' : satellite.maxLabels === null ? 'unlimited' : 'custom';
    fields.markerSizePx.closest('label').hidden = satellite.mode !== 'marker';
    fields.bodyScale.closest('label').hidden = satellite.mode !== 'physical';
    fields.haloBrightness.closest('label').hidden = satellite.mode !== 'physical';
    fields.haloSize.closest('label').hidden = satellite.mode !== 'physical';
    find('[data-custom-label-limit]').hidden = fields.labelLimit.value !== 'custom';
    if (Number.isSafeInteger(satellite.maxLabels)) fields.maxLabels.value = satellite.maxLabels;
    for (const input of form.querySelectorAll('input[type="range"]')) {
      input.nextElementSibling.textContent = Number(input.value).toFixed(2) + (input.name === 'minLabelSignal' ? '' : '×');
    }
  }
  for (const button of all('[data-section]')) button.addEventListener('click',() => {
    for (const choice of all('[data-section]')) choice.setAttribute('aria-pressed',String(button === choice));
    for (const panel of all('[data-section-view]')) panel.hidden = panel.dataset.sectionView !== button.dataset.section;
  });
  form.addEventListener('submit',event => event.preventDefault());
  form.addEventListener('input',event => {
    const input = event.target, name = input.name;
    if (references.includes(input)) {
      savePreference('references',references.filter(field=>field.checked).map(field=>field.value));
      updateReferences(); return;
    }
    if (!input.validity.valid || input.type === 'number' && !input.value) return;
    if (name === 'maxLabels' || name === 'labelLimit') {
      const pick = fields.labelLimit.value;
      settingsApi.setSatelliteVisibility({maxLabels:pick === 'auto' ? 'auto' : pick === 'unlimited' ? null : Number(fields.maxLabels.value)});
      return;
    }
    const value = input.type === 'checkbox' ? input.checked : input.type === 'range' || input.type === 'number' ? Number(input.value) : input.value;
    if (Object.hasOwn(defaultOrbitSettings,name)) {
      if (input.type!=='number') applyOrbitSettings({[name]:['timelineDays','scrubGain'].includes(name) ? Number(value) : value});
    } else if (Object.hasOwn(defaultVisibility,name)) settingsApi.setSatelliteVisibility({[name]:value});
    else if (Object.hasOwn(defaultSkyAppearance,name)) settingsApi.setSkyAppearance({[name]:value});
    else if (Object.hasOwn(settingsApi.getMapLayers(),name)) settingsApi.setMapLayers({[name]:value});
  });
  form.addEventListener('change',event => {
    const input=event.target;
    if (input.type!=='number') return;
    if (Object.hasOwn(defaultOrbitSettings,input.name) && input.validity.valid && input.value) applyOrbitSettings({[input.name]:Number(input.value)});
    else syncSettings();
  });
  form.addEventListener('reset',() => requestAnimationFrame(() => {
    settingsApi.setSatelliteVisibility({...defaultVisibility,...configuration.visibility});
    settingsApi.setSkyAppearance({...defaultSkyAppearance,...configuration.sky});
    settingsApi.setMapLayers({...defaultMapLayers,...configuration.layers});
    applyOrbitSettings({...defaultOrbitSettings,...configuration.orbits});
    for (const input of references) input.checked=(configuration.references || []).includes(input.value);
    savePreference('references',references.filter(field=>field.checked).map(field=>field.value));
    updateReferences();
    find('[data-settings-status]').textContent = 'Defaults restored';
  }));

  function updatePlayback() {
    const direction = getView()?.direction ?? 0;
    play.textContent = direction ? 'Ⅱ' : '▶';
    play.setAttribute('aria-label',direction ? 'Pause' : 'Play');
    play.setAttribute('aria-pressed',String(Boolean(direction)));
    for (const button of directionButtons) button.setAttribute('aria-pressed',String(Number(button.dataset.direction) === direction));
  }
  function updateTime(ms,markersChanged = false) {
    if (!referenceWorld) return;
    const {t0,t1} = referenceWorld, view = getView();
    if (view.direction > 0 && ms === t1 || view.direction < 0 && ms === t0) {
      view.setPlayback(0,view.rate,ms);
      updatePlayback();
    }
    const second = Math.floor(ms/1000);
    if (second === displayedSecond) {
      if (markersChanged) directory.updateInspector();
      return;
    }
    displayedSecond = second;
    const stamp = new Date(ms), iso = stamp.toISOString();
    time.dateTime = iso;
    time.textContent = iso.slice(11,19);
    date.textContent = day.format(stamp).replace(',', ' ·').toUpperCase();
    range.value = second;
    range.setAttribute('aria-valuetext',iso.slice(0,19).replace('T',' ') + ' UTC');
    yearAxis.update(ms);
    directory.updateInspector();
  }
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  function animateTimeJump(before,after) {
    if (reducedMotion.matches || Math.abs(after-before)<1000) return;
    // Commit the astronomical epoch once; the visual transition never evaluates intervening orbits.
    const options={duration:200,easing:'ease-out'};
    canvas.animate([{opacity:.65},{opacity:1}],options);
    find('.orbit-clock').animate([{opacity:.45,transform:'translateX('+Math.sign(after-before)*8+'px)'},{opacity:1,transform:'none'}],options);
    find('.orbit-year-axis').animate([{opacity:.35},{opacity:1}],options);
  }
  function seek(ms,jump=false) {
    const view = getView();
    if (!view) return;
    if (jump) animateTimeJump(view.timeAt(),ms);
    view.seek(ms);
    view.setPlayback(0,Number(rate.value),ms);
    updatePlayback();
    updateTime(ms);
  }
  let lastDirection = 1;
  function setPlayback(direction) {
    const view = getView();
    if (!view) return;
    const current = view.timeAt();
    if (direction) lastDirection = direction;
    view.setPlayback(direction,Number(rate.value),current);
    updatePlayback();
  }
  for (const button of directionButtons) button.addEventListener('click',() => {
    const view = getView();
    if (!view) return;
    const direction = Number(button.dataset.direction);
    const index = view.direction === direction ? arrowRates.indexOf(view.rate) : -1;
    rate.value = String(arrowRates[(index+1)%arrowRates.length]);
    setPlayback(direction);
  });
  play.addEventListener('click',() => setPlayback(getView()?.direction ? 0 : lastDirection));
  rate.addEventListener('change',() => setPlayback(getView()?.direction ?? 0));
  range.addEventListener('input',() => {
    if (!referenceWorld) return;
    const epoch=Number(range.value)*1000;
    seek(epoch,Math.abs(epoch-getView().timeAt())>60000);
  });
  find('[data-reset-time]').addEventListener('click',() => {
    const view = getView();
    if (!view || !referenceWorld) return;
    const epoch = Date.now();
    rate.value = '1';
    lastDirection = 1;
    animateTimeJump(view.timeAt(),epoch);
    view.seek(epoch);
    view.setPlayback(1,1,epoch);
    updatePlayback();
    updateTime(epoch);
  });

  syncSettings(); updatePlayback();
  return {
    selectPanel, syncSettings, setBody, updateTime,
    openTonightPass(id,time) {
      const view=getView();
      if (!view?.catalog.byId.has(id)) return;
      if (root.dataset.mapMode==='flat') location.hash='globe';
      if (!wide.matches) selectPanel('');
      view.select(id);
      seek(time,true);
      if (inspector.dataset.collapsed==='true') find('[data-toggle-inspector]').click();
      requestAnimationFrame(()=>find('[data-pass-chart]').scrollIntoView({block:'nearest'}));
    },
    showSelection:directory.showSelection,
    useCatalog(catalog,epoch,preserveView) {
      referenceWorld = catalog.world;
      if (!preserveView) setBody('earth');
      range.min = Math.ceil(referenceWorld.t0/1000);
      range.max = Math.floor(referenceWorld.t1/1000);
      range.disabled = false;
      yearAxis.setWindow(referenceWorld.t0,referenceWorld.t1);
      getView().setTrailSettings(orbitSettings);
      displayedSecond = undefined;
      for (const input of references) {
        input.disabled = input.value !== 'geo' && !getView().referenceTargets[input.value];
        input.parentElement.querySelector('small').textContent = input.disabled ? 'Unavailable in this package' : '';
      }
      updateReferences();
      directory.useCatalog(catalog);
      updatePlayback();
      updateTime(epoch);
    },
  };
}

