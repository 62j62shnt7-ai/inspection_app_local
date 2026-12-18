'use strict';
const token=document.querySelector('meta[name="app-token"]').content;
const dataEpoch=document.querySelector('meta[name="data-epoch"]').content||'initial';
function synchronizeBrowserDataset(local,session,epoch){
 if((local.getItem('inspection-data-epoch')||'initial')!==epoch){
  for(const storage of [local,session]){const keys=[];for(let i=0;i<storage.length;i++){const key=storage.key(i);if(key?.startsWith('inspection-')&&!['inspection-theme','inspection-data-epoch'].includes(key))keys.push(key)}for(const key of keys)storage.removeItem(key)}
 }
 local.setItem('inspection-data-epoch',epoch);
}
try{synchronizeBrowserDataset(localStorage,sessionStorage,dataEpoch)}catch{}
const $=s=>document.querySelector(s); let assets=[], shown=100, editing=null, previewToken=null, editorDirty=false;
let recentReconUpdates={};try{recentReconUpdates=JSON.parse(sessionStorage.getItem('inspection-recon-highlights')||'{}')||{}}catch{}
let onlyRecentRecon=false,onlyConfirmedRecon=false,confirmedReconHighlights={};
function buildConfirmedReconHighlights(rows){const result={};for(const row of rows){if(!row.confirmed||row.excluded||!row.chosen)continue;(result[row.chosen]??=[]).push(row)}return result}
function syncConfirmedReconHighlights(rows){confirmedReconHighlights=buildConfirmedReconHighlights(rows)}
function markFieldState(label,state,text){const states={review:['field-state-review','Needs review'],changed:['field-state-changed','Changed · not verified'],verified:['field-state-verified','Verified for current value']};const details=states[state];if(!details)return label;label.classList.add(details[0]);label.append(el('span',text||details[1],'field-state-label '+details[0]));return label}
function decorateEditorField(label,key,verification,issues,version){const saved=verification&&verification.version===version?verification.fields.find(item=>item.field===key):null;if(saved?.verified&&typeof editorDirty!=='undefined'&&editorDirty){markFieldState(label,'changed','Draft restored · verification applies to saved value')}else if(saved?.verified){markFieldState(label,'verified');const container=label.closest('.month-entry')||label;container.addEventListener('input',()=>{label.querySelector('.field-state-label.field-state-verified')?.remove();label.classList.remove('field-state-verified');if(!label.querySelector('.field-state-label.field-state-changed'))markFieldState(label,'changed','Edited · verification applies to saved value')},{once:true})}for(const issue of issues.filter(item=>item.field===key)){const comment=el('span',(issue.severity==='blocking'?'Blocking issue: ':'Warning: ')+issue.message,'editor-issue');comment.dataset.reviewRule=issue.rule_id||'';comment.dataset.reviewField=issue.field;label.append(comment)}}
function markPendingReconciliationField(label,rows,key,kind){for(const row of rows){if(kind&&row.inspection_type!==kind)continue;if(!Object.hasOwn(row.changes||{},key))continue;label.classList.add('recon-pending-field');markFieldState(label,'changed',`${row.previewOnly||row.selectedFields&&!row.selectedFields.includes(key)?'Incoming value for review':'Selected, not applied'} · plan row ${row.row} · proposed: ${row.changes[key]}`)}}
function viewConfirmedReconAssets(){for(const id of ['search','sheet','family','service','due-filter','review-filter','group-assets'])$('#'+id).value='';$('#status').value='active';onlyRecentRecon=false;onlyConfirmedRecon=true;assetPage=1;show('assets')}

function buildReconciliationHighlights(selected){const result={};for(const {row} of selected){const entry=result[row.chosen]??={asset:{}};for(const [key,value] of Object.entries(row.changes||{})){const scope=key.endsWith('_month')?row.inspection_type:'asset';(entry[scope]??={})[key]=value}}return result}
function markReconciliationField(label){label.classList.add('recon-updated-field');markFieldState(label,'changed','Updated by reconciliation')}
function viewReconciledAssets(){for(const id of ['search','sheet','family','service','due-filter','review-filter','group-assets'])$('#'+id).value='';$('#status').value='active';onlyConfirmedRecon=false;onlyRecentRecon=true;assetPage=1;show('assets')}
let attentionNavigation=null,attentionNavigationPending=false;
let editorDrafts=new Set(), selectedAssets=new Set(), assetPage=1, registerGeneration=0, serverVisibleRows=null, monthFieldSequence=0, editorGeneration=0, editorSavePending=false;
let savedBackups=[],selectedBackupNames=new Set();
let activeView='dashboard', registerSearchTimer=null, registerRequest=null, remarksRequest=null, importCommitPending=false;
const el=(tag,text,cls)=>{const x=document.createElement(tag);if(text!==undefined&&text!==null)x.textContent=String(text);if(cls)x.className=cls;return x};
function requestHeaders(headers){return {...(headers||{}),'X-App-Token':token,'X-Data-Epoch':dataEpoch}}
async function api(path,options={}){options.headers=requestHeaders(options.headers);let r=await fetch(path,options);let data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');if(options.method&&!['/api/register/query','/api/register/export','/api/quality/query'].includes(path)&&typeof notifyBackupProtection==='function')notifyBackupProtection();return data}
function message(text,error=false){const box=$('#message');box.className=text?(error?'error':'info'):'';box.textContent=text||''}
function showRestoreWarning(warning){
 const banner=$('#restore-evidence-warning');banner.hidden=!warning;banner.replaceChildren();
 try{if(warning)sessionStorage.setItem('inspection-restore-warning',warning);else sessionStorage.removeItem('inspection-restore-warning')}catch{}
 if(!warning)return;
 banner.append(el('span',warning+' '));
 const dismiss=el('button','Dismiss warning','secondary');dismiss.type='button';dismiss.onclick=()=>showRestoreWarning('');
 banner.append(dismiss);
}
try{showRestoreWarning(sessionStorage.getItem('inspection-restore-warning'))}catch{}

function cancelRegisterSearch(){
 if(registerSearchTimer!==null)clearTimeout(registerSearchTimer);registerSearchTimer=null;
 registerRequest?.abort();registerRequest=null;registerGeneration++;
}
async function loadReconciliationRemarks(){
 const current=assets;
 if(remarksRequest?.assets===current)return remarksRequest.promise;
 const promise=api('/api/assets?summary=remarks').then(rows=>{
  if(current===assets)for(const asset of current)asset.notes=rows[asset.id]||[];
 }).catch(error=>{if(remarksRequest?.assets===current)remarksRequest=null;throw error});
 remarksRequest={assets:current,promise};return promise;
}
function show(view, recordHistory=true){
 const changed = view !== activeView;
 if (recordHistory && changed && typeof history !== 'undefined') history.pushState(null,'','#'+view);
 activeView=view;
 if (changed && typeof window !== 'undefined') window.scrollTo(0,0);
 if(typeof updateWorkspaceNavigation==='function')updateWorkspaceNavigation(view);
 if(view!=='assets')cancelRegisterSearch();
 if(view==='reconciliation'){
  const screen=$('#reconciliation');screen.inert=true;screen.setAttribute('aria-busy','true');
  initialLoad.then(loadReconciliationRemarks).then(()=>{if(activeView===view&&typeof renderRecon==='function')renderRecon()})
   .catch(err=>{if(activeView===view)message('Could not load master remarks: '+err.message,true)})
   .finally(()=>{screen.inert=false;screen.removeAttribute('aria-busy')});
 }
 for(const s of document.querySelectorAll('main > section'))s.hidden=s.id!==view;for(const b of document.querySelectorAll('nav button[data-view]')){const selected=b.dataset.view===view;b.classList.toggle('active',selected);if(selected)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}message('');if(view==='assets')renderAssets();if(view==='yearly')renderYearly();if(view==='dashboard')renderDashboard();if(view==='import'){loadBackups();if(typeof loadStoredData==='function')loadStoredData();if(typeof loadBackupStatus==='function'){loadBackupStatus();loadStagedImports();loadImportHistory();renderImportProgress()}};if(view==='quality'&&typeof loadQuality==='function')loadQuality()}
document.querySelectorAll('nav button[data-view]').forEach(b=>b.onclick=()=>show(b.dataset.view));
function restoreView(){
 const view=location.hash.slice(1);
 const knownViews=Array.from(document.querySelectorAll('nav [data-view]'),button=>button.dataset.view);
 show(knownViews.includes(view)?view:'dashboard',false);
}
if(typeof window!=='undefined') window.addEventListener('popstate',restoreView);
const currentMonth=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`};
function addMonths(month,n){const [y,m]=month.split('-').map(Number);const d=new Date(y,m-1+n,1);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`}
function due(i){return i.next_inspection_month||i.scheduling_condition||'—'}
function active(a){return a.record_status!=='Archived'}
function applicable(i){return String(i.applicable).toLowerCase()==='yes'}
function scopeNeedsDecision(i){return String(i?.applicable).toLowerCase()==='review'}
async function load(){serverVisibleRows=null;assets=await api('/api/assets?summary=overview');if(activeView==='reconciliation')await loadReconciliationRemarks();const current=$('#sheet').value;const values=[...new Set(assets.map(a=>a.source_sheet).filter(Boolean))].sort();$('#sheet').replaceChildren(el('option','All source sheets'));$('#sheet').firstChild.value='';for(const x of values){let o=el('option',x);o.value=x;$('#sheet').append(o)}{let manual=el('option','Manual');manual.value='__manual__';$('#sheet').append(manual)}$('#sheet').value=current;const yearSheet=$('#year-sheet'),previousYearSheet=yearSheet.value;yearSheet.replaceChildren(el('option','All source sheets'));yearSheet.firstChild.value='';for(const value of values){const option=el('option',value);option.value=value;yearSheet.append(option)}if(assets.some(a=>!a.source_sheet)){const option=el('option','Manual');option.value='__manual__';yearSheet.append(option)}yearSheet.value=previousYearSheet;for(const [selector,key] of [['#family','family'],['#service','service_status_original']]){const select=$(selector),previous=select.value;while(select.options.length>1)select.remove(1);for(const value of [...new Set(assets.map(a=>a[key]).filter(Boolean))].sort()){let option=el('option',value);option.value=value;select.append(option)}select.value=previous}if(activeView==='dashboard')renderDashboard();if(activeView==='yearly')renderYearly()}
function renderDashboard(){
 const empty=assets.length===0;
 $('#dashboard-loading').hidden=true;
 $('#first-use').hidden=!empty;
 for(const id of ['schedule-heading','dashboard-summary','dashboard-work'])$('#'+id).hidden=empty;
 if(empty)return;
 const now=currentMonth();
 const end=$('#period').value==='custom'?($('#custom-end').value||now):addMonths(now,Number($('#period').value));
 const counts={due:0,upcoming:0,undated:0,review:0,overdueOSI:0,overdueInternal:0};
 const dueRows=[],pendingRows=[],conditionRows=[];
 const activeAssets=assets.filter(active);
 const sheets=new Map();
 for(const asset of activeAssets){
  const sheet=asset.source_sheet||'Manual';
  sheets.set(sheet,(sheets.get(sheet)||0)+1);
  for(const inspection of asset.inspections||[]){
   if(scopeNeedsDecision(inspection)||(applicable(inspection)&&inspection.review_status==='Review')){
    counts.review++;
    pendingRows.push([asset,inspection]);
    continue;
   }
   if(!applicable(inspection))continue;
   const month=inspection.next_inspection_month;
   if(!month){
    counts.undated++;
    const queue=inspection.scheduling_condition?.trim()?conditionRows:pendingRows;
    queue.push([asset,inspection]);
    continue;
   }
   if(month<now){
    if(inspection.inspection_type==='OSI')counts.overdueOSI++;
    else if(inspection.inspection_type==='Internal')counts.overdueInternal++;
   }else if(month===now)counts.due++;
   else if(month<=end)counts.upcoming++;
   else continue;
   dueRows.push([month,asset,inspection]);
  }
 }
 const summary=$('#sheet-summary');
 summary.replaceChildren();
 for(const name of [...sheets.keys()].sort()){
  const button=el('button',name+' · '+sheets.get(name));
  button.onclick=()=>{selectSourceSheet(name==='Manual'?'__manual__':name);show('assets')};
  summary.append(button);
 }
 const cards=$('#cards');
 cards.replaceChildren();
 const metrics=[
  ['Overdue OSI','overdueOSI'],['Overdue internal','overdueInternal'],['Due this month','due'],
  ['Upcoming','upcoming'],['No set date','undated'],['Needs review','review']
 ];
 for(const [label,key] of metrics){
  const card=el('button',null,'card '+key);
  card.type='button';
  card.append(el('span',label,'card-label'),el('strong',counts[key].toLocaleString()),el('span','View matching assets','sr-only'));
  card.onclick=()=>openSchedule(key==='review'?'inspectionReview':key);
  cards.append(card);
 }
 function openSchedule(filter){
  onlyRecentRecon=false;onlyConfirmedRecon=false;assetPage=1;
  for(const id of ['search','sheet','family','service','review-filter','group-assets'])$('#'+id).value='';
  $('#status').value='active';$('#due-filter').value=filter;
  show('assets');
 }
 dueRows.sort((a,b)=>a[0].localeCompare(b[0]));const overview=$('#overview-strip');overview.replaceChildren();
 const scheduled=activeAssets.reduce((n,a)=>n+(a.inspections||[]).filter(i=>applicable(i)&&i.review_status!=='Review'&&i.next_inspection_month).length,0);
 for(const [value,label] of [[activeAssets.length,'Active assets'],[scheduled,'Dated inspections'],[new Set(activeAssets.map(a=>a.source_sheet).filter(Boolean)).size,'Source sheets']]){const item=el('div',null,'overview-item');item.append(el('strong',value.toLocaleString()),el('span',label));overview.append(item)}
 overview.append(el('span',new Date().toLocaleDateString(undefined,{month:'long',year:'numeric'}),'overview-date'));
 const area=$('#dashboard-list');area.replaceChildren();
const overdue=dueRows.filter(([d])=>d<now), upcoming=dueRows.filter(([d])=>d>=now);
if(typeof renderMonthlyWorkload==='function')renderMonthlyWorkload(upcoming,now,end);
const agePanel=$('#aging-panel');agePanel.hidden=!overdue.length;agePanel.replaceChildren();const ageHead=el('div',null,'aging-head');ageHead.append(el('h2','Overdue by scheduled month'),el('p','Each count is an inspection. Select a range to see the assets.'));agePanel.append(ageHead);const ageGrid=el('div',null,'aging-grid');for(const [label,key,min,max] of [['1–3 months','age1',1,3],['4–6 months','age2',4,6],['7–12 months','age3',7,12],['13+ months','age4',13,Infinity]]){const count=overdue.filter(([d])=>{const age=overdueAgeMonths(d,now);return age>=min&&age<=max}).length,b=el('button',null,'aging-card');b.type='button';b.append(el('strong',count.toLocaleString()),el('span',label));b.onclick=()=>openSchedule(key);ageGrid.append(b)}agePanel.append(ageGrid);

const grid=el('div',null,'queue-grid');grid.append(queuePanel('Overdue inspections','Past their scheduled inspection month.',overdue),queuePanel('Due & upcoming','Scheduled within your selected period.',upcoming));area.append(queuePanel('Needs a closer look','Check the flagged details before scheduling these inspections.',pendingRows.map(([a,i])=>[i.next_inspection_month,a,i]).sort((a,b)=>Number(b[2].review_status==='Review')-Number(a[2].review_status==='Review')),{attention:true}),grid);
const assetProblems=activeAssets.filter(a=>a.asset_review_reasons?.length);if(assetProblems.length)area.append(assetReviewPanel(assetProblems));
if(!activeAssets.length)area.append(el('p','All assets are archived. In the master register, choose More filters and grouping, then Archived only.','empty-state'));
else if(!overdue.length&&!upcoming.length&&!pendingRows.length&&!assetProblems.length&&!conditionRows.length)area.append(el('p','No inspections or asset checks in this worklist.','empty-state'));
if(conditionRows.length)area.append(queuePanel('Scheduled by condition','These schedules pass data checks; their recorded conditions remain visible.',conditionRows.map(([a,i])=>[null,a,i])));
}
function assetReviewPanel(records){
 const panel=el('div',null,'queue-panel'),heading=el('div',null,'queue-head');heading.append(el('h2','Asset details needing checking'),el('span',records.length,'queue-count'));panel.append(heading,el('p','Check these asset details. Valid inspection dates still appear in the schedule.'));
 const visible=records.slice(0,100),navigationRows=visible.map(asset=>({assetId:asset.id}));
 for(const [index,asset] of visible.entries()){const row=el('div',null,'backup-row'),open=el('button','Open '+assetDisplayName(asset),'secondary');open.onclick=()=>openEditor(asset.id,{attentionNavigation:{rows:navigationRows,index,attention:false}});row.append(el('p',assetDisplayName(asset)+' · '+asset.asset_review_reasons.join('; ')),open);panel.append(row)}
 if(records.length>100)panel.append(el('p','Showing the first 100 assets. Use the register review filter to see all entries.'));
 return panel;
}
function inspectionAttention(i){
 if(scopeNeedsDecision(i))return {kind:'review',label:'Scope decision required',detail:i.review_reason||'Confirm whether this inspection applies.',original:i.next_original||i.last_original||''};
 if(i.review_status==='Review')return {kind:'review',label:'Needs review',detail:i.review_reason||'Check the imported inspection information.',original:i.next_original||i.last_original||''};
 const condition=String(i.scheduling_condition||'').trim();
 if(condition&&!/^dated$/i.test(condition))return {kind:'condition',label:condition,detail:'No scheduled month; a scheduling condition is recorded.',original:i.next_original||''};
 return {kind:'undated',label:'No scheduled date',detail:'No next inspection month is recorded.',original:i.next_original||''};
}
function viewDashboardAttention(){for(const id of ['search','sheet','family','service','review-filter','group-assets'])$('#'+id).value='';$('#status').value='active';$('#due-filter').value='attention';onlyRecentRecon=false;onlyConfirmedRecon=false;assetPage=1;show('assets')}
function inspectionBadge(i){
 if(scopeNeedsDecision(i))return el('span','Applicability needs checking','badge review');
 if(!i||!applicable(i))return el('span','Not applicable','muted');
 const d=i.next_inspection_month, now=currentMonth();
 const state=i.review_status==='Review'?'review':!d?'none':d<now?'overdue':d===now?'due':'upcoming';
 const text=i.review_status==='Review'?'Needs review':!d?(i.scheduling_condition||'No date'):d;
 const label=state==='overdue'?' · Overdue':state==='due'?' · Due now':'';
 const badge=el('span',text+label,'badge '+state);
 badge.title=({overdue:'Overdue',due:'Due this month',upcoming:'Scheduled',review:'Needs review',none:'No scheduled month'})[state];
 return badge;
}
function enableAssetRow(row,id,onOpen){
 row.classList.add('clickable-asset-row');
 row.onclick=event=>{if(!event.target.closest('button,input,select,textarea,a,label')){if(onOpen)onOpen();else openEditor(id)}};
}
function queuePanel(title,description,rows,options={}){
 const panel=el('div',null,'queue-panel'),head=el('div',null,'queue-head'),text=el('div');
 text.append(el('h2',title),el('p',description));head.append(text,el('span',rows.length,'queue-count'));if(options.attention){panel.classList.add('attention-queue');const action=el('button','View in register','secondary');action.type='button';action.onclick=viewDashboardAttention;head.append(action)}panel.append(head);
 if(!rows.length){panel.hidden=true;return panel}
 const wrap=el('div',null,'table-wrap queue-scroll'),table=el('table'),thead=el('thead'),header=el('tr');
 for(const label of (options.attention?['Asset','Inspection','What needs attention','']:['Asset','Inspection','Schedule','']))header.append(el('th',label));thead.append(header);table.append(thead);
 const body=el('tbody');
 const visibleRows=rows.slice(0,100),attentionRows=visibleRows.map(([,asset,inspection])=>({assetId:asset.id,inspectionType:inspection.inspection_type}));
 for(const [index,[,a,i]] of visibleRows.entries()){const tr=el('tr'),open=()=>openEditor(a.id,{inspectionType:i.inspection_type,attention:!!options.attention,attentionNavigation:{rows:attentionRows,index,attention:!!options.attention}});enableAssetRow(tr,a.id,open);tr.append(el('td',assetDisplayName(a)),el('td',i.inspection_type));const status=el('td');if(options.attention){const issue=inspectionAttention(i);tr.classList.add('attention-row','attention-'+issue.kind);status.append(el('span',issue.label,'badge attention-badge '+issue.kind),el('span',issue.detail,'attention-detail'))}else status.append(inspectionBadge(i));const action=el('td'),b=el('button',options.attention?'Inspect':'Open');b.setAttribute('aria-label',(options.attention?'Inspect ':'Open ')+assetDisplayName(a)+' · '+i.inspection_type);b.onclick=open;action.append(b);tr.append(status,action);body.append(tr)}
 table.append(body);wrap.append(table);panel.append(wrap);
 if(rows.length>100)panel.append(el('p','Showing the first 100 inspections. Use Assets to see all matching records.','muted'));
 return panel;
}
function selectSourceSheet(value){
 onlyRecentRecon=false;onlyConfirmedRecon=false;
 for(const id of ['search','family','service','due-filter','review-filter'])$('#'+id).value='';
 $('#sheet').value=value;$('#status').value='active';assetPage=1;renderAssets();
}
function renderSheetShortcuts(){
 const root=$('#register-sheets');root.replaceChildren();
 const counts=new Map();let total=0;
 for(const a of assets){if(!active(a))continue;const key=a.source_sheet||'__manual__';counts.set(key,(counts.get(key)||0)+1);total++}
 for(const option of $('#sheet').options){
  const count=option.value?(counts.get(option.value)||0):total;
  if(option.value==='__manual__'&&!count)continue;
  const b=el('button',null,'sheet-tab');b.type='button';
  b.append(el('span',option.value?option.textContent:'All assets'),el('span',count.toLocaleString(),'sheet-count'));
  b.classList.toggle('active',$('#sheet').value===option.value);b.setAttribute('aria-pressed',String($('#sheet').value===option.value));
  b.onclick=()=>selectSourceSheet(option.value);root.append(b);
 }
}

