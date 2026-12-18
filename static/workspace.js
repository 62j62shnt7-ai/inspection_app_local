'use strict';

const management = $('#import');
const panels = [...management.querySelectorAll(':scope > section')];
const managementNav = el('nav', null, 'workspace-controls');
managementNav.setAttribute('aria-label', 'Data management');
management.querySelector('h1').after(managementNav);
const importControls = el('div');
while (managementNav.nextElementSibling && managementNav.nextElementSibling !== panels[0]) {
 importControls.append(managementNav.nextElementSibling);
}
managementNav.after(importControls);
const managementGroups = {
 Import:['import-history'], Export:['excel','export'], Backups:['copies','backups'],
 Recovery:['recovery','restore'], Settings:['appearance','stored-data','clear'],
};
function showManagement(label) {
 importControls.hidden = label !== 'Import';
 for (const panel of panels) panel.hidden = !managementGroups[label].some(key => panel.getAttribute('aria-labelledby') === key+'-title');
 for (const button of managementNav.children) button.setAttribute('aria-pressed', String(button.textContent === label));
}
for (const label of Object.keys(managementGroups)) {
 const button = el('button', label, 'secondary');
 button.onclick = () => showManagement(label);
 managementNav.append(button);
}
showManagement('Import');
for (const button of document.querySelectorAll('[data-open-excel]')) button.addEventListener('click', () => showManagement('Export'), {capture:true});
function openManagement(label) {
 showManagement(label);
 show('import');
}
$('#go-excel').onclick = () => {
 showManagement('Export');
 $('#excel-panel input[type=file]').focus();
};
$('#first-import').onclick = () => openManagement('Import');
$('#first-recover').onclick = () => openManagement('Recovery');
$('#first-add').onclick = () => openEditor(null);
for (const link of document.querySelectorAll('[data-destination]')) {
 link.onclick = () => show(link.dataset.destination);
}

const menu = $('#menu-toggle');
function setMenu(open) {
 menu.setAttribute('aria-expanded',String(open));
}
menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true');
$('#app-rail').addEventListener('keydown', event => {
 if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
  setMenu(false);
  menu.focus();
 }
});
const finder = $('#asset-finder');
function updateWorkspaceNavigation(view) {
 if (menu.getAttribute('aria-expanded') === 'true') {
  setMenu(false);
  menu.focus();
 }
 finder.hidden = view === 'assets';
}
updateWorkspaceNavigation(activeView);

function findAssets(query) {
 resetRegisterFilters(query);
 show('assets');
 $('#search').focus({preventScroll:true});
}
finder.onsubmit = event => {
 event.preventDefault();
 findAssets($('#find-asset').value.trim());
 finder.reset();
};
$('#open-register').onclick = () => findAssets('');
const sidebar = $('#sidebar-toggle');
sidebar.onclick = () => {
 const compact = document.querySelector('.app-shell').classList.toggle('compact-rail');
 sidebar.title = compact ? 'Expand sidebar' : 'Collapse sidebar';
 sidebar.setAttribute('aria-label',sidebar.title);
 sidebar.setAttribute('aria-expanded', String(!compact));
};
loadBackups();

const table = $('#assets table');
const options = el('details', null, 'register-display');
options.append(el('summary','Table display'));
for (const [name, className] of [['Compact rows','compact-rows'],...['Tag','Source','Service','OSI next','Internal next'].map((name,index)=>[name,'hide-column-'+(index+3)])]) {
 const label = el('label',name);
 const checkbox = el('input');
 checkbox.type = 'checkbox';
 checkbox.checked = className !== 'compact-rows';
 checkbox.onchange = () => table.classList.toggle(className, className === 'compact-rows' ? checkbox.checked : !checkbox.checked);
 label.prepend(checkbox);
 options.append(label);
}
$('.advanced-filters').after(options);
const headers = [...table.querySelectorAll('thead th')].slice(1,5);
for (const [index,key] of ['name','tag_original','source_sheet','service_status_original'].entries()) {
 const header = headers[index];
 const button = el('button',header.textContent,'table-sort');
 header.replaceChildren(button);
 button.onclick = () => {
  registerSort.descending = registerSort.key === key && !registerSort.descending;
  registerSort.key = key;
  for (const other of headers) other.removeAttribute('aria-sort');
  header.setAttribute('aria-sort',registerSort.descending ? 'descending' : 'ascending');
  assetPage = 1;
  renderAssets();
 };
}

const filterIds = ['search','sheet','family','service','status','due-filter','review-filter','group-assets'];
const presetBar = el('div',null,'workspace-controls saved-filters');
const preset = el('select');
preset.setAttribute('aria-label','Saved register filters');
const savePreset = el('button','Save filter','secondary');
const removePreset = el('button','Remove saved filter','secondary');
let presets = [];
try { presets = JSON.parse(localStorage.getItem('register-filter-presets') || '[]'); } catch {}
function displayPresets() {
 preset.replaceChildren(new Option('Saved filters',''));
 for (const [index,entry] of presets.entries()) preset.add(new Option(entry.name,index));
 removePreset.hidden = !preset.value;
}
savePreset.onclick = () => {
 const name = prompt('Name this register filter')?.trim();
 if (!name) return;
 presets = presets.filter(entry => entry.name !== name);
 presets.push({name,values:Object.fromEntries(filterIds.map(id => [id,$('#'+id).value]))});
 localStorage.setItem('register-filter-presets',JSON.stringify(presets));
 displayPresets();
 preset.value = String(presets.length-1);
 removePreset.hidden = false;
};
removePreset.onclick = () => {
 presets.splice(Number(preset.value),1);
 localStorage.setItem('register-filter-presets',JSON.stringify(presets));
 displayPresets();
};
preset.onchange = () => {
 removePreset.hidden = !preset.value;
 if (!preset.value) return;
 onlyRecentRecon = onlyConfirmedRecon = false;
 for (const id of filterIds) $('#'+id).value = presets[Number(preset.value)].values[id] || '';
 assetPage = 1;
 renderAssets();
};
displayPresets();
presetBar.append(preset,savePreset,removePreset);
$('.advanced-filters').before(presetBar);
function syncPreset() {
 const entry = preset.value && presets[Number(preset.value)];
 if (entry && filterIds.some(id => $('#'+id).value !== entry.values[id])) {
  preset.value = '';
  removePreset.hidden = true;
 }
}


function renderMonthlyWorkload(rows, start, end) {
 const panel = $('#monthly-workload');
 const counts = new Map();
 for (const [month] of rows) counts.set(month, (counts.get(month) || 0) + 1);
 panel.replaceChildren();
 panel.hidden = !counts.size;
 if (!counts.size) return;
 panel.append(el('h2','Scheduled inspections by month'));
 const maximum = Math.max(...counts.values());
 // Limit the preview to one year for long custom ranges.
 for (let index=0; index<12; index++) {
  const month = addMonths(start,index);
  if (month>end) break;
  const count = counts.get(month) || 0;
  const row = el('div',null,'workload-month');
  const bar = el('meter');
  bar.max = maximum;
  bar.value = count;
  bar.setAttribute('aria-hidden','true');
  row.append(el('span',month),bar,el('span',count.toLocaleString()));
  panel.append(row);
 }
 if(end>addMonths(start,11))panel.append(el('p','Showing the first 12 months of the selected period.'));
}
