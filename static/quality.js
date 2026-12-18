function verificationLabel(field){const labels={name:'Description',family:'Asset family',record_status:'Record status',identity:'Equipment identity (including untagged assets)',context:'Identifiable location or context',location_from:'Location',unit_or_location_to:'Unit / destination',tag_original:'Tag',asset_number_original:'Asset number',oracle_description:'Oracle description',plant:'Plant',field:'Field',parent_group:'Parent group',applicable:'Inspection applicability',next_inspection_month:'Next inspection month',last_inspection_month:'Last inspection month',scheduling_condition:'Scheduling condition',condition_review_by:'Condition review-by month',inspection_type:'Inspection type'};if(field.startsWith('inspections.')){const [,kind,...key]=field.split('.');return kind+' · '+(labels[key.join('.')]||key.join(' ').replaceAll('_',' '))}return labels[field]||field.replaceAll('_',' ').replaceAll('.',' · ')}
function verificationValue(value){if(value&&typeof value==='object'){return Object.entries(value).filter(([,v])=>v!==null&&v!==undefined&&v!=='').map(([k,v])=>verificationLabel(k)+': '+String(v)).join(' · ')||'No identifiers recorded — confirm using description and location'}return String(value??'Blank')}
function batchVerificationValue(value){if(value&&typeof value==='object'){return Object.entries(value).map(([key,item])=>verificationLabel(key)+': '+(item===null||item===undefined||item===''?'Blank':String(item))).join(' · ')||'Blank'}return String(value??'Blank')}
/* Explicit verification and quality review. Draft choices never change the master. */
function checkedVerificationFields(inputs){return Array.from(inputs).filter(i=>i.checked).map(i=>i.value)}
let qualityState=null;
let qualityPage=1,excludedPage=1,qualityGeneration=0,qualitySearchTimer=null;
let bulkVerificationPreview=null,bulkVerificationPage=1,bulkVerificationSearch='';
const bulkVerificationPageSize=25;
let bulkVerificationLoading=false,bulkVerificationSaving=false;
async function openSelectedVerification(){
 if(bulkVerificationLoading||bulkVerificationSaving)return;
 const asset_ids=Array.from(selectedAssets);
 if(!asset_ids.length){message('Select assets in the register first.',true);return}
 const button=$('#verify-selected'),label=button.textContent;
 bulkVerificationLoading=true;
 button.disabled=true;button.ariaBusy='true';button.textContent='Loading preview…';
 try{
  const preview=await api('/api/verification/bulk/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({asset_ids})});
  if(activeView!=='assets')return;
  if(asset_ids.length!==selectedAssets.size||asset_ids.some(id=>!selectedAssets.has(id))){
   message('Selection changed. Open verification again to review the current selection.');
   return;
  }
  bulkVerificationPreview=preview;
  bulkVerificationPage=1;bulkVerificationSearch='';
  $('#batch-verification-search').value='';$('#batch-verification-evidence').value='';
  $('#batch-verification-confirm').checked=false;$('#batch-verification-error').textContent='';
  renderBulkVerificationPreview();
  $('#batch-verification-dialog').showModal();
 }catch(error){message(error.message,true)}
 finally{
  bulkVerificationLoading=false;
  button.ariaBusy='false';button.disabled=!selectedAssets.size;button.textContent=label;
 }
}
function renderBulkVerificationPreview(){if(!bulkVerificationPreview)return;const preview=bulkVerificationPreview,body=$('#batch-verification-list'),query=bulkVerificationSearch.trim().toLowerCase(),assets=preview.assets||[];body.replaceChildren();const fieldCount=assets.reduce((count,asset)=>count+asset.required_fields.length,0),blockerCount=assets.reduce((count,asset)=>count+asset.blockers.length,0);$('#batch-verification-summary').textContent=`${preview.asset_count} selected assets · ${fieldCount} core field values · ${blockerCount} open blockers. Every selected asset remains in scope.`;const filtered=assets.filter(asset=>!query||[asset.id,asset.name,asset.source?.sheet,asset.source?.row,...asset.required_fields.flatMap(field=>[verificationLabel(field.field),JSON.stringify(field.value)]),...asset.blockers].join(' ').toLowerCase().includes(query));const pages=Math.max(1,Math.ceil(filtered.length/bulkVerificationPageSize));bulkVerificationPage=Math.min(Math.max(1,bulkVerificationPage),pages);const start=(bulkVerificationPage-1)*bulkVerificationPageSize;for(const asset of filtered.slice(start,start+bulkVerificationPageSize)){const details=el('details',null,'batch-verification-asset');details.open=true;const source=asset.source?.sheet?`${asset.source.sheet} · row ${asset.source.row??'—'}`:'Manual record';details.append(el('summary',`${asset.name||'Unnamed asset'} · ${asset.id} · ${source}`));const fields=el('ul',null,'batch-verification-fields');for(const field of asset.required_fields)fields.append(el('li',`${verificationLabel(field.field)}: ${batchVerificationValue(field.value)}`));details.append(fields);if(asset.blockers.length){const blockers=el('ul',null,'batch-verification-blockers');for(const issue of asset.blockers)blockers.append(el('li',issue));details.append(blockers)}body.append(details)}if(!filtered.length)body.append(el('p','No preview rows match this search. The selected group remains unchanged.'));$('#batch-verification-page').textContent=`Showing ${filtered.length?start+1:0}–${Math.min(start+bulkVerificationPageSize,filtered.length)} of ${filtered.length} preview rows · page ${bulkVerificationPage} of ${pages} · ${assets.length} selected in total`;$('#batch-verification-prev').disabled=bulkVerificationPage===1;$('#batch-verification-next').disabled=bulkVerificationPage===pages;updateBulkVerificationApplyState()}
function updateBulkVerificationApplyState(){$('#batch-verification-apply').disabled=bulkVerificationSaving||!(bulkVerificationPreview&&$('#batch-verification-confirm').checked&&$('#batch-verification-evidence').value.trim())}
async function applyBulkVerification(){
 if(bulkVerificationSaving)return;
 const evidence=$('#batch-verification-evidence').value.trim();
 if(!bulkVerificationPreview||!evidence||!$('#batch-verification-confirm').checked){
  updateBulkVerificationApplyState();return;
 }
 const button=$('#batch-verification-apply'),label=button.textContent;
 const dialog=$('#batch-verification-dialog');
 bulkVerificationSaving=true;
 button.disabled=true;button.textContent='Saving verification…';
 for(const control of ['close','confirm','evidence'])$('#batch-verification-'+control).disabled=true;
 let result;
 try{
  result=await api('/api/verification/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({preview_id:bulkVerificationPreview.preview_id,revision:bulkVerificationPreview.revision,evidence})});
  dialog.close();bulkVerificationPreview=null;selectedAssets.clear();
  await load();await renderAssets();await loadQuality();
  message(`Verified ${result.verified_asset_count} assets and ${result.verified_field_count} field values. ${result.still_excluded_count} selected assets remain excluded until their blocking issues are resolved.`);
 }catch(error){
  if(result)message('Verification saved. Reload to refresh the register. '+error.message,true);
  else $('#batch-verification-error').textContent=error.message;
 }finally{
  bulkVerificationSaving=false;button.textContent=label;
  for(const control of ['close','confirm','evidence'])$('#batch-verification-'+control).disabled=false;
  updateBulkVerificationApplyState();
 }
}
function setQualityBusy(busy){
 $('#quality-rows').inert=busy;
 $('#quality-excluded').inert=busy;
 for(const button of document.querySelectorAll('#quality .pagination button'))button.inert=busy||!qualityState;
 $('#quality-next-issue').disabled=busy||!qualityState?.quality.issues.length;
 if(busy)$('#quality-page-info').textContent='Checking the register…';
}
async function loadQuality(){
 clearTimeout(qualitySearchTimer);
 const generation=++qualityGeneration;
 const filters={compact:true,page:qualityPage,excluded_page:excludedPage,size:50,
  search:$('#quality-search').value,severity:$('#quality-severity').value};
 setQualityBusy(true);
 try{
  const result=await api('/api/quality/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(filters)});
  if(generation!==qualityGeneration)return;
  qualityState=result;qualityPage=result.page;excludedPage=result.readiness.excluded_page;
  renderQuality();
  setQualityBusy(false);
  if(!$('#snapshot-panel').hidden)await loadSnapshots();
 }catch(error){
  if(generation!==qualityGeneration)return;
  qualityState=null;
  $('#quality-rows').replaceChildren();
  $('#quality-excluded').replaceChildren();
  $('#quality-summary').textContent='Checks unavailable. Use Refresh checks to retry.';
  $('#quality-page-info').textContent='';
  $('#excluded-page-info').textContent='';
  setQualityBusy(false);
  message(error.message,true);
 }
}
function renderDateReviewPanels(counts){
 $('#date-tools').hidden=!Object.values(counts||{}).some(n=>n>0);
 for(const [id,key] of [['century-panel','century'],['named-year-panel','named_year'],['month-year-panel','month_year'],['year-only-panel','year_only']])$('#'+id).hidden=!(counts?.[key]>0);
}
function renderQuality(){
 if(!qualityState)return;const {quality,readiness}=qualityState;
 renderDateReviewPanels(qualityState.date_review_counts);
 $('#quality-summary').textContent=`${readiness.eligible_count} passed checks and eligible · ${readiness.excluded_count} excluded from a trusted snapshot · ${quality.issue_count} open issues across ${quality.affected_assets} assets`;
 const body=$('#quality-rows');body.replaceChildren();
 const list=quality.issues;
 $('#quality-page-info').textContent=quality.filtered_issue_count+(quality.filtered_issue_count===1?' matching issue':' matching issues')+' · Page '+qualityState.page+' of '+qualityState.pages;
 $('#quality-prev').disabled=qualityState.page===1;
 $('#quality-next').disabled=qualityState.page===qualityState.pages;
 $('#excluded-page-info').textContent=readiness.excluded_count+(readiness.excluded_count===1?' excluded asset':' excluded assets')+' · Page '+readiness.excluded_page+' of '+readiness.excluded_pages;
 $('#excluded-prev').disabled=readiness.excluded_page===1;
 $('#excluded-next').disabled=readiness.excluded_page===readiness.excluded_pages;
 const navigationRows=list.map(issue=>({assetId:issue.asset_id,issue}));
 for(const [index,issue] of list.entries()){const row=el('tr',null,`quality-issue-row ${issue.severity==='blocking'?'quality-blocking':'quality-warning'}`),severity=el('td'),badge=el('span',issue.severity==='blocking'?'Blocking issue':'Warning','quality-severity-badge '+(issue.severity==='blocking'?'blocking':'warning'));severity.append(badge);const asset=assets.find(item=>item.id===issue.asset_id);const identity=el('td',asset?assetDisplayName(asset):issue.asset_id);
 const tag=asset?.tag_original||asset?.asset_number_original,name=identity.textContent;
 if(tag&&tag!==identity.textContent)identity.append(el('small',tag,'asset-context'));
 row.append(severity,identity,el('td',verificationLabel(issue.field)),el('td',issue.message));const actions=el('td'),open=el('button','Open asset','secondary');open.setAttribute('aria-label','Open asset '+name+(tag&&tag!==name?' · '+tag:''));open.onclick=()=>openEditor(issue.asset_id,{issue,attentionNavigation:{rows:navigationRows,index,attention:false}});actions.append(open);if(['chronology','source-review','source-review-item','incoming-difference','identity-collision'].includes(issue.rule_id)){const resolve=el('button',issue.rule_id==='incoming-difference'?'Keep current value':'Review exception','secondary');resolve.onclick=()=>openIssueReview(issue);actions.append(resolve)}row.append(actions);body.append(row)}
 if(!list.length){const row=el('tr'),cell=el('td',quality.issue_count?'No issues match. Try a different search or reset the filters.':'No open issues in this register.');cell.colSpan=5;row.append(cell);body.append(row)}
 const excluded=$('#quality-excluded');excluded.replaceChildren();for(const asset of readiness.excluded){const item=el('details'),title=el('summary',asset.name+' · '+asset.reasons.length+(asset.reasons.length===1?' reason':' reasons'));item.append(title);for(const reason of asset.reasons)item.append(el('p',reason.startsWith('Verify ')?'Verify '+verificationLabel(reason.slice(7)):reason));const verify=el('button','Open asset to correct issues','secondary');verify.setAttribute('aria-label','Open '+asset.name+' to correct issues');verify.onclick=()=>openEditor(asset.asset_id);item.append(verify);excluded.append(item)}
}
async function openVerification(assetId){try{
 const data=await api('/api/verification/'+encodeURIComponent(assetId));const dialog=$('#verification-dialog'),body=$('#verification-fields');body.replaceChildren();$('#verification-evidence').value='';$('#verification-error').textContent='';
 if(data.source?.sheet)body.append(el('p',`Source: ${data.source.sheet} · row ${data.source.row||'—'}. Original cell values are available in the asset Source tab.`));const requiredBody=el('div'),optional=el('details'),optionalBody=el('div');optional.append(el('summary','Optional fields and imported metadata'),optionalBody);body.append(requiredBody,optional);
 for(const item of [...data.fields].sort((a,b)=>Number(b.required)-Number(a.required))){const label=el('label',null,'verification-field'),box=el('input');box.type='checkbox';box.value=item.field;box.checked=false;const info=el('span');info.append(el('strong',verificationLabel(item.field)+(item.required?' · core field':'')),el('small',verificationValue(item.value)));label.append(box,info);markFieldState(label,item.verified?'verified':'review',item.verified?'Verified for current value':'Not manually verified · optional');(item.required?requiredBody:optionalBody).append(label)}
 if(data.history?.length){const history=el('details');history.append(el('summary','Verification evidence and history'));for(const entry of data.history)history.append(el('p',`${verificationLabel(entry.field)} · ${entry.verified_at} · ${entry.actor}: ${entry.evidence}${entry.active?'':' (historical)'}`));body.append(history)}
 const save=$('#verification-confirm');save.onclick=async()=>{save.disabled=true;try{const fields=checkedVerificationFields(body.querySelectorAll('input'));await api('/api/verification',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({asset_id:assetId,version:data.version,fields,evidence:$('#verification-evidence').value})});dialog.close();await load();await loadQuality();message('Selected fields verified. Unchecked fields retain their existing state.')}catch(error){$('#verification-error').textContent=error.message}finally{save.disabled=false}};
 dialog.showModal();
 }catch(error){message(error.message,true)}}
function openIssueReview(issue){const dialog=$('#issue-dialog');$('#issue-detail').textContent=issue.message;$('#issue-evidence').value='';$('#issue-error').textContent='';$('#issue-confirm').onclick=async()=>{const button=$('#issue-confirm');button.disabled=true;try{await api('/api/quality/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({issue_id:issue.issue_id,revision:qualityState.quality.revision,disposition:issue.rule_id==='incoming-difference'?'resolved':'accepted_exception',evidence:$('#issue-evidence').value})});dialog.close();await load();await loadQuality()}catch(error){if(dialog.open)$('#issue-error').textContent=error.message;else message('Review saved. Reload to refresh the register. '+error.message,true)}finally{button.disabled=false}};dialog.showModal()}
function setupQuality(){
 $('#verify-selected').onclick=openSelectedVerification;
 $('#batch-verification-dialog').addEventListener('cancel',event=>{if(bulkVerificationSaving)event.preventDefault()});
 $('#batch-verification-close').onclick=()=>$('#batch-verification-dialog').close();
 $('#batch-verification-search').oninput=()=>{bulkVerificationSearch=$('#batch-verification-search').value;bulkVerificationPage=1;renderBulkVerificationPreview()};
 $('#batch-verification-prev').onclick=()=>{bulkVerificationPage--;renderBulkVerificationPreview()};$('#batch-verification-next').onclick=()=>{bulkVerificationPage++;renderBulkVerificationPreview()};
 $('#batch-verification-evidence').oninput=updateBulkVerificationApplyState;$('#batch-verification-confirm').onchange=updateBulkVerificationApplyState;$('#batch-verification-apply').onclick=applyBulkVerification;
 const tabs=document.querySelectorAll('#quality-nav button');
 for(const tab of tabs)tab.onclick=()=>{
  for(const other of tabs){
   other.setAttribute('aria-pressed',String(tab===other));
   $('#'+other.getAttribute('aria-controls')).hidden=tab!==other;
  }
  if(!$('#snapshot-panel').hidden)loadSnapshots();
 };
 $('#quality-refresh').onclick=async()=>{
  try{await load();await loadQuality()}catch(error){message(error.message,true)}
 };
 $('#quality-next-issue').onclick=()=>{
  const issues=qualityState?.quality.issues||[];
  if(!issues.length)return;
  const rows=issues.map(issue=>({assetId:issue.asset_id,issue}));
  openEditor(rows[0].assetId,{issue:rows[0].issue,attentionNavigation:{rows,index:0,attention:false}});
 };
 $('#quality-severity').onchange=()=>{qualityPage=1;loadQuality()};
 $('#quality-reset').onclick=()=>{
  $('#quality-search').value='';$('#quality-severity').value='';
  qualityPage=1;loadQuality();
 };
 $('#quality-search').oninput=()=>{
  clearTimeout(qualitySearchTimer);qualityGeneration++;setQualityBusy(true);
  qualitySearchTimer=setTimeout(()=>{qualityPage=1;loadQuality()},220);
 };
 $('#quality-prev').onclick=()=>{qualityPage--;loadQuality()};
 $('#quality-next').onclick=()=>{qualityPage++;loadQuality()};
 $('#excluded-prev').onclick=()=>{excludedPage--;loadQuality()};
 $('#excluded-next').onclick=()=>{excludedPage++;loadQuality()};
 $('#verification-close').onclick=()=>{if(!$('#verification-evidence').value&&!checkedVerificationFields($('#verification-fields').querySelectorAll('input')).length||confirm('Discard this verification draft? No verification has been saved.'))$('#verification-dialog').close()};
 $('#issue-close').onclick=()=>{if(!$('#issue-evidence').value||confirm('Discard this review draft?'))$('#issue-dialog').close()};
 for(const [id,button] of [['verification-dialog','verification-close'],['issue-dialog','issue-close']])$('#'+id).addEventListener('cancel',event=>{event.preventDefault();$('#'+button).click()});
 $('#snapshot-create').onclick=async()=>{const button=$('#snapshot-create');button.disabled=true;try{if(!qualityState)await loadQuality();if(!qualityState)return;const result=await api('/api/snapshots',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:$('#snapshot-name').value,revision:qualityState.readiness.revision})});const blob=new Blob([JSON.stringify(result,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=el('a');link.href=url;link.download='master-snapshot-'+result.snapshot_id+'.json';link.click();URL.revokeObjectURL(url);await loadSnapshots();message(`Snapshot saved: ${result.assets.length} eligible assets; ${result.excluded.length} excluded assets listed with reasons.`)}catch(error){message(error.message,true)}finally{button.disabled=false}};
}
if(typeof document!=='undefined')setupQuality();

async function loadBackupStatus(){try{const status=await api('/api/backup-status');$('#backup-folder').value=status.folder||'';$('#backup-copy-status').textContent=`Local backup: ${status.local_at?new Date(status.local_at).toLocaleString():'not run yet'}. Last successful recovery copy: ${status.independent_at?new Date(status.independent_at).toLocaleString() :status.independent_pending?'first copy pending (runs automatically before a change)':'not completed'}. ${status.error||''}`;if(status.retention_warning)$('#backup-copy-status').textContent+=' Retention: '+status.retention_warning;$('#backup-copy-status').className=status.error||status.retention_warning?'error':''}catch(error){message(error.message,true)}}
function setupRecoveryAndBulk(){
 $('#backup-folder-save').onclick=async()=>{const button=$('#backup-folder-save');button.disabled=true;try{const result=await api('/api/backup-folder/browse',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(result.cancelled)return;await loadBackupStatus();message('Backup folder saved. The app will try the first copy automatically before a change.')}catch(error){message(error.message,true)}finally{button.disabled=false}};
 $('#backup-copy-test').onclick=async()=>{const button=$('#backup-copy-test');button.disabled=true;try{
  const result=await api('/api/backup-test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  if(result.independent_success)message('Local backup and recovery copy saved.');
  else message('Local backup saved. Recovery copy failed. '+(result.error||'Check the backup folder.'),true);
  await loadBackupStatus();await loadBackups();
 }catch(error){message(error.message,true)}finally{button.disabled=false}};
 $('#recovery-download').onclick=async()=>{try{const response=await fetch('/api/recovery/export');if(!response.ok){const error=await response.json();throw Error(error.error)}const blob=await response.blob(),url=URL.createObjectURL(blob),link=el('a');link.href=url;link.download='inspection-master-recovery.zip';link.click();URL.revokeObjectURL(url)}catch(error){message(error.message,true)}};
 $('#recovery-restore').onclick=async()=>{const file=$('#recovery-file').files[0];if(!file){message('Choose a recovery package first.',true);return}if(!confirm('Restore this recovery package? The current database will be backed up before replacement.'))return;const button=$('#recovery-restore');button.disabled=true;try{const result=await api('/api/recovery/restore',{method:'POST',body:await file.arrayBuffer()});selectedAssets.clear();resetImportState();await load();await loadBackupStatus();await loadBackups();if(typeof showRestoreWarning==='function')showRestoreWarning(result.warning);message('Recovery package restored. '+result.archives_restored+' source workbook files added.'+(result.warning?' '+result.warning:''),!!result.warning)}catch(error){message(error.message,true)}finally{button.disabled=false}};
 let preview=null,scope=[],generation=0,previewSignature=null;
 const signature=()=>JSON.stringify({asset_ids:scope,operation:{field:$('#bulk-field').value,operation:$('#bulk-operation').value,value:$('#bulk-value').value}});
 const invalidate=()=>{generation++;preview=null;previewSignature=null;$('#bulk-apply').disabled=true;$('#bulk-changes').replaceChildren()};
 for(const id of ['bulk-field','bulk-operation','bulk-value']){const control=$('#'+id);control.addEventListener('input',invalidate);control.addEventListener('change',invalidate)}
 $('#bulk-open').onclick=()=>{scope=Array.from(selectedAssets);invalidate();$('#bulk-reason').value='';$('#bulk-error').textContent='';$('#bulk-scope').textContent=`${scope.length} explicitly selected assets: ${scope.join(', ')}`;$('#bulk-dialog').showModal()};
 $('#bulk-close').onclick=()=>{if(!preview&&!$('#bulk-reason').value||confirm('Discard this bulk correction draft?'))$('#bulk-dialog').close()};
 $('#bulk-dialog').addEventListener('close',invalidate);
 $('#bulk-dialog').addEventListener('cancel',event=>{event.preventDefault();$('#bulk-close').click()});
 $('#bulk-preview').onclick=async()=>{invalidate();const request=signature(),sequence=generation,details=JSON.parse(request);try{const result=await api('/api/bulk/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:request});if(sequence!==generation||request!==signature()||!$('#bulk-dialog').open)return;preview=result;previewSignature=request;const body=$('#bulk-changes');body.replaceChildren(el('p',`Field: ${verificationLabel(details.operation.field)} · Operation: ${details.operation.operation} · Value: ${details.operation.value||'Blank'}. ${preview.selected_count} selected assets; ${preview.changes.length} values will change.`));for(const change of preview.changes)body.append(el('p',`${change.asset_id}: ${String(change.before??'Blank')} → ${String(change.after??'Blank')}`));$('#bulk-apply').disabled=!preview.changes.length}catch(error){if(sequence===generation&&request===signature()&&$('#bulk-dialog').open)$('#bulk-error').textContent=error.message}};
 $('#bulk-apply').onclick=async()=>{if(!preview||previewSignature!==signature()||!$('#bulk-dialog').open){invalidate();return}const button=$('#bulk-apply'),selectedPreview=preview,sequence=generation;button.disabled=true;try{const result=await api('/api/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:selectedPreview.preview_id,revision:selectedPreview.revision,reason:$('#bulk-reason').value})});try{sessionStorage.setItem('inspection-last-bulk',result.operation_id)}catch{}$('#bulk-revert-last').hidden=false;$('#bulk-revert-last').dataset.operation=result.operation_id;if(sequence===generation)$('#bulk-dialog').close();await load();renderAssets();message('Reviewed bulk correction saved. Changed fields will be reassessed against the data-quality criteria.')}catch(error){if(sequence===generation)$('#bulk-error').textContent=error.message}finally{if(sequence===generation)button.disabled=!(preview&&previewSignature===signature())}};
}
if(typeof document!=='undefined')setupRecoveryAndBulk();
function setupConsolidation(){
 let ids=[],preview=null,generation=0,previewSignature=null;
 const signature=()=>JSON.stringify({survivor_id:$('#consolidate-survivor').value,duplicate_id:ids.find(id=>id!==$('#consolidate-survivor').value)});
 const invalidate=()=>{generation++;preview=null;previewSignature=null;$('#consolidate-apply').disabled=true;$('#consolidate-conflicts').replaceChildren()};
 $('#consolidate-open').onclick=()=>{ids=Array.from(selectedAssets);if(ids.length!==2){message('Select exactly two assets to review as duplicates.',true);return}const select=$('#consolidate-survivor');select.replaceChildren();for(const id of ids){const option=el('option',(assets.find(a=>a.id===id)?.name||id)+' · '+id);option.value=id;select.append(option)}invalidate();$('#consolidate-evidence').value='';$('#consolidate-error').textContent='';$('#consolidate-dialog').showModal()};
 $('#consolidate-survivor').onchange=invalidate;
 $('#consolidate-dialog').addEventListener('close',invalidate);
 $('#consolidate-preview').onclick=async()=>{invalidate();const request=signature(),sequence=generation,scope=JSON.parse(request);try{const result=await api('/api/consolidation/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:request});if(sequence!==generation||request!==signature()||!$('#consolidate-dialog').open)return;if(result.survivor.id!==scope.survivor_id||result.duplicate.id!==scope.duplicate_id)throw Error('Preview does not match the selected records. Preview again.');preview=result;previewSignature=request;const body=$('#consolidate-conflicts');body.replaceChildren(el('p',`Keep ${preview.survivor.id}; retire ${preview.duplicate.id}. ${preview.conflicts.length} conflicts need a decision. All nonconflicting evidence will be retained.`));for(const conflict of preview.conflicts){const label=el('label',verificationLabel(conflict.field)),select=el('select');select.dataset.field=conflict.field;for(const [value,text] of [['','Choose the checked value'],['survivor','Keep survivor: '+verificationValue(conflict.survivor)],['duplicate','Use duplicate: '+verificationValue(conflict.duplicate)]]){const option=el('option',text);option.value=value;select.append(option)}label.append(select);body.append(label)}$('#consolidate-apply').disabled=false}catch(error){if(sequence===generation&&request===signature()&&$('#consolidate-dialog').open)$('#consolidate-error').textContent=error.message}};
 $('#consolidate-apply').onclick=async()=>{if(!preview||previewSignature!==signature()||!$('#consolidate-dialog').open){invalidate();return}const button=$('#consolidate-apply'),selectedPreview=preview,sequence=generation;button.disabled=true;try{const choices={};for(const select of $('#consolidate-conflicts').querySelectorAll('select'))choices[select.dataset.field]=select.value;const result=await api('/api/consolidation/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:selectedPreview.preview_id,revision:selectedPreview.revision,choices,evidence:$('#consolidate-evidence').value})});if(sequence===generation){$('#consolidate-dialog').close();selectedAssets.clear()}await load();renderAssets();message('Records consolidated. Survivor: '+result.survivor_id+'. Review changed fields before verification.')}catch(error){if(sequence===generation){$('#consolidate-error').textContent=error.message;button.disabled=false}}};
 $('#consolidate-close').onclick=()=>{if(!preview&&!$('#consolidate-evidence').value||confirm('Discard the consolidation draft?'))$('#consolidate-dialog').close()};
 $('#consolidate-dialog').addEventListener('cancel',event=>{event.preventDefault();$('#consolidate-close').click()});
}
if(typeof document!=='undefined')setupConsolidation();
async function loadStagedImports(){
 try{
  const batches=await api('/api/import/staged'),body=$('#staged-imports');
  body.replaceChildren();
  for(const batch of batches){
   const row=el('div',null,'subtle-panel');
   const button=el('button','Resume staged import');
   row.append(el('strong',`Saved preview · ${batch.assets} proposed ${batch.assets===1?'asset':'assets'} · ${batch.format==='legacy'?'Original':'Cleaned'} workbook`));
   row.append(el('p','Choosing another workbook cancels this preview, even if the new file cannot be read.'));
   button.onclick=async()=>{
    try{
     const result=await api('/api/import/resume',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:batch.token})});
     resetImportState(true);
     renderImportPreview(result);
     message('Staged import restored. Review the preview before applying.');
     $('#import-result').focus();
    }catch(error){message(error.message,true)}
   };
   const discard=el('button','Discard staged import','secondary');
   discard.onclick=()=>previewStoredCleanup({category:'staged',ids:[batch.token]});
   row.append(button,discard);
   body.append(row);
  }
 }catch(error){message(error.message,true)}
}
async function loadImportHistory(){
 const body=$('#import-history');if(!body)return;body.replaceChildren();
 try{
  const batches=await api('/api/import/history');
  $('#coverage-content').hidden=!batches.length;
  if(!batches.length)return;
  const showDismissed=$('#coverage-show-dismissed')?.checked===true;
  const withCoverage=typeof visibleSourceCoverage==='function'?visibleSourceCoverage(batches,showDismissed):batches.filter(batch=>!batch.evidence_deleted&&(showDismissed||!batch.dismissed)&&(batch.unclassified_count||batch.excluded_sheets?.length));
  if(!withCoverage.length){body.append(el('p',showDismissed?'No coverage entries to show.':'No active coverage entries. Enable Show dismissed coverage entries to review any you dismissed.'));return}
  for(const batch of withCoverage){
   const details=el('details'),summary=el('summary',`${batch.assets} assets · ${batch.unclassified_count} unclassified source rows · ${batch.excluded_sheets?.length||0} excluded tabs`);details.append(summary);
   if(batch.unclassified_rows?.length)for(const item of batch.unclassified_rows)details.append(el('p',`${item.sheet}: rows ${item.rows.join(', ')} remain outside the asset register.`));
   if(batch.excluded_sheets?.length)details.append(el('p','Excluded tabs: '+batch.excluded_sheets.join(', ')));
   if(batch.source_available){const link=el('a','Download exact archived source workbook');link.href='/api/source/'+batch.digest;link.download='source-'+batch.digest.slice(0,12)+'.xlsx';details.append(link)}
   else details.append(el('p',batch.source_archive_deleted?'The original workbook was intentionally deleted. Coverage metadata remains. Restore an earlier recovery package to recover the workbook.':'The exact source archive is unavailable or failed its checksum check. Restore a complete recovery package.','error'));
   if(batch.coverage_acknowledged)details.append(el('p','Coverage was acknowledged during import. These rows were retained as source evidence and were not converted into asset records.'));
   const dismiss=el('button',batch.dismissed?'Restore coverage entry':'Dismiss coverage entry','secondary');dismiss.type='button';dismiss.onclick=()=>setSourceCoverageDismissed(batch.batch_id,!batch.dismissed);details.append(dismiss);
   const remove=el('button','Delete stored import evidence','danger');remove.type='button';remove.onclick=()=>previewStoredCleanup({category:'imports',ids:[batch.batch_id]});details.append(remove);
   body.append(details)
  }
 }catch(error){$('#coverage-content').hidden=false;body.append(el('p',error.message,'error'))}
}
function renderImportProgress(){
 const ready=previewToken&&!$('#apply').hidden&&!$('#apply').disabled;
 const step=importCommitPending||ready?3:importReview.token?2:importInfo?1:0;
 const list=$('#import-progress');
 const labels=['Select workbook','Choose what to import','Check matches','Confirm import'];
 if(importBusy)labels[step]=importInfo?'Checking workbook matches…':'Reading workbook…';
 if(importCommitPending)labels[3]='Applying reviewed changes…';
 list.replaceChildren();
 for(const [index,text] of labels.entries()){
  const item=el('li',text);
  if(index===step)item.setAttribute('aria-current','step');
  if(index<step)item.className='complete';
  list.append(item);
 }
}
function renderActiveFilters(){const root=$('#active-filters');root.replaceChildren();if(typeof syncPreset==='function')syncPreset();for(const id of ['search','sheet','family','service','due-filter','review-filter','status','group-assets']){const control=$('#'+id);if(!control.value||(id==='status'&&control.value==='all'))continue;const text=control.options?control.options[control.selectedIndex]?.textContent:control.value;const button=el('button',text+' ×','secondary');button.setAttribute('aria-label','Clear filter: '+text);button.onclick=()=>{control.value=id==='status'?'all':'';assetPage=1;renderAssets()};root.append(button)}if($('#due-filter').value==='upcoming'){const now=currentMonth(),end=$('#period').value==='custom'?($('#custom-end').value||now):addMonths(now,Number($('#period').value));root.append(el('span',`Upcoming range: after ${now} through ${end}`))}}
function setupAppearance(){const control=$('#theme-choice'),toggle=$('#theme-toggle');let choice='system';try{choice=localStorage.getItem('inspection-theme')||'system'}catch{}const media=window.matchMedia('(prefers-color-scheme: light)');const save=()=>{try{localStorage.setItem('inspection-theme',choice)}catch{}};const apply=()=>{const theme=choice==='system'?(media.matches?'light':'dark'):choice;document.documentElement.dataset.theme=theme;const next=theme==='light'?'dark':'light';toggle.textContent=(next==='light'?'☼ ':'☾ ')+next[0].toUpperCase()+next.slice(1)+' mode';toggle.setAttribute('aria-label','Switch to '+next+' mode');toggle.title='Switch to '+next+' mode';control.value=choice};control.value=['system','light','dark'].includes(choice)?choice:'system';control.onchange=()=>{choice=control.value;save();apply()};toggle.onclick=()=>{choice=document.documentElement.dataset.theme==='light'?'dark':'light';save();apply()};media.addEventListener('change',()=>{if(choice==='system')apply()});apply()}
if(typeof document!=='undefined')setupAppearance();
function recoverEditorDraft(current,draft){if((draft.dataEpoch||'initial')!==(typeof dataEpoch==='string'?dataEpoch:'initial'))throw Error('Working data was reset. Discard this older browser draft.');if((current.version??null)!==draft.baseVersion)throw Error('The master changed after this draft was saved. Review the saved record before reapplying your changes.');return {...current,...draft.asset,id:current.id,version:current.version,source_cells:current.source_cells}}
function persistEditorDraft(){if(!editing||!editorDirty)return;const asset={...editing};delete asset.source_cells;try{localStorage.setItem('inspection-editor-draft:'+(editing.id||'new'),JSON.stringify({dataEpoch:typeof dataEpoch==='string'?dataEpoch:'initial',baseVersion:editing.version??null,asset,draftIds:Array.from(editorDrafts),savedAt:new Date().toISOString()}));$('#draft-status').textContent='Draft saved in this browser · master unchanged'}catch{$('#draft-status').textContent='Browser draft could not be saved. Keep this editor open until you save the master.'}}
function offerEditorDraft(){const key='inspection-editor-draft:'+(editing.id||'new');try{const raw=localStorage.getItem(key);if(!raw)return;const draft=JSON.parse(raw);if((draft.dataEpoch||'initial')!==(typeof dataEpoch==='string'?dataEpoch:'initial')){$('#draft-status').textContent='A draft from a previous dataset was ignored. Use browser-data cleanup to remove it.';return}if((editing.version??null)!==draft.baseVersion){$('#draft-status').textContent='An older draft exists, but the master has changed. It was not applied.';return}if(confirm('Resume your unsaved draft from '+new Date(draft.savedAt).toLocaleString()+'? The master has not changed.')){editing=recoverEditorDraft(editing,draft);editorDrafts=new Set(draft.draftIds||[]);editorDirty=true;$('#draft-status').textContent='Recovered browser draft · master unchanged'}else{localStorage.removeItem(key)}}catch{$('#draft-status').textContent='A saved browser draft could not be recovered.'}}
function discardEditorDraft(){try{localStorage.removeItem('inspection-editor-draft:'+(editing?.id||'new'))}catch{}}

async function notifyBackupProtection(){try{const response=await fetch('/api/backup-status');if(!response.ok)return;const status=await response.json(),box=$('#backup-warning');box.hidden=!status.error&&!status.retention_warning;box.replaceChildren();if(!box.hidden){box.append(el('span',[status.error,status.retention_warning].filter(Boolean).join(' ')+' '));const button=el('button','Review backup copies','secondary');button.onclick=()=>{show('import');if(typeof showManagement==='function')showManagement('Backups')};box.append(button)}}catch{}}
if(typeof document!=='undefined')notifyBackupProtection();

function setupBulkRevert(){const button=$('#bulk-revert-last');try{const id=sessionStorage.getItem('inspection-last-bulk');if(id){button.dataset.operation=id;button.hidden=false}}catch{}button.onclick=()=>{$('#bulk-revert-reason').value='';$('#bulk-revert-error').textContent='';$('#bulk-revert-dialog').showModal()};$('#bulk-revert-close').onclick=()=>$('#bulk-revert-dialog').close();$('#bulk-revert-confirm').onclick=async()=>{const confirmButton=$('#bulk-revert-confirm');confirmButton.disabled=true;try{await api('/api/bulk/revert',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation_id:button.dataset.operation,reason:$('#bulk-revert-reason').value})});button.hidden=true;try{sessionStorage.removeItem('inspection-last-bulk')}catch{}$('#bulk-revert-dialog').close();await load();await loadQuality();message('Bulk correction reverted with a new correction event. Verify changed fields again.')}catch(error){$('#bulk-revert-error').textContent=error.message}finally{confirmButton.disabled=false}}}
if(typeof document!=='undefined')setupBulkRevert();

async function loadSnapshots(){const body=$('#snapshot-list');try{const snapshots=await api('/api/snapshots');body.replaceChildren();if(!snapshots.length){body.append(el('p','No snapshots saved yet.'));return}for(const snapshot of snapshots){const row=el('div',null,'backup-row'),info=el('p',`${snapshot.name} · ${new Date(snapshot.created_at).toLocaleString()} · ${snapshot.eligible_count} included, ${snapshot.excluded_count} excluded`),button=el('button','Download snapshot','secondary');button.onclick=async()=>{try{const manifest=await api('/api/snapshots/'+snapshot.snapshot_id),url=URL.createObjectURL(new Blob([JSON.stringify(manifest,null,2)],{type:'application/json'})),link=el('a');link.href=url;link.download='master-snapshot-'+snapshot.snapshot_id+'.json';link.click();URL.revokeObjectURL(url)}catch(error){message(error.message,true)}};const remove=el('button','Delete snapshot','danger');remove.onclick=()=>previewStoredCleanup({category:'snapshots',ids:[snapshot.snapshot_id]});row.append(info,button,remove);body.append(row)}}catch(error){body.replaceChildren(el('p',error.message,'error'))}}

let yearOnlyPreview=null;
function renderYearOnlyPreview(preview){
 const body=$('#year-only-preview');body.replaceChildren(el('p',`${preview.date_count} inspection date${preview.date_count===1?'':'s'} on ${preview.selected_count} asset${preview.selected_count===1?'':'s'} will change.`));
 for(const group of preview.groups){
  const section=el('section',null,'subtle-panel');section.append(el('h3',`${group.year} → January ${group.year} · ${group.date_count} date${group.date_count===1?'':'s'}`));
  for(const change of preview.changes){
   const dates=change.date_changes.filter(date=>date.year===group.year);if(!dates.length)continue;
   section.append(el('strong',`${change.name} · ${change.asset_id}`));
   for(const date of dates)section.append(el('p',`${date.inspection_type} · ${verificationLabel(date.field)}: ${date.original} → ${date.after}`));
   for(const issue of change.remaining_issues)section.append(el('p','Still needs checking: '+issue.message,issue.severity==='blocking'?'error':'muted'));
  }
  body.append(section);
 }
 if(!preview.date_count)body.append(el('p','No matching year-only dates. Nothing will be changed.'));
 $('#year-only-apply').disabled=!preview.date_count;
}
async function openYearOnlyDates(){
 const button=$('#year-only-open');button.disabled=true;yearOnlyPreview=null;
 $('#year-only-error').textContent='';
 $('#year-only-preview').replaceChildren(el('p','Finding year-only dates…'));$('#year-only-apply').disabled=true;$('#year-only-dialog').showModal();
 try{yearOnlyPreview=await api('/api/bulk/year-only/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});renderYearOnlyPreview(yearOnlyPreview)}
 catch(error){$('#year-only-error').textContent=error.message}finally{button.disabled=false}
}
async function applyYearOnlyDates(){
 if(!yearOnlyPreview?.date_count)return;
 const button=$('#year-only-apply');button.disabled=true;
 try{
  const result=await api('/api/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:yearOnlyPreview.preview_id,revision:yearOnlyPreview.revision})});
  try{sessionStorage.setItem('inspection-last-bulk',result.operation_id)}catch{}
  $('#bulk-revert-last').hidden=false;$('#bulk-revert-last').dataset.operation=result.operation_id;
  const count=yearOnlyPreview.date_count;yearOnlyPreview=null;$('#year-only-dialog').close();
  await load();await loadQuality();message(`Added January to ${count} year-only inspection dates. Matching review items were reassessed; other issues remain visible.`);
 }catch(error){$('#year-only-error').textContent=error.message}finally{button.disabled=!yearOnlyPreview?.date_count}
}
if(typeof document!=='undefined'){
 $('#year-only-open').onclick=openYearOnlyDates;
 $('#year-only-close').onclick=()=>{$('#year-only-dialog').close()};
 $('#year-only-dismiss').onclick=()=>{$('#year-only-dialog').close()};
 $('#year-only-apply').onclick=applyYearOnlyDates;
}

let monthYearPreview=null, monthYearGeneration=0;
function renderMonthYearPreview(preview){
 const body=$('#month-year-preview');body.replaceChildren(el('p',`${preview.date_count} inspection date${preview.date_count===1?'':'s'} on ${preview.selected_count} asset${preview.selected_count===1?'':'s'} will change.`));
 for(const change of preview.changes){
  const section=el('section',null,'subtle-panel');section.append(el('strong',`${change.name} · ${change.asset_id}`));
  for(const date of change.date_changes)section.append(el('p',`${date.inspection_type} · ${verificationLabel(date.field)}: ${date.original} → ${date.after}`));
  for(const issue of change.remaining_issues)section.append(el('p','Still needs checking: '+issue.message,issue.severity==='blocking'?'error':'muted'));
  body.append(section);
 }
 if(!preview.date_count)body.append(el('p','No matching month-year dates. Nothing will be changed.'));
 $('#month-year-apply').disabled=!preview.date_count;
}
async function openMonthYearDates(){
 const generation=++monthYearGeneration,button=$('#month-year-open');button.disabled=true;monthYearPreview=null;
 $('#month-year-error').textContent='';
 $('#month-year-preview').replaceChildren(el('p','Finding month-year dates…'));$('#month-year-apply').disabled=true;$('#month-year-dialog').showModal();
 try{const preview=await api('/api/bulk/month-year/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(generation===monthYearGeneration&&$('#month-year-dialog').open){monthYearPreview=preview;renderMonthYearPreview(preview)}}
 catch(error){if(generation===monthYearGeneration)$('#month-year-error').textContent=error.message}finally{button.disabled=false}
}
function closeMonthYearDates(){monthYearGeneration++;monthYearPreview=null;$('#month-year-dialog').close()}
async function applyMonthYearDates(){
 if(!monthYearPreview?.date_count)return;
 const selected=monthYearPreview,generation=monthYearGeneration,button=$('#month-year-apply');button.disabled=true;
 try{
  const result=await api('/api/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:selected.preview_id,revision:selected.revision})});
  try{sessionStorage.setItem('inspection-last-bulk',result.operation_id)}catch{}
  $('#bulk-revert-last').hidden=false;$('#bulk-revert-last').dataset.operation=result.operation_id;
  if(generation===monthYearGeneration)closeMonthYearDates();
  await load();await loadQuality();message(`Corrected ${selected.date_count} month-year inspection dates. Matching review items were reassessed; other issues remain visible.`);
 }catch(error){if(generation===monthYearGeneration)$('#month-year-error').textContent=error.message}finally{if(generation===monthYearGeneration)button.disabled=!monthYearPreview?.date_count}
}
if(typeof document!=='undefined'){
 $('#month-year-open').onclick=openMonthYearDates;
 $('#month-year-close').onclick=closeMonthYearDates;
 $('#month-year-dismiss').onclick=closeMonthYearDates;
 $('#month-year-apply').onclick=applyMonthYearDates;
 $('#month-year-dialog').addEventListener('cancel',()=>{monthYearGeneration++;monthYearPreview=null});
}

let centuryListing=null,centuryPreview=null,centuryGeneration=0,centurySelected=new Set(),centuryApplying=false,centuryChecks=new Map();
function invalidateCenturyPreview(){
 centuryPreview=null;$('#century-preview').replaceChildren();$('#century-apply').disabled=true;
 $('#century-preview-button').disabled=!centurySelected.size;
}
function toggleAllCenturyDates(){
 const checked=$('#century-select-all').checked;
 for(const [key,check] of centuryChecks){check.checked=checked;if(checked)centurySelected.add(key);else centurySelected.delete(key)}
 $('#century-select-all').indeterminate=false;centuryGeneration++;invalidateCenturyPreview();
}
function renderCenturyCandidates(listing){
 centuryChecks=new Map();const all=$('#century-select-all');all.checked=false;all.indeterminate=false;all.disabled=!listing.candidates.length;
 const body=$('#century-candidates');body.replaceChildren(el('p',`${listing.candidates.length} date${listing.candidates.length===1?'':'s'} available to review.`));
 for(const candidate of listing.candidates){
  const label=el('label',null,'century-choice'),check=el('input');check.type='checkbox';check.checked=false;
  centuryChecks.set(candidate.key,check);
  check.onchange=()=>{if(check.checked)centurySelected.add(candidate.key);else centurySelected.delete(candidate.key);all.checked=centurySelected.size===centuryChecks.size;all.indeterminate=centurySelected.size>0&&!all.checked;centuryGeneration++;invalidateCenturyPreview()};
  label.append(check,document.createTextNode(`${candidate.name} · ${candidate.asset_id} · ${candidate.inspection_type} · ${verificationLabel(candidate.field)}: ${candidate.before} → ${candidate.after}`));
  label.append(el('small',`Source: ${candidate.source_sheet||'not recorded'} ${candidate.source_cell||''} · Original value: ${candidate.original??'not recorded'}`));body.append(label);
 }
}
async function openCenturyDates(){
 const generation=++centuryGeneration,button=$('#century-open');button.disabled=true;centuryListing=null;centurySelected=new Set();invalidateCenturyPreview();
 $('#century-select-all').checked=false;$('#century-select-all').indeterminate=false;$('#century-select-all').disabled=true;
 $('#century-error').textContent='';$('#century-candidates').replaceChildren(el('p','Finding dates…'));$('#century-dialog').showModal();
 try{const listing=await api('/api/bulk/century/candidates',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(generation===centuryGeneration&&$('#century-dialog').open){centuryListing=listing;renderCenturyCandidates(listing)}}
 catch(error){if(generation===centuryGeneration)$('#century-error').textContent=error.message}finally{button.disabled=false}
}
function closeCenturyDates(){if(centuryApplying)return;centuryGeneration++;centuryListing=null;centuryPreview=null;$('#century-dialog').close()}
async function previewCenturyDates(){
 if(!centuryListing||!centurySelected.size)return;
 const generation=++centuryGeneration,button=$('#century-preview-button');button.disabled=true;centuryPreview=null;$('#century-apply').disabled=true;$('#century-error').textContent='';
 try{
  const preview=await api('/api/bulk/century/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:centuryListing.revision,selected_keys:[...centurySelected]})});
  if(generation!==centuryGeneration||!$('#century-dialog').open)return;
  centuryPreview=preview;const body=$('#century-preview');body.replaceChildren(el('h3',`Preview: ${preview.date_count} selected date${preview.date_count===1?'':'s'}`));
  for(const change of preview.changes){const section=el('section',null,'subtle-panel');section.append(el('strong',`${change.name} · ${change.asset_id}`));for(const date of change.date_changes)section.append(el('p',`${date.inspection_type} · ${verificationLabel(date.field)}: ${date.before} → ${date.after}`));for(const issue of change.remaining_issues)section.append(el('p','Still needs checking: '+issue.message,issue.severity==='blocking'?'error':'muted'));body.append(section)}
  $('#century-apply').disabled=false;
 }catch(error){if(generation===centuryGeneration)$('#century-error').textContent=error.message}finally{if(generation===centuryGeneration)button.disabled=!centurySelected.size}
}
async function applyCenturyDates(){
 if(!centuryPreview?.date_count||centuryApplying)return;
 const selected=centuryPreview,generation=centuryGeneration,button=$('#century-apply');centuryApplying=true;button.disabled=true;
 const controls=$('#century-dialog').querySelectorAll('input, textarea, button');for(const control of controls)control.disabled=true;
 try{
  const result=await api('/api/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:selected.preview_id,revision:selected.revision})});
  try{sessionStorage.setItem('inspection-last-bulk',result.operation_id)}catch{}
  $('#bulk-revert-last').hidden=false;$('#bulk-revert-last').dataset.operation=result.operation_id;
  centuryApplying=false;if(generation===centuryGeneration)closeCenturyDates();
  await load();await loadQuality();message(`Corrected ${selected.date_count} selected inspection dates. Other issues remain visible.`);
 }catch(error){if(generation===centuryGeneration)$('#century-error').textContent=error.message}finally{centuryApplying=false;for(const control of controls)control.disabled=false;if(generation===centuryGeneration)button.disabled=!centuryPreview?.date_count}
}
if(typeof document!=='undefined'){
 $('#century-open').onclick=openCenturyDates;$('#century-close').onclick=closeCenturyDates;$('#century-dismiss').onclick=closeCenturyDates;
 $('#century-select-all').onchange=toggleAllCenturyDates;$('#century-preview-button').onclick=previewCenturyDates;$('#century-apply').onclick=applyCenturyDates;
 $('#century-dialog').addEventListener('cancel',event=>{if(centuryApplying){event.preventDefault();return}centuryGeneration++;centuryListing=null;centuryPreview=null});
}

let namedYearListing=null,namedYearPreview=null,namedYearGeneration=0,namedYearSelected=new Set(),namedYearApplying=false,namedYearChecks=new Map();
function invalidateNamedYearPreview(){
 namedYearPreview=null;$('#named-year-preview').replaceChildren();$('#named-year-apply').disabled=true;
 $('#named-year-preview-button').disabled=!namedYearSelected.size;
}
function toggleAllNamedYearDates(){
 const checked=$('#named-year-select-all').checked;
 for(const [key,check] of namedYearChecks){check.checked=checked;if(checked)namedYearSelected.add(key);else namedYearSelected.delete(key)}
 $('#named-year-select-all').indeterminate=false;namedYearGeneration++;invalidateNamedYearPreview();
}
function renderNamedYearCandidates(listing){
 namedYearChecks=new Map();const all=$('#named-year-select-all');all.checked=false;all.indeterminate=false;all.disabled=!listing.candidates.length;
 const body=$('#named-year-candidates');body.replaceChildren(el('p',`${listing.candidates.length} date${listing.candidates.length===1?'':'s'} available to review.`));
 for(const candidate of listing.candidates){
  const label=el('label',null,'century-choice'),check=el('input');check.type='checkbox';check.checked=false;
  namedYearChecks.set(candidate.key,check);
  check.onchange=()=>{if(check.checked)namedYearSelected.add(candidate.key);else namedYearSelected.delete(candidate.key);all.checked=namedYearSelected.size===namedYearChecks.size;all.indeterminate=namedYearSelected.size>0&&!all.checked;namedYearGeneration++;invalidateNamedYearPreview()};
  label.append(check,document.createTextNode(`${candidate.name} · ${candidate.asset_id} · ${candidate.inspection_type} · ${verificationLabel(candidate.field)}: ${candidate.original} → ${candidate.after}`));
  label.append(el('small',`Source: ${candidate.source_sheet||'not recorded'} ${candidate.source_cell||''} · Original value: ${candidate.original??'not recorded'}`));body.append(label);
 }
}
async function openNamedYearDates(){
 const generation=++namedYearGeneration,button=$('#named-year-open');button.disabled=true;namedYearListing=null;namedYearSelected=new Set();invalidateNamedYearPreview();
 $('#named-year-select-all').checked=false;$('#named-year-select-all').indeterminate=false;$('#named-year-select-all').disabled=true;
 $('#named-year-error').textContent='';$('#named-year-candidates').replaceChildren(el('p','Finding dates…'));$('#named-year-dialog').showModal();
 try{const listing=await api('/api/bulk/named-year/candidates',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(generation===namedYearGeneration&&$('#named-year-dialog').open){namedYearListing=listing;renderNamedYearCandidates(listing)}}
 catch(error){if(generation===namedYearGeneration)$('#named-year-error').textContent=error.message}finally{button.disabled=false}
}
function closeNamedYearDates(){if(namedYearApplying)return;namedYearGeneration++;namedYearListing=null;namedYearPreview=null;$('#named-year-dialog').close()}
async function previewNamedYearDates(){
 if(!namedYearListing||!namedYearSelected.size)return;
 const generation=++namedYearGeneration,button=$('#named-year-preview-button');button.disabled=true;namedYearPreview=null;$('#named-year-apply').disabled=true;$('#named-year-error').textContent='';
 try{
  const preview=await api('/api/bulk/named-year/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:namedYearListing.revision,selected_keys:[...namedYearSelected]})});
  if(generation!==namedYearGeneration||!$('#named-year-dialog').open)return;
  namedYearPreview=preview;const body=$('#named-year-preview');body.replaceChildren(el('h3',`Preview: ${preview.date_count} selected date${preview.date_count===1?'':'s'}`));
  for(const change of preview.changes){const section=el('section',null,'subtle-panel');section.append(el('strong',`${change.name} · ${change.asset_id}`));for(const date of change.date_changes)section.append(el('p',`${date.inspection_type} · ${verificationLabel(date.field)}: ${date.original} → ${date.after}`));for(const issue of change.remaining_issues)section.append(el('p','Still needs checking: '+issue.message,issue.severity==='blocking'?'error':'muted'));body.append(section)}
  $('#named-year-apply').disabled=false;
 }catch(error){if(generation===namedYearGeneration)$('#named-year-error').textContent=error.message}finally{if(generation===namedYearGeneration)button.disabled=!namedYearSelected.size}
}
async function applyNamedYearDates(){
 if(!namedYearPreview?.date_count||namedYearApplying)return;
 const selected=namedYearPreview,generation=namedYearGeneration,button=$('#named-year-apply');namedYearApplying=true;button.disabled=true;
 const controls=$('#named-year-dialog').querySelectorAll('input, textarea, button');for(const control of controls)control.disabled=true;
 try{
  const result=await api('/api/bulk/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preview_id:selected.preview_id,revision:selected.revision})});
  try{sessionStorage.setItem('inspection-last-bulk',result.operation_id)}catch{}
  $('#bulk-revert-last').hidden=false;$('#bulk-revert-last').dataset.operation=result.operation_id;
  namedYearApplying=false;if(generation===namedYearGeneration)closeNamedYearDates();
  await load();await loadQuality();message(`Corrected ${selected.date_count} selected inspection dates. Other issues remain visible.`);
 }catch(error){if(generation===namedYearGeneration)$('#named-year-error').textContent=error.message}finally{namedYearApplying=false;for(const control of controls)control.disabled=false;if(generation===namedYearGeneration)button.disabled=!namedYearPreview?.date_count}
}
if(typeof document!=='undefined'){
 $('#named-year-open').onclick=openNamedYearDates;$('#named-year-close').onclick=closeNamedYearDates;$('#named-year-dismiss').onclick=closeNamedYearDates;
 $('#named-year-select-all').onchange=toggleAllNamedYearDates;$('#named-year-preview-button').onclick=previewNamedYearDates;$('#named-year-apply').onclick=applyNamedYearDates;
 $('#named-year-dialog').addEventListener('cancel',event=>{if(namedYearApplying){event.preventDefault();return}namedYearGeneration++;namedYearListing=null;namedYearPreview=null});
}