function overdueAgeMonths(due,now){
 if(!due||due>=now)return null;
 const [y,m]=due.split('-').map(Number),[cy,cm]=now.split('-').map(Number);
 return (cy-y)*12+cm-m;
}
function matchesSchedulingCondition(inspection,filter){
 const condition=String(inspection.scheduling_condition||'').trim().toLowerCase();
 return filter==='shutdown'?condition==='at next shutdown':filter==='evaluation'?condition==='awaiting evaluation':false;
}
function matchesAssetSearch(asset,query){
 const text=[asset.name,asset.tag_original,asset.asset_number_original,asset.oracle_description,asset.source_sheet,asset.location_from,asset.source_group,asset.field,asset.plant,asset.pack_original].map(x=>String(x||'').toLowerCase()).join(' ');
 const tokens=String(query||'').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
 return tokens.every(token=>{const variants=['compressor','compressors','compress','comp','com'].includes(token)?['compressor','compress','comp','com']:['turbine','turbines','turb'].includes(token)?['turbine','turb']:['generator','generators','gen'].includes(token)?['generator','gen']:[token];return variants.some(v=>text.includes(v))});
}
function paginateAssets(items,page,size){
 const pages=Math.max(1,Math.ceil(items.length/size)),current=Math.min(Math.max(1,page),pages);
 return {rows:items.slice((current-1)*size,current*size),page:current,pages};
}
function matches(a){if(onlyRecentRecon&&!recentReconUpdates[a.id])return false;if(onlyConfirmedRecon&&!confirmedReconHighlights[a.id])return false;const q=$('#search').value.toLowerCase(),sheet=$('#sheet').value,s=$('#status').value;const family=$('#family').value,service=$('#service').value,review=$('#review-filter').value,dueFilter=$('#due-filter').value;const now=currentMonth(),end=$('#period').value==='custom'?($('#custom-end').value||now):addMonths(now,Number($('#period').value));const matchesDue=!dueFilter||(dueFilter==='attention'&&!!a.asset_review_reasons?.length)||(a.inspections||[]).some(i=>{if(dueFilter==='inspectionReview')return scopeNeedsDecision(i)||(applicable(i)&&i.review_status==='Review');if(dueFilter==='attention'&&scopeNeedsDecision(i))return true;if(!applicable(i))return false;if(dueFilter==='attention')return i.review_status==='Review'||(!i.next_inspection_month&&!String(i.scheduling_condition||'').trim());if(dueFilter==='shutdown'||dueFilter==='evaluation')return matchesSchedulingCondition(i,dueFilter);if(i.review_status==='Review')return false;const d=i.next_inspection_month,age=overdueAgeMonths(d,now);if(dueFilter.startsWith('age'))return age!==null&&(dueFilter==='age1'?age<=3:dueFilter==='age2'?age>=4&&age<=6:dueFilter==='age3'?age>=7&&age<=12:age>=13);return dueFilter==='undated'?!d:dueFilter.startsWith('overdue')?!!d&&d<now&&(dueFilter==='overdue'||(dueFilter==='overdueOSI'?i.inspection_type==='OSI':i.inspection_type==='Internal')):dueFilter==='due'?d===now:!!d&&d>now&&d<=end});const needsReview=a.quality_status==='Needs checking'||(a.review_items||[]).some(x=>x.review_status==='Review')||(a.inspections||[]).some(x=>x.review_status==='Review');return matchesDue&&(!sheet||(sheet==='__manual__'?!a.source_sheet:a.source_sheet===sheet))&&(!family||a.family===family)&&(!service||a.service_status_original===service)&&(!review||(review==='review'?needsReview:!needsReview))&&(s==='all'||(s==='active'?active(a):!active(a)))&&matchesAssetSearch(a,q)}
function groupAssetRows(records,key){
 if(!key)return [{label:'',assets:records}];
 const groups=new Map();for(const asset of records){const label=String(asset[key]||'').trim()||'Unspecified';if(!groups.has(label))groups.set(label,[]);groups.get(label).push(asset)}
 return [...groups].sort((a,b)=>a[0]==='Unspecified'?1:b[0]==='Unspecified'?-1:a[0].localeCompare(b[0],undefined,{numeric:true})).map(([label,assets])=>({label,assets}));
}
function visibleAssetRows(){if(serverVisibleRows)return serverVisibleRows;const records=groupAssetRows(assets.filter(matches),$('#group-assets').value).flatMap(group=>group.assets);const result=paginateAssets(records,assetPage,shown);assetPage=result.page;return result.rows}
function registerFilters(){
 const now=currentMonth();
 return {
  sort:registerSort.key,descending:registerSort.descending,
  search:$('#search').value,sheet:$('#sheet').value,family:$('#family').value,service:$('#service').value,
  due:$('#due-filter').value,review:$('#review-filter').value,status:$('#status').value,group:$('#group-assets').value,
  current:now,end:$('#period').value==='custom'?($('#custom-end').value||now):addMonths(now,Number($('#period').value)),
  ids:onlyRecentRecon?Object.keys(recentReconUpdates):onlyConfirmedRecon?Object.keys(confirmedReconHighlights):null
 };
}
async function renderAssets(){cancelRegisterSearch();const generation=registerGeneration;const request=new AbortController();registerRequest=request;renderSheetShortcuts();if(typeof renderActiveFilters==='function')renderActiveFilters();let page;try{page=await api('/api/register/query',{method:'POST',signal:request.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({...registerFilters(),compact:true,page:assetPage,size:shown})});if(generation!==registerGeneration)return;serverVisibleRows=page.rows;assetPage=page.page}catch(error){if(generation===registerGeneration&&error.name!=='AbortError')message(error.message,true);return}finally{if(registerRequest===request)registerRequest=null}$('#asset-count').textContent=`${page.total} ${page.total===1?'asset':'assets'}`+(onlyRecentRecon?' · showing last reconciliation update':onlyConfirmedRecon?' · showing confirmed reconciliation matches':'');const body=$('#asset-rows');body.replaceChildren();let lastGroup=null;const visible=visibleAssetRows(),navigationRows=visible.map(asset=>({assetId:asset.id}));for(const [index,a] of visible.entries()){const groupKey=$('#group-assets').value,groupLabel=groupKey?(String(a[groupKey]||'').trim()||'Unspecified'):'';if(groupKey&&groupLabel!==lastGroup){const row=el('tr',null,'asset-group'),cell=el('th',groupLabel);cell.colSpan=8;cell.scope='rowgroup';row.append(cell);body.append(row);lastGroup=groupLabel}let tr=el('tr');const open=()=>openEditor(a.id,{attentionNavigation:{rows:navigationRows,index,attention:false}});enableAssetRow(tr,a.id,open);if(recentReconUpdates[a.id])tr.classList.add('recon-updated-row');if(confirmedReconHighlights[a.id])tr.classList.add('recon-confirmed-row');const pick=el('td'),box=el('input');box.type='checkbox';box.checked=selectedAssets.has(a.id);box.setAttribute('aria-label','Select '+assetDisplayName(a));box.onchange=()=>{if(box.checked)selectedAssets.add(a.id);else selectedAssets.delete(a.id);updateSelectionBar()};pick.append(box);tr.append(pick);let osi=(a.inspections||[]).find(i=>i.inspection_type==='OSI'),int=(a.inspections||[]).find(i=>i.inspection_type==='Internal');const identity=el('td',null,'asset-identity');identity.append(el('span',assetDisplayName(a),'asset-name'),el('span',[a.family,a.location_from,assetDisplayName(a)!==a.name?'Name missing · source row '+(a.source_row||'—'):''].filter(Boolean).join(' · '),'asset-context'));if(a.quality_status)identity.append(el('span',a.quality_status,'badge '+(a.quality_status==='Passed checks'?'upcoming':'review')));if(recentReconUpdates[a.id])identity.append(el('span','Updated by reconciliation','recon-updated-label'));if(confirmedReconHighlights[a.id])identity.append(el('span',confirmedReconHighlights[a.id].some(r=>Object.keys(r.changes||{}).length)?'Match confirmed · selected changes not applied':'Match confirmed · no pending changes','recon-pending-label'));tr.append(identity);
 for(const [label,value] of [['Tag',a.tag_original||a.asset_number_original],['Source',a.source_sheet],['Service',a.service_status_original]]){
  const cell=el('td',value||'—');cell.dataset.label=label;tr.append(cell);
 }
 for(const [label,inspection] of [['OSI next',osi],['Internal next',int]]){
  const cell=el('td');cell.dataset.label=label;cell.append(inspectionBadge(inspection));tr.append(cell);
 }
 let td=el('td');let b=el('button','Open');b.setAttribute('aria-label','Open '+assetDisplayName(a));b.onclick=open;td.append(b);tr.append(td);body.append(tr)}if(!page.total){let row=el('tr'),cell=el('td',assets.length ? 'No assets match the current filters. Adjust or reset filters.' : 'Your register is empty. Import a workbook or create an asset to get started.','empty-state');cell.colSpan=8;row.append(cell);body.append(row)}assetPage=page.page;$('#page-info').textContent=`Page ${page.page} of ${page.pages}`;$('#page-prev').disabled=page.page===1;$('#page-next').disabled=page.page===page.pages;updateSelectionBar()}
$('#search').addEventListener('input',()=>{
 assetPage=1;cancelRegisterSearch();
 registerSearchTimer=setTimeout(()=>{if(activeView==='assets')renderAssets()},180);
});
for(const id of ['sheet','family','service','due-filter','review-filter','status','group-assets'])$('#'+id).addEventListener('input',()=>{assetPage=1;renderAssets()});$('#page-size').onchange=()=>{shown=Number($('#page-size').value);assetPage=1;renderAssets()};$('#page-prev').onclick=()=>{assetPage--;renderAssets()};$('#page-next').onclick=()=>{assetPage++;renderAssets()};$('#period').onchange=()=>{$('#custom-label').hidden=$('#period').value!=='custom';localStorage.setItem('inspection-period',$('#period').value);renderDashboard()};const customMonth=monthEntry('Through month','',()=>{if($('#custom-end').checkValidity())renderDashboard()},'custom-end');$('#custom-end-host').append(customMonth.wrap);$('#period').value=localStorage.getItem('inspection-period')||'3';$('#custom-label').hidden=$('#period').value!=='custom';
function yearlyRows(records,year,sheet,type,carry=false){
 const rows=[];
 for(const a of records){if(!active(a)||(sheet&&(sheet==='__manual__'?!!a.source_sheet:a.source_sheet!==sheet)))continue;
  for(const i of a.inspections||[])if(applicable(i)&&i.review_status!=='Review'&&(!type||i.inspection_type===type)&&(String(i.next_inspection_month||'').startsWith(year+'-')||(carry&&!!i.next_inspection_month&&i.next_inspection_month<year+'-01')))rows.push([i.next_inspection_month,a,i]);
 }
 return rows.sort((a,b)=>a[0].localeCompare(b[0]));
}
function yearlyOmissions(records,year,sheet,type,carry=false){const omissions=[];for(const asset of records){if(!active(asset)||(sheet&&(sheet==='__manual__'?!!asset.source_sheet:asset.source_sheet!==sheet)))continue;for(const inspection of asset.inspections||[]){if((!applicable(inspection)&&!scopeNeedsDecision(inspection))||(type&&inspection.inspection_type!==type))continue;const due=inspection.next_inspection_month;const reason=scopeNeedsDecision(inspection)?'Scope decision required':inspection.review_status==='Review'?'Needs review':!due?'No next month / scheduling condition':due<year+'-01'&&!carry?'Due before selected year; carry-over is off':due>year+'-12'?'Due after selected year':null;if(reason)omissions.push({asset_id:asset.id,name:asset.name,type:inspection.inspection_type,due:due||inspection.scheduling_condition||'',reason})}}return omissions}
function yearlyExportContext(){
 const year=$('#year').value,sheet=$('#year-sheet').value,type=$('#year-type').value,carry=$('#year-carry').checked;
 const source=sheet==='__manual__'?'Manual':sheet||'All source sheets';
 const scope=[year,source,type||'All inspection types',carry?'Earlier inspections included':'Earlier inspections excluded',new Date().toLocaleString()].join(' · ');
 return {scope,omissions:yearlyOmissions(assets,year,sheet,type,carry)};
}

let yearPage=1;
const yearPageSize=100;
function yearlyDistribution(rows,year){
 const counts=Array(12).fill(0);
 let earlier=0;
 for(const [month] of rows){
  if(month<year+'-01')earlier++;
  else counts[Number(month.slice(5))-1]++;
 }
 return {counts,earlier};
}
function renderYearly(printing=false){
 const year=$('#year').value,out=$('#yearly-list');
 const valid=/^\d{4}$/.test(year)&&Number(year)>=1900;
 for(const id of ['year-csv','year-xlsx','print-year'])$('#'+id).disabled=!valid;
 out.replaceChildren();
 if(!valid){
  out.append(el('p','Enter a four-digit planning year from 1900 to 9999.','error'));
  return;
 }
 const rows=yearlyRows(assets,year,$('#year-sheet').value,$('#year-type').value,$('#year-carry').checked);
 const {scope,omissions}=yearlyExportContext();
 const {counts,earlier}=yearlyDistribution(rows,year);
 const total=rows.length-earlier;
 const caption=el('div',null,'plan-caption');
 caption.append(el('h2',total.toLocaleString()+' scheduled in '+year+(earlier?' · '+earlier.toLocaleString()+' earlier':'')),el('span','Select a month to jump to its first inspection.'));
 out.append(caption,el('p',scope,'print-scope'));
 const months=el('div',null,'plan-months');
 const maximum=Math.max(...counts,1);
 let offset=earlier;
 const page=paginateAssets(rows,yearPage,yearPageSize);
 yearPage=page.page;
 function jump(index){
  yearPage=Math.floor(index/yearPageSize)+1;
  renderYearly();
  const row=$('#plan-row-'+index);
  row.querySelector('button').focus({preventScroll:true});
  row.scrollIntoView({block:'center'});
 }
 for(const [index,count] of counts.entries()){
  const button=el('button',null,'secondary'),first=offset;
  button.type='button';
  button.disabled=!count;
  const month=new Date(Number(year),index,1);
  const bar=el('span',null,'month-volume');
  bar.style.height=(count/maximum*100)+'%';
  const shortMonth=el('span',month.toLocaleString('en',{month:'short'}));
  shortMonth.setAttribute('aria-hidden','true');
  const spokenMonth=month.toLocaleString('en',{month:'long'})+(count===1?' inspection':' inspections');
  button.append(el('strong',count.toLocaleString()),bar,shortMonth,el('span',spokenMonth,'sr-only'));
  button.onclick=()=>jump(first);
  months.append(button);
  offset+=count;
 }
 out.append(months);
 if(omissions.length){
  const details=el('details',null,'omitted-plan'),list=el('div');
  details.append(el('summary',omissions.length.toLocaleString()+' outside the schedule · See reasons'),list);
  let shown=0;
  const more=el('button','Show more','secondary');
  function appendOmissions(){
   more.remove();
   for(const item of omissions.slice(shown,shown+100)){
    list.append(el('p',[item.name,item.type,item.due||'No next month',item.reason].join(' · ')));
    shown++;
   }
   if(shown<omissions.length)list.append(more);
  }
  details.ontoggle=()=>{if(details.open&&!shown)appendOmissions()};
  more.onclick=appendOmissions;
  out.append(details);
 }
 if(page.pages>1&&!printing){
  const pager=el('div',null,'pagination');
  const previous=el('button','Previous','secondary'),next=el('button','Next','secondary');
  previous.disabled=page.page===1;next.disabled=page.page===page.pages;
  const range=el('span','Page '+page.page+' of '+page.pages+' · Printing and exports include all pages');
  range.setAttribute('role','status');
  previous.onclick=()=>jump((page.page-2)*yearPageSize);
  next.onclick=()=>jump(page.page*yearPageSize);
  pager.append(previous,range,next);
  out.append(pager);
 }
 const wrap=el('div',null,'table-wrap'),table=el('table'),head=el('thead'),heading=el('tr'),body=el('tbody');
 for(const title of ['Month','Asset','Inspection','Source sheet','Action'])heading.append(el('th',title));
 head.append(heading);table.append(head);
 const navigationRows=printing?[]:rows.map(([,asset,inspection])=>({assetId:asset.id,inspectionType:inspection.inspection_type}));
 const start=printing?0:(page.page-1)*yearPageSize;
 for(const [local,[month,asset,inspection]] of (printing?rows:page.rows).entries()){
  const index=start+local,row=el('tr');
  row.id='plan-row-'+index;
  for(const text of [month,assetDisplayName(asset),inspection.inspection_type,asset.source_sheet||'Manual'])row.append(el('td',text));
  if(!printing){
   const open=()=>openEditor(asset.id,{inspectionType:inspection.inspection_type,attentionNavigation:{rows:navigationRows,index,attention:false}});
   enableAssetRow(row,asset.id,open);
   const cell=el('td'),button=el('button','Open');
   button.setAttribute('aria-label','Open '+assetDisplayName(asset)+' · '+inspection.inspection_type);
   button.onclick=open;cell.append(button);row.append(cell);
  }
  body.append(row);
 }
 if(!rows.length){
  const row=el('tr'),cell=el('td','No scheduled inspections match this year and these filters.','empty-state');
  cell.colSpan=5;row.append(cell);body.append(row);
 }
 table.append(body);wrap.append(table);out.append(wrap);
}
$('#year').value=new Date().getFullYear();
for(const id of ['year','year-sheet','year-type','year-carry'])$('#'+id).addEventListener('input',()=>{yearPage=1;renderYearly()});
window.addEventListener('beforeprint',()=>{if(activeView==='yearly')renderYearly(true)});
window.addEventListener('afterprint',()=>{if(activeView==='yearly')renderYearly()});


function monthEntry(label,value,onchange,id,trackDraft=false){
 const wrap=el('div',null,'month-entry'),control=el('div',null,'month-entry-control'),inputLabel=el('label',label,'month-entry-label'),input=el('input'),toggle=el('button','▦','month-picker-toggle'),hint=el('small','Type a month as YYYY-MM or pick a month. No day is recorded.','month-entry-hint'),error=el('small','','month-entry-error'),picker=el('div',null,'month-picker'),header=el('div',null,'month-picker-header'),previous=el('button','‹','month-picker-previous'),yearLabel=el('strong','','month-picker-year'),next=el('button','›','month-picker-next'),grid=el('div',null,'month-picker-grid');
 const months=[['01','January','Jan'],['02','February','Feb'],['03','March','Mar'],['04','April','Apr'],['05','May','May'],['06','June','Jun'],['07','July','Jul'],['08','August','Aug'],['09','September','Sep'],['10','October','Oct'],['11','November','Nov'],['12','December','Dec']],monthButtons=[];let touched=false,dismissOutside=null;
 input.type='text';input.inputMode='numeric';input.placeholder='YYYY-MM';input.autocomplete='off';input.pattern='[0-9]{4}-(0[1-9]|1[0-2])';input.value=value??'';input.id=id||`month-entry-${++monthFieldSequence}`;hint.id=input.id+'-hint';error.id=input.id+'-error';input.setAttribute('aria-describedby',`${hint.id} ${error.id}`);input.setCustomValidity('');error.hidden=true;error.setAttribute('role','status');inputLabel.htmlFor=input.id;
 toggle.type='button';toggle.setAttribute('aria-label',`Open month picker for ${label}`);toggle.setAttribute('aria-haspopup','dialog');toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls',input.id+'-picker');picker.id=input.id+'-picker';picker.setAttribute('role','dialog');picker.setAttribute('aria-label',`Choose ${label}`);picker.hidden=true;
 previous.type='button';previous.setAttribute('aria-label','Previous year');next.type='button';next.setAttribute('aria-label','Next year');yearLabel.setAttribute('aria-live','polite');yearLabel.setAttribute('aria-atomic','true');header.append(previous,yearLabel,next);
 const parsed=/^(\d{4})-(0[1-9]|1[0-2])$/.exec(input.value),now=new Date(),currentYear=now.getFullYear(),currentMonth=String(now.getMonth()+1).padStart(2,'0');let pickerYear=parsed&&Number(parsed[1])>=1?Number(parsed[1]):currentYear,pickerMonth=parsed?.[2]||currentMonth;
 function validMonth(raw){return raw===''||(/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)&&Number(raw.slice(0,4))>=1)}
 function updateGrid(){yearLabel.textContent=`${months.find(([number])=>number===pickerMonth)?.[1]||'January'} ${pickerYear}`;previous.disabled=pickerYear<=1;next.disabled=pickerYear>=9999;for(const button of monthButtons){const selected=input.value===`${pickerYear}-${button.dataset.month}`;button.setAttribute('aria-pressed',String(selected));button.classList.toggle('selected',selected)}}
 function closePicker(restoreFocus=false){picker.hidden=true;toggle.setAttribute('aria-expanded','false');if(dismissOutside){document.removeEventListener('pointerdown',dismissOutside,true);dismissOutside=null}if(restoreFocus)toggle.focus()}
 function updateValue(){const valid=validMonth(input.value);input.setCustomValidity(valid?'':'Enter a month as YYYY-MM, for example 2026-03.');if(valid){input.removeAttribute('aria-invalid');error.textContent=''}else{input.setAttribute('aria-invalid','true');error.textContent=touched?'Use YYYY-MM, for example 2026-03.':''}error.hidden=valid||!touched;const match=/^(\d{4})-(0[1-9]|1[0-2])$/.exec(input.value);if(match&&Number(match[1])>=1){pickerYear=Number(match[1]);pickerMonth=match[2]}updateGrid();onchange(input.value||null);if(trackDraft&&typeof persistEditorDraft==='function')persistEditorDraft()}
 input.oninput=()=>{touched=true;if(trackDraft)editorDirty=true;updateValue()};input.onblur=()=>{touched=true;updateValue()};
 for(const [number,,shortName] of months){const button=el('button',shortName,'month-picker-month');button.type='button';button.dataset.month=number;button.onclick=()=>{input.value=`${pickerYear}-${number}`;pickerMonth=number;touched=true;if(trackDraft)editorDirty=true;if(typeof Event==='function'&&input.dispatchEvent)input.dispatchEvent(new Event('input',{bubbles:true}));else updateValue();closePicker(true)};grid.append(button);monthButtons.push(button)}
 function shiftYear(amount){pickerYear=Math.max(1,Math.min(9999,pickerYear+amount));updateGrid()}previous.onclick=()=>shiftYear(-1);next.onclick=()=>shiftYear(1);
 toggle.onclick=()=>{if(!picker.hidden){closePicker();return}const match=/^(\d{4})-(0[1-9]|1[0-2])$/.exec(input.value);if(match&&Number(match[1])>=1){pickerYear=Number(match[1]);pickerMonth=match[2]}else{pickerYear=currentYear;pickerMonth=currentMonth}updateGrid();picker.hidden=false;toggle.setAttribute('aria-expanded','true');dismissOutside=event=>{if(!wrap.contains(event.target))closePicker()};document.addEventListener('pointerdown',dismissOutside,true);monthButtons.find(button=>button.dataset.month===pickerMonth)?.focus()};
 picker.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();closePicker(true);return}const index=monthButtons.indexOf(document.activeElement);const movement={ArrowLeft:-1,ArrowRight:1,ArrowUp:-3,ArrowDown:3};if(index>=0&&movement[event.key]){event.preventDefault();monthButtons[(index+movement[event.key]+12)%12].focus()}else if(index>=0&&event.key==='Home'){event.preventDefault();monthButtons[0].focus()}else if(index>=0&&event.key==='End'){event.preventDefault();monthButtons[11].focus()}};
 updateGrid();control.append(input,toggle);wrap.append(inputLabel,control,hint,error,picker);picker.append(header,grid);return {wrap,input,label:inputLabel};
}
function field(parent,label,value,onchange,multiline=false){const change=onchange;onchange=v=>{change(v);if(typeof scheduleReviewRefresh==='function')scheduleReviewRefresh()};const choices=/^Applicable/.test(label)?['','Yes','No']:/^Record status/.test(label)?['Active','Archived']:null;if(!multiline&&!choices&&/^(?:Last inspection month|Next inspection month|Condition review-by month)(?: \(YYYY-MM\))?$/i.test(label)){const month=monthEntry(label,value,onchange,undefined,true);parent.append(month.wrap);return month.label}let l=el('label',label),input=el(choices?'select':multiline?'textarea':'input');if(choices){for(const choice of [...choices,...(value&&!choices.includes(value)?[value]:[])]){const option=el('option',choice==='Review'?'Confirm scope (review required)':choice||'Choose applicability');option.value=choice;input.append(option)}}input.value=value??'';input.oninput=()=>{editorDirty=true;onchange(input.value);if(typeof persistEditorDraft==='function')persistEditorDraft()};l.append(input);parent.append(l);return l}
function group(title){let g=el('div',null,'group');g.dataset.editorSection=['Identity and status','Location','Classification'].includes(title)?'0':/inspection/i.test(title)?'1':title==='Technical details'?'2':title.startsWith('Original source')?'4':'3';g.append(el('h3',title));let body=el('div',null,'field-grid');g.append(body);$('#fields').append(g);return body}
async function openEditor(id,options={}){$('#recon-master-apply')?.remove();const generation=++editorGeneration;$('#save-asset').disabled=editorSavePending||(typeof attentionNavigationPending!=='undefined'&&attentionNavigationPending);$('#fields').inert=editorSavePending||(typeof attentionNavigationPending!=='undefined'&&attentionNavigationPending);const loaded=id?structuredClone(await api('/api/assets/'+encodeURIComponent(id))):{name:'',family:'Flowline',inspections:[{inspection_type:'OSI',applicable:'Yes',last_inspection_month:null,next_inspection_month:null}],technical_details:[],notes:[],record_status:'Active'};if(generation!==editorGeneration)return;if(options.discardPreviousDraft&&typeof discardEditorDraft==='function')discardEditorDraft();editorDirty=false;editorDrafts=new Set();editing=loaded;$('#draft-status').textContent='';if(typeof offerEditorDraft==='function')offerEditorDraft();const editor=editing;if(id){try{const reviewed=await api('/api/assets/review-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(reviewPreviewPayload(editor))});if(generation!==editorGeneration||editing!==editor)return;applyReviewPreview(editor,reviewed)}catch(error){if(generation!==editorGeneration||editing!==editor)return;/* Saving still runs authoritative reconciliation. */}}$('#editor-title').textContent=id?assetDisplayName(editing):'New asset';$('#source').textContent=id?`Source: ${editing.source_sheet||'Manual'} · Row: ${editing.source_row||'—'} · ID: ${editing.id}`:'Enter a name and asset family.';$('#edit-error').textContent='';$('#fields').replaceChildren();const confirmedRows=options.reconciliationRows||confirmedReconHighlights[id]||[];let verification=null;if(id){try{verification=await api('/api/verification/'+encodeURIComponent(id));if(generation!==editorGeneration||editing!==editor)return}catch(error){if(generation!==editorGeneration||editing!==editor)return;$('#source').textContent+=' · Verification status unavailable';}}const initialTab=editorStartTab(options);const editorIssues=(options.issue?[options.issue]:[]);if(options.issue){const notice=el('p',(options.issue.severity==='blocking'?'Blocking issue: ':'Warning: ')+options.issue.message,'editor-issue');notice.dataset.editorSection=String(initialTab);notice.dataset.reviewRule=options.issue.rule_id||'';notice.dataset.reviewField=options.issue.field;$('#fields').append(notice)}let g=group('Identity and status');for(const [label,key] of [['Asset name','name'],['Asset family','family'],['Tag','tag_original'],['Asset number','asset_number_original'],['Location','location_from'],['Unit','unit_or_location_to'],['Field','field'],['Plant','plant'],['Group','source_group'],['Parent group','parent_group'],['Pack','pack_original'],['Oracle description','oracle_description'],['Service status','service_status_original'],['Record status (Active / Archived)','record_status']]){if(key==='location_from')g=group('Location');if(key==='source_group')g=group('Classification');const item=field(g,label,editing[key],v=>editing[key]=v);if(key==='name'||key==='family'){item.append(el('span',' Required','required-hint'));}decorateEditorField(item,key,verification,editorIssues,editing.version);if(key==='service_status_original'&&recentReconUpdates[id]?.asset?.[key]!==undefined&&recentReconUpdates[id].asset[key]===editing[key])markReconciliationField(item);if(key==='service_status_original')markPendingReconciliationField(item,confirmedRows,key)}let attentionGroup=null;for(const i of editing.inspections||[]){g=group(i.inspection_type+' inspection');if(i.inspection_type===options.inspectionType||options.issue?.field?.startsWith('inspections.'+i.inspection_type+'.'))attentionGroup=g.parentElement;if(options.attention&&i.inspection_type===options.inspectionType){attentionGroup.classList.add('inspection-attention-group');const issue=inspectionAttention(i),notice=el('div',null,'inspection-attention-notice');if(issue.kind==='review')notice.dataset.inspectionReview=i.inspection_type;notice.append(el('strong',issue.label),el('p',issue.detail));if(i.last_original)notice.append(el('p','Imported last inspection value: '+i.last_original));if(i.next_original)notice.append(el('p','Imported next inspection value: '+i.next_original));notice.append(el('p',issue.kind==='review'?'Correct the inspection fields, then save. Matching imported date warnings clear automatically.':'Check the scheduling condition and dates against the source, then save if you make changes.'));g.append(notice)}if(i.review_status==='Review'){const review=el('div');review.dataset.inspectionReview=i.inspection_type;review.append(el('p','Needs review: '+(i.review_reason||'Check the original data'),'error'));field(review,'Review status (clear after checking)',i.review_status,v=>i.review_status=v||null);g.append(review)}for(const [label,key] of [['Applicable (Yes / No)','applicable'],['Last inspection month (YYYY-MM)','last_inspection_month'],['Next inspection month (YYYY-MM)','next_inspection_month'],['Last inspection status','last_inspection_status'],['Scheduling condition','scheduling_condition'],['Condition review-by month','condition_review_by']]){const item=field(g,label,i[key],v=>i[key]=v||null);decorateEditorField(item,'inspections.'+i.inspection_type+'.'+key,verification,editorIssues,editing.version);if(recentReconUpdates[id]?.[i.inspection_type]?.[key]!==undefined&&recentReconUpdates[id][i.inspection_type][key]===i[key])markReconciliationField(item);markPendingReconciliationField(item,confirmedRows,key,i.inspection_type)}}if(!(editing.inspections||[]).some(i=>i.inspection_type==='Internal')){let b=el('button','Add internal inspection (tanks / vessels)');b.type='button';b.onclick=()=>{editorDirty=true;const i={inspection_type:'Internal',applicable:'Yes'};editing.inspections.push(i);let fields=group('Internal inspection');for(const [label,key] of [['Applicable (Yes / No)','applicable'],['Last inspection month (YYYY-MM)','last_inspection_month'],['Next inspection month (YYYY-MM)','next_inspection_month'],['Last inspection status','last_inspection_status'],['Scheduling condition','scheduling_condition'],['Condition review-by month','condition_review_by']])field(fields,label,i[key],v=>i[key]=v||null);b.remove();setupEditorTabs(1)};b.dataset.editorSection='1';$('#fields').append(b)}g=group('Technical details');if(!(editing.technical_details||[]).length)g.append(el('p','No technical details recorded.','muted'));for(const t of editing.technical_details||[]){const item=field(g,t.field_label,t.value,v=>t.value=v,true);decorateEditorField(item,'technical_details.'+t.field_id,verification,editorIssues,editing.version)}{const body=g;let b=el('button','Add technical field');b.type='button';b.className='secondary';b.onclick=()=>{editorDirty=true;let t={field_id:crypto.randomUUID(),field_label:'',value:''};editorDrafts.add(t.field_id);body.querySelector('.muted')?.remove();editing.technical_details??=[];editing.technical_details.push(t);field(body,'Field name','',v=>t.field_label=v);field(body,'Field value','',v=>t.value=v,true)};body.append(b)}g=group('Remarks and actions');for(const row of confirmedRows){for(const proposal of row.remarkPreviews||(row.changes?.remark?[{text:row.changes.remark,selected:!row.previewOnly}]:[])){const proposed=el('p',`${proposal.selected?'Selected remark, not applied':'Incoming remark for review, not applied'} · plan row ${row.row}: ${proposal.text}`,'recon-pending-field recon-pending-remark');g.append(proposed)}}if(!(editing.notes||[]).length)g.append(el('p','No remarks recorded.','muted'));const recentRemarks=new Set([...(recentReconUpdates[id]?.asset?.remarks||[]),recentReconUpdates[id]?.asset?.remark].filter(value=>value!==undefined));for(const [index,n] of (editing.notes||[]).entries()){const item=field(g,n.note_type,n.note_text,v=>n.note_text=v,true);decorateEditorField(item,'notes.'+n.note_id,verification,editorIssues,editing.version);if(recentRemarks.has(n.note_text))markReconciliationField(item)}{const body=g;let b=el('button','Add remark');b.type='button';b.className='secondary';b.onclick=()=>{editorDirty=true;let n={note_id:crypto.randomUUID(),note_type:'Remark',note_text:''};editorDrafts.add(n.note_id);body.querySelector('.muted')?.remove();editing.notes??=[];editing.notes.push(n);field(body,'Remark','',v=>n.note_text=v,true)};body.append(b)}if((editing.review_items||[]).some(item=>item.review_status==='Review')){g=group('Review items');g.parentElement.dataset.reviewItemsGroup='true';for(const [reviewIndex,item] of (editing.review_items||[]).entries()){if(item.review_status!=='Review')continue;let label=[item.field,item.reason,item.original_value].filter(Boolean).join(' · ');(()=>{const control=field(g,label||'Review item',item.review_status,v=>item.review_status=v);control.dataset.reviewIndex=String(reviewIndex);if(item.review_status==='Review')markFieldState(control,'review')})()}}if((editing.source_cells||[]).length){g=group('Original source values (read only)');for(const c of editing.source_cells){let p=el('p',`${c.source_sheet||''} ${c.source_cell||''}: ${c.original_value??''}`);g.append(p)}}if(!options.reconciliationRows&&(recentReconUpdates[id]||confirmedRows.length)){const note=el('p',confirmedRows.some(r=>Object.keys(r.changes||{}).length)?'Confirmed match: selected values are highlighted as not applied. The fields show current master values.':'Reconciliation match confirmed. No selected changes are awaiting application.','recon-editor-note');$('#fields').prepend(note);note.dataset.editorSection='0'}if(id&&typeof openVerification==='function'){const verify=el('button','Review verification','secondary');verify.type='button';verify.dataset.editorSection='0';verify.onclick=()=>{if(editorDirty){$('#edit-error').textContent='Save or discard your edits before verifying saved values.';return}$('#editor').close();openVerification(id)};$('#fields').prepend(verify)}if(options.reconciliationRows){const back=el('button','Back to reconciliation','secondary');back.type='button';back.dataset.editorSection='1';back.onclick=()=>{if(editorDirty&&!confirm('Discard unsaved edits and return to reconciliation?'))return;$('#editor').close();show('reconciliation');renderRecon()};const notice=el('p','Reconciliation preview: highlighted fields show proposed values alongside the current master values. Review and apply the proposals here or from the reconciliation batch.'+(options.reconciliationRows.some(row=>row.completion_status!=='done')?' Incoming inspection is not marked done; date updates remain blocked.':''),'recon-editor-note');notice.dataset.editorSection='1';$('#fields').prepend(back,notice)}if(options.reconciliationAction)options.reconciliationAction($('#fields'),editing);setupEditorTabs(initialTab);attentionNavigation=options.attentionNavigation||null;updateAttentionNavigation();if(!$('#editor').open)$('#editor').showModal();if(attentionGroup)attentionGroup.scrollIntoView({block:'nearest'});return true}
function updateAttentionNavigation(){
 const panel=$('#attention-navigation');panel.hidden=!attentionNavigation;
 const saveNext=$('#save-next');if(saveNext)saveNext.hidden=!attentionNavigation;
 if(!attentionNavigation)return;
 const {rows,index}=attentionNavigation;
 $('#attention-previous').disabled=attentionNavigationPending||editorSavePending||index<=0;
 $('#attention-next').disabled=attentionNavigationPending||editorSavePending||index>=rows.length-1;
 if(saveNext)saveNext.disabled=attentionNavigationPending||editorSavePending||index>=rows.length-1;
 $('#attention-position').textContent=`${index+1} of ${rows.length} displayed entries`;
}
function attentionShortcutDirection(event){
 if(event.defaultPrevented||!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tablist"], [role="dialog"] [role="dialog"]'))return 0;
 return event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0;
}
async function navigateAttentionEntry(direction){
 if(!attentionNavigation||attentionNavigationPending||editorSavePending)return;
 const next=attentionNavigation.index+direction;
 if(next<0||next>=attentionNavigation.rows.length)return;
 if(editorDirty&&!confirm('Discard unsaved changes and open the next entry?'))return;
 const navigation={...attentionNavigation,index:next},item=navigation.rows[next];
 attentionNavigationPending=true;$('#fields').inert=true;$('#save-asset').disabled=true;updateAttentionNavigation();
 try{
  const opened=await openEditor(item.assetId,{inspectionType:item.inspectionType,issue:item.issue,attention:navigation.attention!==false,attentionNavigation:navigation,discardPreviousDraft:editorDirty});
  if(opened)attentionNavigation=navigation;
 }catch(error){$('#edit-error').textContent=error.message}
 finally{attentionNavigationPending=false;$('#fields').inert=false;$('#save-asset').disabled=false;updateAttentionNavigation()}
}
$('#attention-previous').onclick=()=>navigateAttentionEntry(-1);
$('#attention-next').onclick=()=>navigateAttentionEntry(1);
$('#editor').addEventListener('keydown',event=>{if(!attentionNavigation)return;const direction=attentionShortcutDirection(event);if(direction){event.preventDefault();navigateAttentionEntry(direction)}});
$('#close').onclick=()=>{if(!editorDirty||confirm('Discard unsaved changes?')){if(typeof discardEditorDraft==='function')discardEditorDraft();$('#editor').close()}};$('#editor').addEventListener('cancel',e=>{if(editorDirty&&!confirm('Discard unsaved changes?'))e.preventDefault();else if(typeof discardEditorDraft==='function')discardEditorDraft()});$('#editor').addEventListener('close',()=>{editorGeneration++;editorDirty=false;attentionNavigation=null});window.addEventListener('beforeunload',e=>{if(editorDirty){e.preventDefault();e.returnValue=''}});$('#add').onclick=()=>openEditor(null);
$('#form').onsubmit=async e=>{e.preventDefault();if(editorSavePending||(typeof attentionNavigationPending!=='undefined'&&attentionNavigationPending))return;const nav=typeof attentionNavigation!=='undefined'?attentionNavigation:null,wantsNext=e.submitter?.id==='save-next';if(wantsNext&&(!nav||nav.index>=nav.rows.length-1))return;editorSavePending=true;$('#save-asset').disabled=true;$('#fields').inert=true;if(typeof updateAttentionNavigation==='function')updateAttentionNavigation();const editor=editing,generation=editorGeneration;const current=()=>editorGeneration===generation&&editing===editor;try{if(!editor.name?.trim()||!editor.family?.trim())throw Error('Asset name and family are required.');const payload=prepareAssetForSave(editor,editorDrafts);const saved=editor.id?await api('/api/assets/'+encodeURIComponent(editor.id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({asset:payload,version:editor.version})}):await api('/api/assets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const completedHere=current();if(completedHere){if(typeof discardEditorDraft==='function')discardEditorDraft();editorDirty=false;if(saved?.version!==undefined)editor.version=saved.version;if(wantsNext){const navigation={...nav,index:nav.index+1},item=navigation.rows[navigation.index];try{await openEditor(item.assetId,{inspectionType:item.inspectionType,issue:item.issue,attention:navigation.attention!==false,attentionNavigation:navigation})}catch(error){$('#edit-error').textContent='Saved, but the next entry could not be opened: '+error.message}}else $('#editor').close()}await load();if(typeof activeView==='undefined'||activeView==='assets')renderAssets();if(typeof loadQuality==='function'&&!$('#quality').hidden)await loadQuality();if(completedHere&&editing===editor&&!$('#editor').open)message('Asset saved. Data-quality checks will reassess the saved values; manual verification remains optional.')}catch(err){if(current())$('#edit-error').textContent=err.message}finally{editorSavePending=false;$('#save-asset').disabled=false;$('#fields').inert=false;if(typeof updateAttentionNavigation==='function')updateAttentionNavigation()}};
let importFile=null, importInfo=null, importSelection=new Set(), importGeneration=0, importBusy=false;
let importReview={token:null,conflicts:[],decisions:new Map(),dirty:new Set(),partial:false};
function importSelectionNames(){return importInfo?.format==='legacy'?importInfo.sheets.filter(s=>importSelection.has(s.name)).map(s=>s.name):null}
function importResponseIsCurrent(generation,file){return generation===importGeneration&&file===importFile}
function invalidateImportPreview(){importGeneration++;previewToken=null;importBusy=false;importReview={token:null,conflicts:[],decisions:new Map(),dirty:new Set(),partial:false};$('#apply').hidden=true;$('#import-result').replaceChildren();const status=$('#import-work-status');if(status)status.textContent='';const ready=$('#import-apply-readiness');if(ready)ready.textContent=''}
function selectedImportMode(){return $('#import-mode-replace').checked?'replace':'merge'}
function updateImportMode(){
 $('#import-options').hidden=!importInfo&&!importReview.token;
 const legacy=importInfo?.format==='legacy',excluded=legacy&&importSelection.size<importInfo.sheets.length;
 const partial=excluded||!!importReview.partial,replace=$('#import-mode-replace');
 const replaceBlocked=(!importInfo&&!importReview.token)||partial;
 replace.disabled=replaceBlocked||importCommitPending;
 if(replaceBlocked){replace.checked=false;$('#import-mode-merge').checked=true}
 const limits=excluded?'Replace is unavailable while any workbook tab is excluded.':partial?'Replace is unavailable when incoming rows are skipped.':'';
 $('#import-mode-help').textContent=[limits,'Both modes protect verified fields on matching assets and make a backup before applying.'].filter(Boolean).join(' ');
 const impact=$('#import-mode-impact');
 if(impact){
  const count=Number(impact.dataset.retained),label=count===1?'1 existing asset':count+' existing assets';
  impact.textContent=selectedImportMode()==='replace'?('Replace will remove '+label+' not in this workbook and clear previous import reference data.'):('Merge will keep '+label+' not in this import.');
  impact.classList.toggle('error',selectedImportMode()==='replace');
 }
 $('#apply').textContent=selectedImportMode()==='replace'?'Replace master from workbook':'Apply update to master';
}
$('#import-mode-merge').onchange=updateImportMode;
$('#import-mode-replace').onchange=updateImportMode;
function resetImportState(clearFile=false){
 invalidateImportPreview();
 if(clearFile){importFile=null;importInfo=null;importSelection.clear();$('#file').value='';$('#import-file-status').textContent=''}
 renderImportSheets();
}
function updateImportSelection(name,included){if(importCommitPending)return;if(included)importSelection.add(name);else importSelection.delete(name);invalidateImportPreview();renderImportSheets()}
function renderImportSheets(){
 if(typeof renderImportProgress==='function')renderImportProgress();
 const box=$('#import-tabs'),list=$('#import-tab-list');list.replaceChildren();box.hidden=importInfo?.format!=='legacy';
 const legacy=importInfo?.format==='legacy',partial=legacy&&(importSelection.size<importInfo.sheets.length||importReview.partial);
 updateImportMode();
 $('#import-selection-help').textContent=partial?'Excluded tabs and skipped rows contribute no imported assets. Merge retains existing records. Replace is unavailable for partial imports.':'All tabs included. Reference-only tabs preserve cell values without creating assets.';
 $('#preview').disabled=importCommitPending||importBusy||!importInfo||(legacy&&importSelection.size===0);
 if(!legacy)return;
 for(const sheet of importInfo.sheets){const label=el('label',null,'import-tab'),check=el('input');check.type='checkbox';check.checked=importSelection.has(sheet.name);check.onchange=()=>updateImportSelection(sheet.name,check.checked);label.append(check,el('span',sheet.name),el('small',sheet.role==='assets'?'Assets and inspections':sheet.role==='reference'?'Reference data only':'Unsupported · exclude to continue'));list.append(label)}
 $('#import-select-all').onclick=()=>{if(importCommitPending)return;importSelection=new Set(importInfo.sheets.map(s=>s.name));invalidateImportPreview();renderImportSheets()};
 $('#import-deselect-all').onclick=()=>{if(importCommitPending)return;importSelection.clear();invalidateImportPreview();renderImportSheets()};
 $('#import-tab-count').textContent=`${importSelection.size} of ${importInfo.sheets.length} tabs included`;
}
function defaultImportSelection(info){
 const sheets=info.format==='legacy'?info.sheets.filter(sheet=>sheet.role==='assets'):info.sheets;
 return new Set(sheets.map(sheet=>sheet.name));
}
async function inspectImportFile(){
 invalidateImportPreview();importFile=$('#file').files[0]||null;importInfo=null;importSelection.clear();renderImportSheets();message('');
 $('#import-file-status').textContent='';$('#import-work-status').textContent='';if(!importFile)return;
 const file=importFile,generation=importGeneration;importBusy=true;$('#preview').disabled=true;$('#import-file-status').textContent='Reading workbook tabs…';
 if(typeof renderImportProgress==='function')renderImportProgress();
 try{const info=await api('/api/import/inspect',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:await file.arrayBuffer()});if(!importResponseIsCurrent(generation,file))return;$('#staged-imports').replaceChildren();importInfo=info;importSelection=defaultImportSelection(info);$('#import-file-status').textContent=info.format==='legacy'?(importSelection.size?'Recognized asset tabs selected. Reference-only and unsupported tabs are unchecked.':'No recognized asset tabs found. Nothing is selected.'):'Cleaned workbook recognized. Its linked tables are imported together.';importBusy=false;renderImportSheets()}
 catch(err){if(importResponseIsCurrent(generation,file)){$('#import-file-status').textContent='Select a supported workbook to try again.';importBusy=false;message(err.message,true);renderImportSheets();if(typeof loadStagedImports==='function')loadStagedImports()}}
}
$('#file').onchange=inspectImportFile;
async function previewImportFile(){
 if(!importFile||!importInfo)return message('Select a workbook and wait for its tabs to load.',true);
 if(importBusy||importCommitPending)return;
 const selected=importSelectionNames();if(selected&&selected.length===0)return message('Include at least one workbook tab.',true);
 invalidateImportPreview();const file=importFile,generation=importGeneration;importBusy=true;renderImportSheets();$('#import-work-status').textContent='Reading the selected sheets and checking matches…';
 try{const headers={'Content-Type':'application/octet-stream'};if(selected)headers['X-Import-Sheets']=JSON.stringify(selected);const result=await api('/api/import/preview',{method:'POST',headers,body:await file.arrayBuffer()});if(!importResponseIsCurrent(generation,file))return;renderImportPreview(result);message('')
 }catch(err){if(importResponseIsCurrent(generation,file))message(err.message,true)}
 finally{if(importResponseIsCurrent(generation,file)){importBusy=false;$('#import-work-status').textContent='';renderImportSheets()}}
}
$('#preview').onclick=previewImportFile;

function importBlockedReason(){
 if(importCommitPending||importBusy)return 'Wait for the current import step to finish.';
 if(importReview.dirty.size)return 'Click Update preview to check your identity decisions first.';
 if(!previewToken)return 'Preview the workbook before applying it.';
 if($('#apply').disabled)return 'Review the source coverage and tick the acknowledgement above.';
 return '';
}
function importFeedback(text,error=false){
 const status=$('#import-work-status');status.textContent=text;status.className=error?'error':'';
}
let awaitingImport=null;
$('#apply').onclick=()=>{
 const reason=importBlockedReason();
 if(reason){importFeedback(reason,true);return;}
 const mode=selectedImportMode(),token=previewToken;
 awaitingImport={mode,token};
 $('#import-confirm-title').textContent=mode==='replace'?'Replace master from workbook?':'Apply reviewed import?';
 $('#import-confirm-summary').textContent=mode==='replace'
  ?'The master will use this full workbook. Existing assets absent from it will be removed.'
  :'This will add new assets and update eligible matches. Existing assets absent from the workbook will stay.';
 $('#import-confirm-dialog').showModal();
};
$('#import-confirm-cancel').onclick=()=>{$('#import-confirm-dialog').close();awaitingImport=null;};
$('#import-confirm-dialog').addEventListener('cancel',()=>{awaitingImport=null});
$('#import-confirm-apply').onclick=async()=>{
 const staged=awaitingImport;awaitingImport=null;$('#import-confirm-dialog').close();
 const reason=importBlockedReason();
 if(reason||!staged||staged.token!==previewToken||staged.mode!==selectedImportMode()){
  importFeedback(reason||'The preview changed. Review it again before applying.',true);return;
 }
 importCommitPending=true;
 if(typeof renderImportProgress==='function')renderImportProgress();
 const controls=['file','preview','apply','import-select-all','import-deselect-all','import-mode-merge','import-mode-replace']
  .map(id=>$('#'+id)).filter(Boolean).map(control=>[control,control.disabled]);
 for(const [control] of controls)control.disabled=true;
 $('#import-tab-list').inert=true;
 importFeedback('Saving a backup, then applying reviewed records…');
 let applied=null;
 try{
  applied=await api('/api/import/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:staged.token,mode:staged.mode,acknowledge_coverage:!!$('#import-coverage-ack')?.checked})});
  resetImportState();
  await load();
  if(activeView==='import')show('dashboard');
  message('Imported '+applied.imported+(applied.imported===1?' asset.':' assets.'));
 }catch(err){
  const detail=applied?'Import saved, but the view could not refresh. Reload to see the saved records. '+err.message:err.message;
  importFeedback(detail,true);message(detail,true);
 }finally{
  importCommitPending=false;
  for(const [control,disabled] of controls)control.disabled=disabled;
  $('#import-tab-list').inert=false;
  if(!$('#import-work-status').classList.contains('error'))importFeedback('');
  renderImportSheets();
 }
};

$('#backup').onclick=async()=>{
 const button=$('#backup'),label=button.textContent;
 button.disabled=true;button.textContent='Creating backup…';
 try{
  const result=await api('/api/backup',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  const warning=result.warning||(!result.independent_success?'No recovery copy was saved. Check Data & backups → Backups.':'');
  message('Local backup saved to '+result.path+'. '+(warning||'Recovery copy saved.'),!!warning);
  await Promise.all([loadBackups(),loadBackupStatus()]);
 }catch(err){message(err.message,true)}
 finally{button.disabled=false;button.textContent=label}
};
function exportAssets(list,filename){let rows=[['Asset ID','Asset','Tag','Source','Service','OSI next','Internal next']];for(const a of list){let osi=(a.inspections||[]).find(i=>i.inspection_type==='OSI'),internal=(a.inspections||[]).find(i=>i.inspection_type==='Internal');rows.push([a.id,a.name,a.tag_original,a.source_sheet,a.service_status_original,osi?due(osi):'',internal?due(internal):''])}const csv=rows.map(r=>r.map(x=>{let v=String(x??'');if(/^\s*[=+\-@]/.test(v))v="'"+v;return '"'+v.replaceAll('"','""')+'"'}).join(',')).join('\r\n');let url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));let link=el('a');link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
$('#csv').onclick=async()=>{
 const button=$('#csv');button.disabled=true;
 try{
  const result=await api('/api/register/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(registerFilters())});
  exportAssets(result.rows,'inspection-assets.csv');
 }catch(error){message(error.message,true)}
 finally{button.disabled=false}
};
$('#export-selected').onclick=()=>exportAssets(selectedAssetRows(assets,selectedAssets),'inspection-assets-selected.csv');
$('#clear-selected').onclick=()=>{selectedAssets.clear();renderAssets()};
$('#select-visible').onchange=e=>{setVisibleAssetSelection(e.target.checked);renderAssets()};
const dashboardButton=document.querySelector('[data-view="dashboard"]');
dashboardButton?.classList.add('active');
dashboardButton?.setAttribute('aria-current','page');
const registerSort={key:'',descending:false};
const initialLoad=load().then(()=>{
 if(typeof location!=='undefined' && location.hash && activeView==='dashboard') return restoreView();
 if(activeView==='assets')return renderAssets();
 if(activeView==='yearly')renderYearly();
}).catch(err=>{
 $('#dashboard-loading').textContent='Could not load the register. Reload this page to try again.';
 message(err.message,true);throw err;
});

$('#export').onclick=async()=>{try{const r=await fetch('/api/export');if(!r.ok)throw Error('Unable to export workbook');let url=URL.createObjectURL(await r.blob());let link=el('a');link.href=url;link.download='inspection-plan.xlsx';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(err){message(err.message,true)}};
$('#restore').onclick=async()=>{let f=$('#restore-file').files[0];if(!f)return message('Select a database backup first.',true);if(!confirm('Restore this backup? Current records will be replaced. A safety backup will be created first.'))return;try{const result=await api('/api/restore',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:await f.arrayBuffer()});selectedAssets.clear();resetImportState();await load();show('dashboard');showRestoreWarning(result.warning);message('Database backup restored. A safety backup was saved.')}catch(err){message(err.message,true)}};

$('#print-year').onclick=()=>window.print();
$('#year-xlsx').onclick=async()=>{try{const year=String($('#year').value),response=await fetch('/api/excel/export',{method:'POST',headers:requestHeaders({'Content-Type':'application/json'}),body:JSON.stringify({mode:'annual',options:{year,source_sheet:$('#year-sheet').value,inspection_type:$('#year-type').value,include_overdue:false,include_prior:$('#year-carry').checked}})});if(!response.ok){const error=await response.json();throw Error(error.error||'Unable to export yearly plan')}const url=URL.createObjectURL(await response.blob()),link=el('a');link.href=url;link.download=`inspection-plan-${year}.xlsx`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(err){message(err.message,true)}};
$('#year-csv').onclick=()=>{const context=yearlyExportContext();const year=String($('#year').value),rows=[['Export scope',context.scope,'',''],['Month','Asset','Inspection','Source sheet'],...yearlyRows(assets,year,$('#year-sheet').value,$('#year-type').value,$('#year-carry').checked).map(([month,a,i])=>[month,assetDisplayName(a),i.inspection_type,a.source_sheet||'']),[],['Omitted inspections','Asset / ID','Inspection / month','Reason'],...context.omissions.map(i=>['Omitted',i.name+' / '+i.asset_id,i.type+' / '+i.due,i.reason])];const csv=rows.map(r=>r.map(x=>{let v=String(x??'');if(/^\s*[=+\-@]/.test(v))v="'"+v;return '"'+v.replaceAll('"','""')+'"'}).join(',')).join('\r\n');let url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));let link=el('a');link.href=url;link.download=`inspection-plan-${year}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};

// Tabs only change presentation: the existing fields retain their values and handlers.
function editorStartTab(options){
 if(options.inspectionType||options.attention||options.reconciliationRows)return 1;
 const field=(options.issue?.field||'').split('.')[0];
 if(field==='inspections')return 1;
 if(field==='technical_details')return 2;
 if(field==='notes'||field==='review_items')return 3;
 if(field==='source_archive')return 4;
 return 0;
}
function setupEditorTabs(initial=0){
 const tabs=$('#editor-tabs');tabs.replaceChildren();
 const groups=[...$('#fields').children];
 const labels=['Overview','Inspections','Technical','Remarks & review','Source'];
 const category=g=>Number(g.dataset.editorSection);
 const available=labels.map((label,index)=>({label,index})).filter(({index})=>groups.some(g=>category(g)===index));
 function activate(index,focus=false){for(const g of groups)g.hidden=category(g)!==index;$('#fields').setAttribute('role','tabpanel');$('#fields').setAttribute('aria-labelledby','editor-tab-'+index);for(const b of tabs.children){const selected=Number(b.dataset.section)===index;b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;if(selected&&focus)b.focus()}}
 for(const {label,index} of available){const b=el('button',label);b.type='button';b.dataset.section=index;if(groups.some(g=>category(g)===index&&g.querySelector('.recon-updated-field, .recon-pending-field')))b.append(el('span',' • Review','recon-tab-mark'));b.id='editor-tab-'+index;b.setAttribute('role','tab');b.setAttribute('aria-controls','fields');b.onclick=()=>activate(index);b.onkeydown=e=>{const keys=['ArrowLeft','ArrowRight','Home','End'];if(!keys.includes(e.key))return;e.preventDefault();const current=available.findIndex(x=>x.index===Number(tabs.querySelector('[aria-selected="true"]').dataset.section));const next=e.key==='Home'?0:e.key==='End'?available.length-1:(current+(e.key==='ArrowRight'?1:-1)+available.length)%available.length;activate(available[next].index,true)};tabs.append(b)}
 activate(available.some(item=>item.index===initial)?initial:0);
}
function resetRegisterFilters(search=''){
 onlyRecentRecon=onlyConfirmedRecon=false;
 for(const id of ['sheet','family','service','due-filter','review-filter','group-assets'])$('#'+id).value='';
 $('#search').value=search;
 $('#status').value='active';
 assetPage=1;
}
$('#reset-filters').onclick=()=>{resetRegisterFilters();renderAssets()};

function prepareAssetForSave(asset,drafts){
 const payload=structuredClone(asset);
 payload.technical_details=(payload.technical_details||[]).filter(t=>!drafts.has(t.field_id)||String(t.field_label||'').trim()||String(t.value??'').trim());
 payload.notes=(payload.notes||[]).filter(n=>!drafts.has(n.note_id)||String(n.note_text||'').trim());
 for(const t of payload.technical_details){if(drafts.has(t.field_id)&&!String(t.field_label||'').trim())throw Error('Enter a field name for each new technical value.');}
 return payload;
}

function assetDisplayName(a){
 const name=String(a.name||'').trim();
 if(name&&name.toLowerCase()!=='(unnamed asset)')return name;
 return [a.tag_original,a.asset_number_original,a.oracle_description].map(v=>String(v||'').trim()).find(v=>v&&!['na','n/a','none','-'].includes(v.toLowerCase()))||'Unnamed asset';
}

function selectedAssetRows(records,ids){return records.filter(a=>ids.has(a.id))}
function setVisibleAssetSelection(checked,rows=visibleAssetRows()){for(const asset of rows){if(checked)selectedAssets.add(asset.id);else selectedAssets.delete(asset.id)}}
function updateSelectionBar(){const visible=visibleAssetRows();const selected=visible.filter(a=>selectedAssets.has(a.id)).length;const check=$('#select-visible');check.checked=visible.length>0&&selected===visible.length;check.indeterminate=selected>0&&selected<visible.length;$('#selection-count').textContent=`${selectedAssets.size} selected`;$('#selection-bar').hidden=selectedAssets.size===0;$('#verify-selected').disabled=selectedAssets.size===0||$('#verify-selected').ariaBusy==='true';}

$('#clear-database').onclick=async()=>{if($('#clear-confirmation').value!=='CLEAR')return message('Type CLEAR to confirm.',true);if(!confirm('Clear all assets and imported reference data? A backup will be saved first.'))return;try{const result=await api('/api/clear',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmation:'CLEAR'})});$('#clear-confirmation').value='';resetImportState(true);selectedAssets.clear();await load();message('Asset register cleared. Import coverage and history retained. Backup saved: '+result.backup)}catch(err){message(err.message,true)}};

function updateBackupSelectionUI(){const names=savedBackups.map(backup=>backup.filename),selected=names.filter(name=>selectedBackupNames.has(name)).length,selectAll=$('#backup-select-all');$('#backup-selection-count').textContent=`${selected} selected`;selectAll.checked=names.length>0&&selected===names.length;selectAll.indeterminate=selected>0&&selected<names.length;
 const total=$('#backup-storage-total');
 if(total){
  const mib=rows=>(rows.reduce((sum,backup)=>sum+(Number(backup.size)||0),0)/2**20).toLocaleString(undefined,{maximumFractionDigits:2})+' MiB';
  total.textContent=names.length+' local copies · '+mib(savedBackups)+(selected?' · '+mib(savedBackups.filter(backup=>selectedBackupNames.has(backup.filename)))+' selected':'');
 }
$('#delete-selected-backups').disabled=selected===0}
function setSavedBackupSelection(filename,checked){if(checked)selectedBackupNames.add(filename);else selectedBackupNames.delete(filename);updateBackupSelectionUI()}
function setAllSavedBackupSelection(checked){selectedBackupNames.clear();if(checked)for(const backup of savedBackups)selectedBackupNames.add(backup.filename);updateBackupSelectionUI();$('#backup-list').querySelectorAll('input[data-backup-name]').forEach(input=>input.checked=checked)}
async function deleteSelectedBackups(){const filenames=savedBackups.map(backup=>backup.filename).filter(filename=>selectedBackupNames.has(filename));if(!filenames.length){updateBackupSelectionUI();return}const prompt=`Permanently delete ${filenames.length} selected saved backup${filenames.length===1?'':'s'}?\n\n${filenames.join('\n')}\n\nThis cannot be undone. Recovery packages, snapshots, source archives, and the active database are not affected.`;if(!confirm(prompt))return;const button=$('#delete-selected-backups');button.disabled=true;try{const result=await api('/api/backups/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filenames})});selectedBackupNames.clear();await loadBackups();if(typeof loadBackupStatus==='function')await loadBackupStatus();const deleted=(result.deleted||[]).length,failed=result.failed||[];message(`Deleted ${deleted} backup${deleted===1?'':'s'}.`+(failed.length?` ${failed.length} could not be deleted: ${failed.map(item=>item.filename+': '+item.error).join('; ')}`:''),failed.length>0)}catch(error){message(error.message,true)}finally{updateBackupSelectionUI()}}
function setupBackupSelection(){$('#backup-select-all').onchange=event=>setAllSavedBackupSelection(event.target.checked);$('#delete-selected-backups').onclick=deleteSelectedBackups}
setupBackupSelection();
async function loadBackups(){const container=$('#backup-list');try{const backups=await api('/api/backups');savedBackups=backups;
const latest=$('#latest-backup');
if(latest)latest.textContent=backups.length?'Last backup · '+new Date(backups[0].modified).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'No saved backup';
const names=new Set(backups.map(backup=>backup.filename));selectedBackupNames=new Set([...selectedBackupNames].filter(name=>names.has(name)));container.replaceChildren();if(!backups.length)container.append(el('p','No backups yet.'));for(const backup of backups){const row=el('div',null,'backup-row'),choice=el('label',null,'backup-choice'),check=el('input');check.type='checkbox';check.checked=selectedBackupNames.has(backup.filename);check.dataset.backupName=backup.filename;check.setAttribute('aria-label','Select backup '+backup.filename);check.onchange=()=>setSavedBackupSelection(backup.filename,check.checked);choice.append(check);const info=el('div');info.append(el('strong',backup.filename),el('small',(backup.routine?'Routine automatic · ':'Manual, safety or legacy · ')+`${new Date(backup.modified).toLocaleString()} · ${(backup.size/1024/1024).toFixed(2)} MB`));const button=el('button','Restore','secondary');button.onclick=async()=>{if(!confirm(`Restore ${backup.filename}? Current data will be replaced after a safety backup is created.`))return;button.disabled=true;try{const result=await api('/api/backups/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filename:backup.filename})});selectedAssets.clear();resetImportState();await load();await loadBackups();showRestoreWarning(result.warning);message('Database backup restored. Safety backup saved: '+result.safety_backup)}catch(err){message(err.message,true)}finally{button.disabled=false}};row.append(choice,info,button);container.append(row)}updateBackupSelectionUI()}catch(err){savedBackups=[];selectedBackupNames.clear();container.replaceChildren(el('p',err.message,'error'));updateBackupSelectionUI()}}
$('#refresh-backups').onclick=loadBackups;

// Import preview and duplicate review share this script to avoid server-version loading mismatches.

function rememberImportDraft(review){
 if(!review.draftKey)return;
 try{localStorage.setItem('inspection-import-choices-v1',JSON.stringify({key:review.draftKey,choices:[...review.dirty].map(key=>review.decisions.get(key))}));return true}catch{return false}
}
function clearImportDraft(key){
 try{const draft=JSON.parse(localStorage.getItem('inspection-import-choices-v1')||'null');if(draft?.key===key)localStorage.removeItem('inspection-import-choices-v1')}catch{}
}
function restoreImportDraft(review){
 if(!review.draftKey)return;
 try{
  const draft=JSON.parse(localStorage.getItem('inspection-import-choices-v1')||'null');
  if(draft?.key!==review.draftKey||!Array.isArray(draft.choices))return;
  const rows=new Map(review.conflicts.map(row=>[row.row_key,row]));
  for(const choice of draft.choices){
   const row=rows.get(choice?.row_key);
   if(!row||!['review','skip','separate','match'].includes(choice.action))continue;
   if(choice.action==='match'&&!row.candidates.some(c=>c.id===choice.asset_id))continue;
   const server=review.decisions.get(choice.row_key);
   if((server?.action||'review')===choice.action&&(server?.asset_id||null)===(choice.asset_id||null))continue;
   review.decisions.set(choice.row_key,choice);review.dirty.add(choice.row_key);
   if(choice.action==='skip')review.partial=true;
  }
 }catch{}
}
function updateImportDecision(key,value){
 stageImportChoices([[key,value]]);
}
function stageImportChoices(choices){
 if(importBusy||!choices.length)return false;
 const valid=new Set(importReview.conflicts.map(row=>row.row_key));
 if(choices.some(([key])=>!valid.has(key)))return false;
 for(const [key,value] of choices){
  const decision={row_key:key,action:value.startsWith('match:')?'match':value||'review'};
  if(decision.action==='match')decision.asset_id=value.slice(6);
  importReview.decisions.set(key,decision);importReview.dirty.add(key);
  if(decision.action==='skip')importReview.partial=true;
 }
 importGeneration++;previewToken=null;$('#apply').hidden=true;$('#import-resolve').disabled=false;
 const saved=rememberImportDraft(importReview);
 $('#import-resolution-status').textContent=saved?'Choices saved in this browser. Update preview to check them before importing.':'Choices changed. Update preview to check and save them before leaving.';
 renderImportSheets();
 return true;
}
function simpleImportPair(rows,decisions){
 return rows.length===2&&!!rows[0].duplicate_group&&rows[0].duplicate_group===rows[1].duplicate_group
  &&rows.every(row=>row.candidates.length===0&&decisions.get(row.row_key)?.action!=='match');
}
function importPairActions(rows,pick){
 if(pick!=='both'&&!rows.some(row=>row.row_key===pick))return [];
 return rows.map(row=>[row.row_key,pick==='both'||row.row_key===pick?'separate':'skip']);
}
function renderImportPairChoice(rows,cards,summaryBox){
 const chosen=new Map(),radios=new Map();
 const fieldset=el('fieldset',null,'import-pair-control');
 fieldset.append(el('legend','Choose which rows to import'),
  el('p','Keeping one skips the other for this import. Keep both only if they are separate assets. Neither option deletes an existing master record.','muted'));
 const status=el('p','','import-pair-status');status.setAttribute('role','status');
 function update(){
  const actions=rows.map(row=>importReview.decisions.get(row.row_key)?.action);
  const included=rows.filter((_row,i)=>actions[i]==='separate');
  const pick=included.length===2?'both':included.length===1&&actions.includes('skip')?included[0].row_key:null;
  for(const [value,radio] of radios)radio.checked=value===pick;
  for(const [key,{card,badge}] of chosen){
   const next=importReview.decisions.get(key)?.action;
   card.setAttribute('data-pair-state',next==='separate'?'keep':next==='skip'?'skip':'undecided');
   badge.textContent=next==='separate'?'Keep as a separate asset':next==='skip'?'Skip this import':'Not decided';
  }
  status.textContent=pick==='both'?'Both rows will be kept as separate assets.':pick?`Keep Excel row ${included[0].source_row}; skip row ${rows.find(row=>row.row_key!==pick).source_row}.`:
   actions.every(action=>action==='skip')?'Both rows are currently marked to skip. Choose a new option to change that.':'No complete pair decision selected.';
 }
 function radio(label,value){
  const choice=el('label',null,'import-pair-option'),input=el('input');
  input.type='radio';input.name='import-pair-'+rows[0].duplicate_group;input.value=value;input.disabled=importBusy;
  input.onchange=()=>{if(input.checked&&stageImportChoices(importPairActions(rows,value)))update()};
  choice.append(input,el('span',label));radios.set(value,input);return choice;
 }
 fieldset.append(radio('Keep both as separate assets','both'),status);
 for(const [i,row] of rows.entries()){
  const card=cards.children[i],badge=el('span','','import-pair-badge');
  const options=el('div',null,'import-pair-row-choice');
  options.append(radio(`Keep only row ${row.source_row}`,row.row_key),badge);
  card.prepend(options);chosen.set(row.row_key,{card,badge});
 }
 fieldset.append(cards);summaryBox.append(fieldset);update();
}

function importEvidence(parent,asset,inspections,notes){
 const fields=el('dl',null,'import-evidence');
 for(const [label,key] of [['Asset number','asset_number_original'],['Tag','tag_original'],['Service status','service_status_original'],['Report number','source_sequence'],['Group','source_group'],['Location','location_from'],['Unit / destination','unit_or_location_to'],['Package','pack_original'],['Oracle description','oracle_description']]){
  const value=asset[key];if(value===undefined||value===null||value==='')continue;
  fields.append(el('dt',label),el('dd',value));
 }
 parent.append(fields);
 for(const inspection of inspections||[])parent.append(el('p',`${inspection.inspection_type}: last ${inspection.last_inspection_month||inspection.last_original||'not supplied'} · next ${inspection.next_inspection_month||inspection.next_original||'not supplied'}`,'import-inspection'));
 if((notes||[]).length){const details=el('details');details.append(el('summary',`Notes and actions (${notes.length})`));for(const note of notes)details.append(el('p',`${note.note_type||'Note'}: ${note.note_text||''}`,'import-source-note'));parent.append(details)}
}

function renderImportConflicts(out,result){
 const conflicts=result.conflicts||[];if(!conflicts.length)return;
 const section=el('div',null,'import-conflict-review');
 section.append(el('h2','Resolve duplicate and matching conflicts'),el('p','For a pair of incoming rows, keep one or both. If a row may match an existing master asset, use its individual choices. Skipping leaves existing records untouched. Verified master values are retained when incoming values differ.'));
 const status=el('p',importReview.dirty.size?'Restored your draft choices. Update preview to check them before importing.':result.unresolved_count?`${result.unresolved_count} rows still need a decision. Compare related rows below, choose an action for each, then update the preview.`:'All identity decisions checked. Review the totals and record changes before importing.');status.id='import-resolution-status';status.setAttribute('role','status');section.append(status);
 const groups=new Map();
 for(const row of conflicts){
  const key=row.duplicate_group||row.row_key;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 for(const rows of groups.values()){
  const group=el('section',null,'import-identity-group'), related=rows.length>1;
  if(related)group.append(el('h3',`Shared identity · ${rows.length} incoming rows`));
  const evidence=result.first_import_audit?.duplicate_evidence?.[rows[0].duplicate_group];
  if(evidence){
   const comparison=el('details',null,'import-audit-differences');
   comparison.open=!!evidence.count;
   comparison.append(el('summary',evidence.count?`Check ${evidence.count} source columns that differ`:'No source differences found apart from sequence numbers'),
    el('p','Compare what differs before deciding. Matching cell values do not prove that two rows are the same asset.'));
   for(const field of evidence.fields)comparison.append(el('p',`${field.label}: ${field.values.map(v=>`${v.cell} = ${v.value}${v.truncated?'…':''}${v.has_annotation?' (source annotation retained)':''}`).join('  |  ')}`));
   if(evidence.count>evidence.fields.length)comparison.append(el('p',`${evidence.count-evidence.fields.length} more columns differ. Check the archived source for the full comparison.`));
   group.append(comparison);
  }
  const cards=el('div',null,related?'import-identity-pair':''), paired=simpleImportPair(rows,importReview.decisions);
  for(const row of rows){
  const card=el('article',null,'import-conflict-card');card.classList.toggle('import-conflict-resolved',!!row.resolved);
  card.append(el(related?'h4':'h3',`${row.source_sheet} · Excel row ${row.source_row}`),el('strong',row.asset.name));
  for(const reason of row.reasons)card.append(el('p',reason,'muted'));
  importEvidence(card,row.asset,row.inspections,row.notes);
  if(!paired){
  const label=el('label',`How should ${row.source_sheet} row ${row.source_row} be imported?`),select=el('select');
  select.setAttribute('aria-label',`Import decision for ${row.source_sheet} row ${row.source_row}`);select.disabled=importBusy;
  for(const [value,text] of [['','Choose an action…'],['separate','Import as a separate asset'],['skip','Skip this incoming row']]){const option=el('option',text);option.value=value;select.append(option)}
  for(const candidate of row.candidates){const option=el('option',`Update existing: ${candidate.name} · source row ${candidate.source_row||'—'} · ${candidate.id}`);option.value='match:'+candidate.id;select.append(option)}
  const decision=importReview.decisions.get(row.row_key);select.value=decision?.action==='match'?'match:'+decision.asset_id:decision?.action==='review'?'':decision?.action||'';
  select.onchange=()=>updateImportDecision(row.row_key,select.value);label.append(select);card.append(label);
  if(row.candidates.length){const existing=el('details',null,'import-existing-matches');existing.append(el('summary',`Compare ${row.candidates.length} possible existing ${row.candidates.length===1?'asset':'assets'}`));
   for(const candidate of row.candidates){const record=el('div',null,'import-existing-record');record.append(el('h4',candidate.name),el('p',`${candidate.id} · ${candidate.source_sheet} · source row ${candidate.source_row||'—'}`));importEvidence(record,candidate,candidate.inspections,candidate.notes);existing.append(record)}card.append(existing)}
  }
   cards.append(card);
  }
  if(paired)renderImportPairChoice(rows,cards,group);else group.append(cards);section.append(group);
 }
 const button=el('button','Update preview');button.type='button';button.id='import-resolve';button.disabled=!importReview.dirty.size;button.onclick=resolveImportPreview;section.append(button);out.append(section);
}

function renderFirstImportAudit(out,result){
 const audit=result.first_import_audit;
 const panel=el('section',null,'first-import-audit');
 panel.append(el('h2','Check your first import'),
  el('p',`Asset tabs · ${audit.asset_tab_count}   /   Reference tabs · ${audit.reference_tabs.length}   /   Matches to resolve · ${result.unresolved_count||0}`),
  el('p',`${audit.assets_with_blockers} proposed assets have quality issues that would keep them out of a trusted snapshot until resolved. Those issues are separate from the identity decisions.`));
 if(audit.readiness_note)panel.append(el('p',audit.readiness_note,'muted'));
 if(result.unresolved_count){
  const jump=el('button','Go to identity decisions','secondary');jump.type='button';
  jump.onclick=()=>{const first=out.querySelector('.import-conflict-card:not(.import-conflict-resolved) :is(select,input[type=radio])');first?.focus()};
  panel.append(jump);
 }
 const coverage=el('details');
 const classes={sequence_only:'Sequence-only placeholders',note_or_reference:'Notes and references',possible_equipment:'Possible equipment',unclassified:'Needs classification'};
 if(audit.coverage_class_counts){
  const counts=Object.entries(classes).filter(([key])=>audit.coverage_class_counts[key]).map(([key,label])=>label+': '+audit.coverage_class_counts[key]);
  if(counts.length)panel.append(el('p','Evidence-only rows ('+counts.join(' · ')+'). These labels are suggestions; no assets were added.'));
 }
 coverage.append(el('summary',`Check ${audit.coverage_rows.length} populated rows not imported as assets`));
 for(const row of audit.coverage_rows){
  const item=el('div',null,row.priority===0?'import-audit-priority':'import-audit-row');
  item.append(el('strong',row.sheet+' · Excel row '+row.row+(classes[row.suggested_class]?' · '+classes[row.suggested_class]:'')),el('p',row.reason));
  for(const cell of row.cells)item.append(el('p',`${cell.cell}: ${cell.value}${cell.truncated?'…':''}`,'import-audit-source'));
  if(row.additional_cells)item.append(el('p',`${row.additional_cells} more populated cells in the source workbook.`));
  coverage.append(item);
 }
 if(audit.coverage_rows.length)panel.append(coverage);
 const reference=el('details');
 reference.append(el('summary',`See which ${audit.reference_tabs.length} tabs are reference only`));
 for(const tab of audit.reference_tabs)reference.append(el('p',`${tab.sheet}: ${tab.rows} populated rows retained as reference, no assets created.`));
 if(audit.reference_tabs.length)panel.append(reference);
 if(audit.schedule_flags.length){
  const dates=el('details');dates.append(el('summary',`${audit.schedule_flags.length} next-inspection cells contain text worth checking`));
  dates.append(el('p','Check whether these entries describe a real scheduling trigger. This preview does not change dates, statuses or eligibility.'));
  for(const row of audit.schedule_flags)dates.append(el('p',`${row.sheet} · ${row.cell} · ${row.asset_name} (${row.scope}): ${row.value}`,'import-audit-source'));
  panel.append(dates);
 }
 if(audit.source_warnings)panel.append(el('p',`${audit.source_warnings} asset-source formula cells have no saved Excel result. The formulas are preserved; no value was invented.`));
 out.append(panel);
}
function renderImportPreview(result){
 if(result.format==='legacy'&&!Array.isArray(result.conflicts))throw Error('The running app server needs restarting for duplicate review. Close the app terminal, start Inspection App again, and reload this page.');
 importBusy=false;
 previewToken=result.token;
 importReview={token:result.token,conflicts:result.conflicts||[],decisions:new Map(),dirty:new Set(),partial:!!result.partial,draftKey:result.digest?JSON.stringify([typeof dataEpoch==='string'?dataEpoch:'initial',result.digest,result.included_sheets||[]]):null};
 for(const row of importReview.conflicts)if(row.decision)importReview.decisions.set(row.row_key,{row_key:row.row_key,...row.decision});
 if(importReview.draftKey)restoreImportDraft(importReview);
 if(importReview.dirty.size)previewToken=null;
 const out=$('#import-result');
 const quantity=(n,label)=>n+' '+label+(n===1?'':'s');
 out.replaceChildren(el('h2',`Preview · ${quantity(result.counts.Assets,'asset')} · ${quantity(result.counts['Inspection Plan'],'inspection')}`),
  el('p',`${result.additions} new · ${quantity(result.updates,'matching record')} reviewed for update`));
 const impact=el('p');impact.id='import-mode-impact';impact.dataset.retained=result.retained;impact.setAttribute('role','status');out.append(impact);
 if(result.format==='legacy'){
  out.append(el('p',`Original workbook · ${quantity(result.included_sheets.length,'tab')} included · ${result.excluded_sheets.length} excluded`));
  if(result.excluded_sheets.length)out.append(el('p','Excluded tabs: '+result.excluded_sheets.join(', ')));
  if(result.skipped_count)out.append(el('p',`${result.skipped_count} incoming rows skipped. Existing records are retained; merge mode is required.`));
  if(result.remembered_count)out.append(el('p',`Reused ${result.remembered_count} saved identity decisions for unchanged source rows. You can review or change them below.`,'info'));
 }
 if(result.digest){const archive=el('a','Download the exact archived source workbook');archive.href='/api/source/'+result.digest;archive.download='source-'+result.digest.slice(0,12)+'.xlsx';out.append(archive)}
 if(result.first_import_audit)renderFirstImportAudit(out,result);
 for(const warning of result.warnings||[])out.append(el('p',warning,'info'));
 for(const error of result.errors)out.append(el('p',error,'error'));
 renderImportConflicts(out,result);
 if(result.format==='legacy'){
  const sheets=el('details');sheets.append(el('summary','Included tabs and review items'));
  for(const sheet of result.sheet_summary){sheets.append(el('p',sheet.role==='reference'?`${sheet.name}: reference cells only`:`${sheet.name}: ${sheet.assets} extracted assets · ${sheet.inspections} inspection entries (before skipped rows)`));if(sheet.populated_rows!==undefined)sheets.append(el('p',`${sheet.populated_rows} populated rows accounted for. ${(sheet.unclassified_rows||[]).length} rows retained without asset classification.`));if(sheet.unclassified_rows?.length)sheets.append(el('p',`Check possible notes or missed assets in ${sheet.name}, rows ${sheet.unclassified_rows.join(', ')}. Their source values are preserved; they have not been silently treated as equipment.`,'error'))}
  sheets.append(el('p',`${result.counts['Review Items']} date/status review items. These are separate from identity decisions and can be checked after import. Workbook images, embedded objects and formatting are not imported; keep the original file.`));out.append(sheets);
 }
 const changed=result.comparison.filter(row=>row.status==='changed'),added=result.comparison.filter(row=>row.status==='new');
 const summary=el('details',null,'comparison');summary.append(el('summary',`Compare records · ${changed.length} with shown differences · ${added.length} new`),el('p','Shows current and incoming values, including notes and technical details. Verified master values and retained scope decisions are protected. Other unverified edits may be replaced. Review the outcome shown for every difference before applying.'));
 const body=el('div'),more=el('button','Show 100 more records','secondary');
 more.type='button';more.hidden=true;
 const items=[...changed,...added];let offset=0;
 const appendPage=()=>{
  const stop=Math.min(offset+100,items.length);
  for(;offset<stop;offset++){
   const item=items[offset];
   const outcomes={keep_owner_scope:'Keep master scope',keep_verified:'Keep verified master value'};
   if(item.status==='new'){body.append(el('p','New: '+item.name+' · '+item.id));continue;}
   const row=el('div',null,'comparison-row');row.append(el('strong',`${item.name} · ${item.id}`));for(const change of item.changes)row.append(el('p',`${change.field}: previous source ${change.previous_source===null||change.previous_source===undefined?'not recorded':change.previous_source||'Blank'} · current master ${change.current||'Blank'} · incoming ${change.incoming||'Blank'}${change.disposition?' · '+(outcomes[change.disposition]||change.disposition):''}${change.explanation?' · '+change.explanation:''}`));
   body.append(row);
  }
  more.hidden=offset>=items.length;
  if(!more.hidden)more.textContent='Show '+Math.min(100,items.length-offset)+' more records ('+offset+' of '+items.length+' shown)';
 };
 summary.ontoggle=()=>{if(summary.open&&offset===0)appendPage();};
 more.onclick=appendPage;
 summary.append(body,more);out.append(summary);
 const ready=$('#import-apply-readiness');
 const needsCoverage=(result.sheet_summary||[]).some(s=>s.unclassified_rows?.length);
 const blockers=!!result.errors.length||!!importReview.dirty.size||!!result.unresolved_count;
 const updateReady=checked=>{
  $('#apply').hidden=blockers;
  $('#apply').disabled=blockers||!checked;
  ready.textContent=result.unresolved_count?'Resolve the highlighted identity decisions, then click Update preview.':
   importReview.dirty.size?'Check your choices with Update preview before applying.':
   result.errors.length?'Fix the import errors above and preview again.':
   !checked?'Review the rows not classified as assets and tick the coverage acknowledgement to enable Apply.':'Preview ready. Apply will show a final confirmation before saving.';
 };
 if(needsCoverage){
  const label=el('label'),check=el('input');check.type='checkbox';check.id='import-coverage-ack';
  check.onchange=()=>{updateReady(check.checked);if(typeof renderImportProgress==='function')renderImportProgress()};
  label.append(check,el('span','I reviewed the rows not classified as assets and accept this extraction coverage. Original values remain archived.'));out.append(label);
 }
 updateReady(!needsCoverage);renderImportSheets();
}

async function resolveImportPreview(){
 if(importBusy||!importReview.token||!importReview.dirty.size)return;
 const resolutions=[...importReview.dirty].map(key=>importReview.decisions.get(key));
 const base=importReview.token,key=importReview.draftKey,generation=++importGeneration,file=importFile;
 previewToken=null;$('#apply').hidden=true;importBusy=true;$('#import-resolve').disabled=true;
 $('#import-resolution-status').textContent='Checking your choices…';
 for(const input of document.querySelectorAll('.import-conflict-card select, .import-pair-control input[type=radio]'))input.disabled=true;
 renderImportSheets();
 try{
  const result=await api('/api/import/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:base,resolutions})});
  if(!importResponseIsCurrent(generation,file))return;
  clearImportDraft(key);importBusy=false;renderImportPreview(result);message('');
 }catch(error){
  if(importResponseIsCurrent(generation,file)){
   $('#import-resolution-status').textContent=error.message;message(error.message,true);importBusy=false;
   $('#import-resolve').disabled=false;for(const input of document.querySelectorAll('.import-conflict-card select, .import-pair-control input[type=radio]'))input.disabled=false;
  }
 }finally{if(importResponseIsCurrent(generation,file)){importBusy=false;renderImportSheets()}}
}

let reviewRefreshTimer=null,reviewRefreshGeneration=0;
function reviewPreviewPayload(asset){return {id:asset.id||'draft',name:asset.name,family:asset.family,record_status:asset.record_status,inspections:asset.inspections||[],review_items:asset.review_items||[]}}
function applyReviewPreview(asset,preview){
 for(const inspection of asset.inspections||[]){const current=(preview.inspections||[]).find(i=>i.inspection_type===inspection.inspection_type);if(current){inspection.review_status=current.review_status;inspection.review_reason=current.review_reason;inspection.review_summary_generated=current.review_summary_generated}}
 for(const [index,item] of (asset.review_items||[]).entries()){if(preview.review_items?.[index])item.review_status=preview.review_items[index].review_status}
}
function scheduleReviewRefresh(){
 if(typeof editing==='undefined'||!editing)return;
 const generation=++reviewRefreshGeneration;clearTimeout(reviewRefreshTimer);
 reviewRefreshTimer=setTimeout(async()=>{
  const asset=editing,payload=reviewPreviewPayload(asset),before=JSON.stringify(payload);
  try{const preview=await api('/api/assets/review-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:before});
   if(generation!==reviewRefreshGeneration||editing!==asset||JSON.stringify(reviewPreviewPayload(asset))!==before)return;
   applyReviewPreview(asset,preview);
   for(const comment of document.querySelectorAll('[data-review-rule]')){if(['ambiguous-date','chronology','missing-schedule','source-review','source-review-item'].includes(comment.dataset.reviewRule))comment.hidden=!(preview.review_findings||[]).some(f=>f.rule_id===comment.dataset.reviewRule&&f.field===comment.dataset.reviewField)}
   for(const notice of document.querySelectorAll('[data-inspection-review]')){const inspection=asset.inspections.find(i=>i.inspection_type===notice.dataset.inspectionReview);notice.hidden=inspection?.review_status!=='Review';for(const input of notice.querySelectorAll('input,select,textarea'))input.disabled=notice.hidden;if(!notice.hidden){const comment=notice.querySelector('p.error');if(comment)comment.textContent='Needs review: '+inspection.review_reason}}
   for(const control of document.querySelectorAll('[data-review-index]')){control.hidden=asset.review_items[Number(control.dataset.reviewIndex)]?.review_status!=='Review';for(const input of control.querySelectorAll('input,select,textarea'))input.disabled=control.hidden}
   for(const group of document.querySelectorAll('[data-review-items-group]')){const empty=!(asset.review_items||[]).some(item=>item.review_status==='Review');for(const child of group.children)child.hidden=empty;}
  }catch(error){/* Incomplete draft dates remain editable; save validates and reconciles. */}
 },200);
}
