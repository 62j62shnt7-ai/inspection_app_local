'use strict';
let reconRows=[], reconAliases={}, reconWorkbookName='', reconApplyChoices=new Map(), reconMapping=null;
function saveReconciliation(){try{localStorage.setItem('inspection-reconciliation-v1',JSON.stringify({dataEpoch:typeof dataEpoch==='string'?dataEpoch:'initial',name:reconWorkbookName,rows:reconRows,mapping:typeof reconMapping==='undefined'?null:reconMapping}));return true}catch{return false}}
function readReconciliation(){try{const saved=JSON.parse(localStorage.getItem('inspection-reconciliation-v1')||'null');return saved&&(saved.dataEpoch||'initial')===(typeof dataEpoch==='string'?dataEpoch:'initial')&&typeof saved.name==='string'&&Array.isArray(saved.rows)?saved:null}catch{return null}}
function persistReconciliation(){const ok=saveReconciliation();$('#recon-saved').textContent=ok?'Saved in this browser · '+reconWorkbookName:'Could not save this review in the browser. Keep this page open and export the complete review CSV to preserve all selected values. The CSV is a reference copy and cannot be loaded back into this app.';$('#recon-saved').className=ok?'':'error'}
try{reconAliases=JSON.parse(localStorage.getItem('inspection-recon-aliases')||'{}')}catch{}
const reconKey=r=>[r.identifier,r.description,r.scope].map(x=>String(x||'').trim().toLowerCase()).join('|');
function automaticReconChoice(row){
 return row.auto_asset_id||null;
}
function reconIdentityRequired(row,id){return !!id&&row.auto_asset_id!==id}
function reconDateBlock(row,asset,kind){
 if(!kind)return 'Choose the inspection scope before reviewing a date update.';
 if(!Object.hasOwn(row,'source_inspection_type'))return 'Preview this workbook again before updating dates. This saved review predates the new source checks.';
 if(row.source_inspection_type!==kind||row.merged_source?.scope)return 'The workbook must explicitly identify '+kind+' on this row. Correct the workbook and preview again.';
 const i=(asset?.inspections||[]).find(item=>item.inspection_type===kind);
 if(!i||!applicable(i))return 'The selected master asset does not have an applicable '+kind+' inspection.';
 if(row.completion_status!=='done')return reconCompletionBlock(row);
 if(row.last_date_role!=='actual'||!row.last_month)return 'An explicit actual inspection date is required. Historical last inspection and planned dates are reference only.';
 if(i.last_inspection_month&&row.last_month<i.last_inspection_month)return 'The workbook inspection is older than the master’s latest completed inspection. Its dates will not replace the master.';
 return '';
}
function reconDateWriteBlock(row,asset,kind,changes){
 if(!Object.keys(changes).some(key=>key.endsWith('_month')))return '';
 const gate=reconDateBlock(row,asset,kind);
 if(gate)return gate;
 if(reconIdentityRequired(row,asset.id)&&!row.identity_review?.trim())return 'Record the inspection report, drawing or other evidence confirming this asset before staging dates.';
 if(changes.last_inspection_month&&changes.last_inspection_month!==row.last_month)return 'Last inspection must match the workbook’s actual date. Correct the workbook and preview again.';
 if(changes.next_inspection_month&&(changes.next_inspection_month!==row.next_month||changes.next_inspection_month<row.last_month))return 'Next due must match the workbook’s explicit next due date and cannot precede the actual inspection.';
 const i=(asset.inspections||[]).find(item=>item.inspection_type===kind);
 if(changes.next_inspection_month&&i?.next_inspection_month&&changes.next_inspection_month<i.next_inspection_month){
  if(!row.earlier_due_reason?.trim())return 'Enter the engineering reason or approved report reference for the earlier next due date.';
  if(i.last_inspection_month!==row.last_month&&changes.last_inspection_month!==row.last_month)return 'Stage the actual inspection month with the earlier next due date, or apply the actual month first.';
 }
 return '';
}
function reconAsset(row){return assets.find(a=>a.id===row.chosen)||null}
function reconDue(row,asset){const i=(asset?.inspections||[]).find(i=>i.inspection_type===row.inspection_type&&applicable(i)&&i.review_status!=='Review');return i?.next_inspection_month||''}
function reconComparison(row,asset,kind=row.inspection_type){
 if(!asset||!kind)return {status:'unavailable',details:['Choose a master asset and inspection type to compare dates.']};
 const inspection=(asset.inspections||[]).find(i=>i.inspection_type===kind);
 if(!inspection||!applicable(inspection))return {status:'incomplete',details:['No applicable master inspection is available for this scope.']};
 if(inspection.review_status==='Review'&&!Object.hasOwn(row,'next_month'))return {status:'incomplete',details:['The master inspection is flagged for review; its dates cannot yet be treated as verified.']};
 const details=[],pairs=[['Last inspection',row.last_month,inspection.last_inspection_month],[Object.hasOwn(row,'next_month')?'Next due':'Planned vs master due',Object.hasOwn(row,'next_month')?row.next_month:row.planned_month,inspection.next_inspection_month]];
 let different=false,missing=false;
 for(const [label,incoming,current] of pairs){if(Object.hasOwn(row,'next_month')&&!incoming&&!(label==='Last inspection'?row.last_original:row.next_original)){details.push(`${label}: not supplied; master unchanged`);continue}if(label==='Last inspection'&&row.last_date_role==='historical'&&incoming){details.push(`Historical last inspection: workbook ${incoming} · master ${current||'missing'} (reference only)`);continue}if(Object.hasOwn(row,'next_month')&&incoming&&current&&incoming<current){if(label==='Next due'&&row.last_date_role==='actual'&&row.last_month&&(!inspection.last_inspection_month||row.last_month>=inspection.last_inspection_month)){different=true;details.push(`Next due: workbook ${incoming} is earlier than the master ${current}. Requires individual engineering review.`)}else details.push(`${label}: master ${current} is newer; incoming ${incoming} retained as source only`);continue}if(!incoming||!current){missing=true;details.push(`${label}: incoming ${incoming||'missing'} · master ${current||'missing'}`)}else if(incoming!==current){different=true;details.push(`${label}: incoming ${incoming} · master ${current}`)}else details.push(`${label}: ${incoming} on both`)}
 return {status:different?'different':missing?'incomplete':'agree',details};
}
function reconRemarkComparison(row,asset){
 if(!asset)return {status:'unavailable',incoming:[],master:[]};
 const incoming=[['Scope & remarks',row.remarks],['Final remarks',row.final_remarks]].filter(([,v])=>String(v||'').trim()).map(([label,text])=>({label,text:String(text)}));
 const master=(asset.notes||[]).filter(n=>String(n.note_text||'').trim()).map(n=>({label:n.note_type||'Remark',text:String(n.note_text)}));
 const normalize=t=>t.normalize('NFC').trim().replace(/\s+/g,' ').toLocaleLowerCase().replace(/(?<!\.)\.$/,'');
 const notes=master.flatMap(note=>note.text.split(/\n\s*\n/).filter(text=>text.trim()).map(normalize));
 function wholeMatch(text){
  const target=normalize(text);
  for(let start=0;start<notes.length;start++){
   let combined='';
   for(let end=start;end<notes.length;end++){
    combined+=(combined?' ':'')+notes[end];
    if(combined===target)return true;
    if(!target.startsWith(combined+' '))break;
   }
  }
  return false;
 }
 const combined=incoming.length>1&&wholeMatch(incoming.map(item=>item.text).join(' '));
 for(const item of incoming)item.found=wholeMatch(item.text)||combined;
 return {status:!incoming.length?'unavailable':incoming.every(item=>item.found)?'agree':'different',incoming,master};
}
function reconServiceValue(value){
 const text=String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
 if(/^(?:o\.?\s*o\.?\s*s\.?|out[ -]*of[ -]*s(?:e|u)rvi(?:c|s)e)$/i.test(text))return 'out';
 if(/^(?:in[ -]*service|inservice)$/i.test(text))return 'in';
 return null;
}
function reconServiceComparison(row,asset){
 const sources=[['Service status',row.service_status],['Progress',row.progress],['Report',row.report]].filter(([,v])=>String(v||'').trim()).map(([label,text])=>({label,text:String(text),value:reconServiceValue(text)}));
 const master=String(asset?.service_status_original||'').trim(),masterValue=reconServiceValue(master),values=[...new Set(sources.map(s=>s.value).filter(Boolean))];
 if(!asset||!sources.length)return {status:'unavailable',sources,master};
 const explicit=String(row.service_status||'').trim(),normalize=value=>value.trim().replace(/\s+/g,' ').toLocaleLowerCase();
 if(!values.length&&explicit)return {status:normalize(explicit)===normalize(master)?'agree':'different',sources,master};
 if(!values.length)return {status:'unavailable',sources,master};
 if(values.length!==1||!masterValue)return {status:'unclear',sources,master};
 return {status:values[0]===masterValue?'agree':'different',sources,master};
}
function reconRelatedRows(row,chosen=row.chosen,kind=row.inspection_type){
 if(row.excluded)return [];
 const key=value=>String(value||'').trim().toLowerCase();
 const identifier=key(row.identifier),description=key(row.description);
 return reconRows.filter(other=>other!==row&&!other.excluded&&other.inspection_type===kind)
  .map(other=>({other,duplicate:!!(identifier&&description&&identifier===key(other.identifier)&&description===key(other.description))}))
  .filter(({other,duplicate})=>duplicate||!!(chosen&&other.chosen===chosen));
}
function reconCompletionBlock(row){
 if(row.completion_status==='done')return '';
 const evidence=(row.completion_evidence||[]).map(cell=>{
  const column=String(cell.column||'Completion status').replace(/^ut\b/i,'UT');
  const value=String(cell.value??'').trim().replace(/\s+/g,' ');
  return column+': '+(value||'(blank)')+(cell.shared_range?` (shared Excel cell ${cell.shared_range}; confirm completion on each row)`:'');
 }).join(' · ');
 const verdict=row.completion_status==='not_done'?'The sheet records this inspection as not done.':'The sheet does not clearly mark this inspection done.';
 return verdict+' '+(evidence?'Workbook evidence: '+evidence.replace(/[.!?]$/,'')+'.':'No recognized completion column was found.')+
  (String(row.report||'').trim()?' Report issued is separate and does not confirm completion.':'')+
  ' If the inspection was verified as complete, enter Done in the workbook’s completion column, supply the actual inspection date, then preview the workbook again. Remarks can be reviewed separately.';
}
function reconConflictReasons(row,chosen=row.chosen,kind=row.inspection_type){
 const reasons=[],asset=assets.find(a=>a.id===chosen);
 const inspection=(asset?.inspections||[]).find(item=>item.inspection_type===kind);
 const incomingDates={last_inspection_month:row.last_month,next_inspection_month:row.next_month,...row.changes};
 const staleInspection=incomingDates.last_inspection_month&&inspection?.last_inspection_month&&incomingDates.last_inspection_month<inspection.last_inspection_month;
 if(row.identity_issue&&(!row.confirmed||chosen!==row.chosen||!row.identity_review))reasons.push(row.identity_issue);
 if(row.scope_issue)reasons.push(row.scope_issue+'.');
 if(row.completion_status!=='done'&&!staleInspection&&Object.entries(incomingDates).some(([key,value])=>key.endsWith('_month')&&value&&(!inspection?.[key]||value>inspection[key])))reasons.push('Date update blocked. '+reconCompletionBlock(row));
 if(row.confirmed&&Object.keys(row.changes||{}).length&&chosen===row.chosen&&(!asset||asset.version!==row.version))reasons.push('The master asset changed or is no longer available since this review. Reopen the item, check the current values and confirm again.');
 if(!kind)reasons.push('Inspection type is not selected. Check the incoming scope.');
 if(asset&&kind==='Internal'&&!/tank|vessel/i.test(asset.family||''))reasons.push('Internal inspection is limited to tanks and vessels; the selected asset is '+(asset.family||'an unknown family')+'.');
 if(row.excluded)return reasons;
 for(const {other,duplicate} of reconRelatedRows(row,chosen,kind)){
  reasons.push('Plan row '+other.row+' also '+(duplicate?'has the same identifier and description':'matches this master asset')+' for '+(kind||'this inspection')+'. '+(other.description||other.identifier||'')+' · Planned: '+(other.planned_month||'unknown')+(other.progress?' · Progress: '+other.progress:'')+(other.report?' · Report: '+other.report:'')+'. Check whether these are different inspections before excluding a repeat.');
 }
 if(row.ambiguous&&!row.confirmed)reasons.push('Multiple master assets were suggested. Select the correct asset and confirm the match.');
 return reasons;
}
function reconConflict(row){if(Object.keys(row.changes||{}).some(key=>key.endsWith('_month'))&&reconDateWriteBlock(row,reconAsset(row),row.inspection_type,row.changes))return true;if(!row.inspection_type)return true;const asset=reconAsset(row);if(row.confirmed&&Object.keys(row.changes||{}).length&&(!asset||asset.version!==row.version))return true;if(asset&&row.inspection_type==='Internal'&&!/tank|vessel/i.test(asset.family||''))return true;if(row.excluded)return false;if(Object.hasOwn(row,'next_month')&&asset&&!(row.ambiguous&&!row.confirmed)&&(row.confirmed||row.candidates?.length===1&&row.candidates[0].evidence.startsWith('Exact'))&&!Object.keys(reconMasterPreview({...row,changes:{}},asset,row.inspection_type).changes).length)return false;if(row.identifier&&row.description&&reconRows.some(other=>other!==row&&!other.excluded&&other.identifier&&other.description&&other.identifier.trim().toLowerCase()===row.identifier.trim().toLowerCase()&&other.description.trim().toLowerCase()===row.description.trim().toLowerCase()&&other.inspection_type===row.inspection_type))return true;if(row.chosen&&reconRows.some(other=>other!==row&&!other.excluded&&other.chosen===row.chosen&&other.inspection_type===row.inspection_type))return true;return row.ambiguous&&!row.confirmed}
function reconBatchProposal(row){
 const asset=reconAsset(row),fields={};
 if(row.excluded||reconConflict(row)||!asset||!active(asset))return {status:'needs_review',fields};
 const inspection=(asset.inspections||[]).find(i=>i.inspection_type===row.inspection_type&&applicable(i));
 const olderYear=row.last_date_role==='historical'&&/^\d{4}$/.test(row.last_original||'')&&inspection?.last_inspection_month&&row.last_original<=inspection.last_inspection_month.slice(0,4);
 if((row.last_original&&!row.last_month&&row.last_value_kind!=='empty'&&!olderYear)||(row.next_original&&!row.next_month))return {status:'needs_review',fields};
 const preview=reconMasterPreview({...row,changes:{}},asset,row.inspection_type),remaining=preview.changes;
 if(preview.earlierDue)return {status:'needs_review',fields};
 if(reconServiceComparison(row,asset).status==='unclear')return {status:'needs_review',fields};
 if(!Object.keys(remaining).length)return {status:'up_to_date',fields};
 if(reconIdentityRequired(row,asset.id))return {status:'needs_review',fields};
 if(!inspection)return {status:'needs_review',fields};
 const dateChanges=Object.keys(remaining).some(key=>key.endsWith('_month'));
 if(!dateChanges)return {status:'details_review',fields};
 if(row.completion_status!=='done')return {status:row.completion_status==='not_done'?'not_done':'needs_review',fields};
 if(reconDateBlock(row,asset,row.inspection_type))return {status:'needs_review',fields};
 if(inspection.last_inspection_month&&row.last_month<inspection.last_inspection_month)return {status:'older',fields};
 if(row.next_month&&row.next_month<row.last_month)return {status:'needs_review',fields};
 if(remaining.last_inspection_month)fields.last_inspection_month=remaining.last_inspection_month;
 if(remaining.next_inspection_month)fields.next_inspection_month=remaining.next_inspection_month;
 return {status:Object.keys(fields).length?'update_available':'up_to_date',fields};
}
function prepareReconBatch(){
 let count=0;
 for(const row of reconVisible()){
  if(row.confirmed&&Object.keys(row.changes||{}).length)continue;
  const proposal=reconBatchProposal(row);
  if(proposal.status!=='update_available')continue;
  row.changes=proposal.fields;row.version=reconAsset(row).version;row.confirmed=true;count++;
 }
 persistReconciliation();renderRecon();
 message(`${count} inspection updates prepared from the visible rows. Review the batch before applying.`);
}
$('#recon-prepare-batch').onclick=prepareReconBatch;
function reconMasterPreview(row,asset,kind){
 const inspection=(asset.inspections||[]).find(i=>i.inspection_type===kind),changes={};
 const selectedFields=Object.keys(row.changes||{}),normalize=value=>String(value||'').trim().replace(/\s+/g,' ').toLocaleLowerCase();
 const statuses=[row.service_status,row.progress,row.report].map(reconServiceValue).filter(Boolean),unique=[...new Set(statuses)];
 const service=String(row.service_status||'').trim()||(unique.length===1?(unique[0]==='out'?'Out of service':'In service'):null);
 const existing=(asset.notes||[]).map(note=>normalize(note.note_text));
 const comparedRemarks=reconRemarkComparison(row,asset);
 const selectedRemarkMatches=row.changes?.remark&&reconRemarkComparison({remarks:row.changes.remark},asset).status==='agree';
 const remarkPreviews=[];
 if(row.changes?.remark&&!selectedRemarkMatches)remarkPreviews.push({text:row.changes.remark,selected:true});
 for(const {text,found} of comparedRemarks.incoming){
  if(found||!normalize(text)||existing.includes(normalize(text))||remarkPreviews.some(item=>normalize(item.text)===normalize(text)))continue;
  remarkPreviews.push({text,selected:false});
 }
 const staleInspection=(row.changes?.last_inspection_month||row.last_month)&&inspection?.last_inspection_month&&(row.changes?.last_inspection_month||row.last_month)<inspection.last_inspection_month;
 const skippedDates=[];let earlierDue=null;
 const incoming={last_inspection_month:row.last_month,next_inspection_month:row.next_month,service_status_original:service,...row.changes};
 for(const [key,value] of Object.entries(incoming)){
  if(!value)continue;
  if(key==='last_inspection_month'&&row.last_date_role==='historical'){
   skippedDates.push({field:key,incoming:value,current:inspection?.[key],historical:true});continue;
  }
  if(key==='next_inspection_month'&&!staleInspection&&inspection?.[key]&&value<inspection[key]&&row.last_date_role==='actual'&&row.last_month&&value>=row.last_month){
   earlierDue={field:key,incoming:value,current:inspection[key]};
   if(!row.earlier_due_reason||row.changes?.[key]!==value)continue;
  }else if(key.endsWith('_month')&&(staleInspection||(inspection?.[key]&&value<inspection[key]))){skippedDates.push({field:key,incoming:value,current:inspection?.[key]});continue}
  const current=key==='remark'?null:key==='service_status_original'?asset[key]:inspection?.[key];
  const same=(key==='remark'&&selectedRemarkMatches)||value===current||(key==='service_status_original'&&normalize(value)===normalize(current))|| (key==='service_status_original'?reconServiceValue(value)===reconServiceValue(current)&&reconServiceValue(value)!==null:false);
  if(!same)changes[key]=value;
 }
 if(!changes.remark&&remarkPreviews.length)changes.remark=remarkPreviews.map(item=>item.text).join('\n');
 return {...row,inspection_type:kind,changes,remarkPreviews,skippedDates,earlierDue,selectedFields,previewOnly:selectedFields.length===0};
}
async function openReconMaster(row,assetId=row.chosen,kind=row.inspection_type){
 const asset=assets.find(a=>a.id===assetId);
 if(!asset){message('Choose the matching asset in Review first.',true);return}
 const preview=reconMasterPreview(row,asset,kind);
 if($('#recon-dialog').open){closeReconDraft();if($('#recon-dialog').open)return}
 for(const id of ['search','sheet','family','service','due-filter','review-filter','group-assets'])$('#'+id).value='';
 $('#search').value=asset.id;$('#status').value='all';onlyRecentRecon=false;onlyConfirmedRecon=false;assetPage=1;
 show('assets');
 const sourceRow=reconRows.find(item=>item.row===row.row&&item.source_sheet===row.source_sheet)||row;
 try{await openEditor(asset.id,{reconciliationRows:[preview],reconciliationAction:(parent,current)=>renderReconMasterActions(parent,sourceRow,row,current,kind)})}catch(error){message(error.message,true)}
}
function reconciliationSource(row){return {
 service_status:row.service_status,remarks:row.remarks,final_remarks:row.final_remarks,
 completion_evidence:row.completion_evidence,workbook:reconWorkbookName,sheet:row.source_sheet,
 row:row.row,identifier:row.identifier,identifier_kind:row.identifier_kind,description:row.description,
 scope:row.scope,scope_shared_range:row.merged_source?.scope,last_date_role:row.last_date_role,
 last_original:row.last_original,next_original:row.next_original,planned_original:row.planned_original,
 progress:row.progress,report:row.report,identity_review:row.identity_review,earlier_due_reason:row.earlier_due_reason
}}
function reconRowFinished(row,asset){
 if(!row.applied||!asset||row.completion_status!=='done'||!row.inspection_type)return false;
 if((row.last_original&&!row.last_month&&row.last_value_kind!=='empty')||(row.next_original&&!row.next_month))return false;
 const preview=reconMasterPreview({...row,changes:row.appliedOverrides||{}},asset,row.inspection_type);
 return !preview.earlierDue&&!Object.keys(preview.changes).length;
}
function pruneReconNoops(row,asset){
 if(!asset)return;
 const inspection=(asset.inspections||[]).find(item=>item.inspection_type===row.inspection_type);
 for(const [key,value] of Object.entries(row.changes||{})){
  let same=key.endsWith('_month')&&value===inspection?.[key];
  if(key==='service_status_original')same=String(value).trim().replace(/\s+/g,' ').toLowerCase()===String(asset[key]||'').trim().replace(/\s+/g,' ').toLowerCase()||(reconServiceValue(value)!==null&&reconServiceValue(value)===reconServiceValue(asset[key]));
  if(key==='remark')same=reconRemarkComparison({remarks:value},asset).status==='agree';
  if(key==='remarks'&&Array.isArray(value)){const remaining=value.filter(text=>reconRemarkComparison({remarks:text},asset).status!=='agree');same=!remaining.length;if(remaining.length)row.changes[key]=remaining;}
  if(same)delete row.changes[key];
 }
}
function refreshReconCompletion(){
 for(const row of reconRows){const asset=reconAsset(row);pruneReconNoops(row,asset);row.completed=reconRowFinished(row,asset)}
}
function renderReconMasterActions(parent,sourceRow,reviewRow,asset,kind){
 const preview=reconMasterPreview(reviewRow,asset,kind),fields={...preview.changes};
 delete fields.remark;
 if(preview.remarkPreviews.length)fields.remarks=preview.remarkPreviews.map(item=>item.text);
 const panel=el('div',null,'recon-detail-card recon-master-actions');panel.dataset.editorSection='1';
 panel.append(el('h3','Apply reconciliation proposals here'),el('p','Review the proposed values below. Checked changes will update this saved asset together, with a backup first. Unchecked proposals stay in reconciliation.'));
 if(!Object.keys(fields).length&&!preview.earlierDue){panel.replaceChildren(el('h3','Already up to date'),el('p','Incoming values already match this master record. No review or changes are needed.'));parent.prepend(panel);return}
 const choices=new Map();
 const dateGate=reconDateBlock(reviewRow,asset,kind);
 if(preview.earlierDue||reconIdentityRequired(reviewRow,asset.id)){
  const individual=el('button','Open individual reconciliation review','secondary');individual.type='button';
  individual.onclick=()=>{if(!editorDirty){$('#editor').close();openRecon(sourceRow)}};
  panel.append(el('p','An earlier due date or a match that needs identity evidence must be staged in individual reconciliation review.'),individual);
 }
 for(const [key,value] of Object.entries(fields)){
  const label=el('label',null,'recon-apply-choice'),check=el('input');check.type='checkbox';
  const blocked=key.endsWith('_month')&&(dateGate||preview.earlierDue||reconIdentityRequired(reviewRow,asset.id));
  check.disabled=blocked;check.checked=!blocked;check.setAttribute('aria-label','Apply '+({last_inspection_month:'last inspection month',next_inspection_month:'next inspection month',service_status_original:'service status',remarks:'remarks'}[key]));
  const group=el('section',null,'recon-provenance-field'),values=reconProvenance(reviewRow,asset,kind,key,value);
  values.writeCell.append(el('small',blocked?(dateGate||'Stage this date in individual reconciliation review.'):key==='remarks'?'Appends to existing remarks if checked':'Replaces the saved value if checked'));
  label.append(check,el('strong',reconFieldLabel(key)));group.append(label,values.layout);panel.append(group);choices.set(key,check);
 }
 const matchLabel=el('label',null,'recon-apply-choice'),match=el('input');match.type='checkbox';match.checked=!!sourceRow.confirmed;
 matchLabel.append(match,el('span','I confirm this incoming item matches '+assetDisplayName(asset)+'.'));panel.append(matchLabel);
 const error=el('p','','error');error.setAttribute('role','alert');panel.append(error);
 const button=el('button','Apply proposed changes');button.type='button';button.id='recon-master-apply';
 const selectedFields=()=>Object.fromEntries([...choices].filter(([,check])=>check.checked&&!check.disabled).map(([key])=>[key,fields[key]]));
 function update(){const count=Object.keys(selectedFields()).length;button.textContent=`Apply proposed changes (${count})`;button.disabled=!count||!match.checked;}
 match.onchange=update;for(const check of choices.values())check.onchange=update;update();
 button.onclick=async()=>{
  error.textContent='';if(editorSavePending)return;
  if(editorDirty){error.textContent='Save or discard your manual edits before applying reconciliation proposals.';return}
  const changes=selectedFields();if(!match.checked||!Object.keys(changes).length)return;
  const dateError=reconDateWriteBlock(reviewRow,asset,kind,changes);if(dateError){error.textContent=dateError;return}
  if(!kind||!active(asset)||reviewRow.excluded){error.textContent='Resolve the inspection type, match or excluded status before applying.';return}
  if(reconRows.some(other=>other!==sourceRow&&!other.excluded&&other.inspection_type===kind&&(other.chosen===asset.id||(other.identifier&&other.description&&other.identifier===reviewRow.identifier&&other.description===reviewRow.description)))){error.textContent='Another reconciliation row matches this asset and inspection. Resolve that conflict first.';return}
  const generation=editorGeneration;
  editorSavePending=true;button.disabled=true;$('#save-asset').disabled=true;$('#fields').inert=true;
  let applied=false;
  try{
   const result=await api('/api/reconciliation/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({updates:[{asset_id:asset.id,version:asset.version,inspection_type:kind,fields:changes,source:reconciliationSource(reviewRow)}]})});
   applied=true;sourceRow.chosen=asset.id;sourceRow.inspection_type=kind;sourceRow.confirmed=true;
   const highlighted={...sourceRow,changes:{...changes}};
   recentReconUpdates={...recentReconUpdates,...buildReconciliationHighlights([{row:highlighted}])};
   try{sessionStorage.setItem('inspection-recon-highlights',JSON.stringify(recentReconUpdates))}catch{}
   $('#recon-view-updated').hidden=false;
   sourceRow.changes=changes;completeReconUpdates([{row:sourceRow}],result.versions);persistReconciliation();
   await load();refreshReconCompletion();persistReconciliation();renderRecon();renderAssets();
   if(editorGeneration===generation&&$('#editor').open){
    if(sourceRow.completed){await openEditor(asset.id)}
    else{await openReconMaster(sourceRow,asset.id,kind)}
   }
   message(sourceRow.completed?'Proposed changes applied. This item has left the active reconciliation list.':'Selected changes applied. Remaining proposals are still in reconciliation.');
  }catch(err){if(!applied)error.textContent=err.message;else{error.textContent='Changes were applied, but the display could not refresh. Reload the page.';button.disabled=true}}
  finally{editorSavePending=false;$('#save-asset').disabled=false;$('#fields').inert=false;if(!applied)update()}
 };
 parent.prepend(panel);$('#save-asset').parentElement.append(button);
}
function reconDateInputNotice(rows){
 if(!rows.length||!rows.every(row=>row.last_date_role==='historical'))return '';
 return ' This workbook supplies no actual completion dates. Historical last dates and planned dates cannot update the master.';
}
function updateReconBatchActions(){
 const eligible=$('#recon-status').value==='missing'?0:reconVisible().filter(row=>!(row.confirmed&&Object.keys(row.changes||{}).length)&&reconBatchProposal(row).status==='update_available').length;
 const pending=selectedReconUpdates().length;
 $('#recon-prepare-batch').disabled=eligible===0;
 $('#recon-review').disabled=pending===0;
 $('#recon-batch-status').textContent=reconRows.length?`${eligible} eligible date ${eligible===1?'update':'updates'} in the visible rows · ${pending} prepared ${pending===1?'item':'items'} in the full batch.${eligible?' Prepare updates, then review and apply the batch.':reconDateInputNotice(reconRows)||' Open a review group below to see what needs attention.'}`:'Preview an inspection workbook to enable batch actions.';
}
function reconStatus(row){if(row.completed)return 'completed';if(row.excluded)return 'excluded';if(!row.chosen)return row.candidates?.length?'possible':'unmatched';if(!row.inspection_type)return 'scope_review';if(reconConflict(row))return 'conflict';if(row.confirmed&&Object.keys(row.changes||{}).length)return 'confirmed';if(Object.hasOwn(row,'next_month'))return reconBatchProposal(row).status;if(row.confirmed)return 'confirmed';if(row.candidates.length===1&&row.candidates[0].evidence.startsWith('Exact'))return reconComparison(row,reconAsset(row)).status;if(row.candidates.length)return 'possible';return 'unmatched'}
function reconLabel(status){return {completed:'Completed · applied',not_done:'Not done · skipped',update_available:'Date update available',details_review:'Review remarks or service status',up_to_date:'Up to date',older:'Older inspection · skipped',needs_review:'Needs review',agree:'Dates agree · match suggested',different:'Date differences',incomplete:'Dates incomplete',unavailable:'Cannot compare',ready:'Ready to review',possible:'Choose suggested asset',unmatched:'Search for asset',scope_review:'Choose inspection type',conflict:'Conflict',confirmed:'Confirmed',excluded:'Excluded'}[status]||status}
function reconGuideRows(){
 const priority=['conflict','scope_review','possible','unmatched','needs_review','details_review'];
 return reconRows.map(row=>({row,order:priority.indexOf(reconStatus(row))}))
  .filter(entry=>entry.order>=0).sort((a,b)=>a.order-b.order).map(entry=>entry.row);
}
function reconGuideInstruction(status){
 return {
  conflict:'Read the conflict below. Check the other worksheet row if one is linked. Do not exclude a row unless you know it is a repeat or outside scope.',
  scope_review:'Check the source and choose OSI or Internal. UT or visual testing alone may not tell you which scope applies.',
  possible:'Compare the suggested assets. Select one only if its identity, location and line details agree.',
  unmatched:'Search the register by tag, asset number or location. If you cannot verify a match, leave it open.',
  needs_review:'Check the workbook evidence against the master. A planned date is not an actual inspection date.',
  details_review:'Review the differences in service status or remarks. Select only the changes you want to prepare.',
 }[status]||'Compare the incoming row with the master. Choose only changes you can verify.';
}
function updateReconGuideLaunch(){
 const button=$('#recon-start-guide'),count=reconGuideRows().length;
 button.disabled=!count;
 $('#recon-guide-count').textContent=count?count+' rows need individual review.':'No rows in the guided review queue.';
}
function advanceReconGuide(guide,row=null){
 if(row)guide.visited.add(row);
 const remaining=reconGuideRows(),next=remaining.find(item=>!guide.visited.has(item));
 if(next){reconDraftDirty=false;openRecon(next,guide);return}
 $('#recon-dialog').close();
 if(guide.visited.size){const start=$('#recon-start-guide');if(!start.disabled)start.focus();else if(!$('#recon-review').disabled)$('#recon-review').focus();}
 message(remaining.length?remaining.length+' rows still need review. Skipped and unresolved rows were left open.':'Guided review finished. Review and apply any prepared changes separately.');
}
$('#recon-start-guide').onclick=()=>advanceReconGuide({visited:new Set()});
function reconScopedAsset(a){return (!$('#recon-sheet').value||a.source_sheet===$('#recon-sheet').value)&&(!$('#recon-family').value||a.family===$('#recon-family').value)}
function reconMissing(){const kind=$('#recon-type').value;let matched=new Set(reconRows.filter(r=>r.confirmed&&!r.excluded&&!reconConflict(r)).map(r=>r.chosen+'|'+r.inspection_type));return assets.filter(a=>active(a)&&reconScopedAsset(a)).flatMap(a=>(a.inspections||[]).filter(i=>applicable(i)&&(!kind||i.inspection_type===kind)&&!matched.has(a.id+'|'+i.inspection_type)).map(i=>({asset:a,inspection:i})))}
function reconNeedsAttention(r){return !r.excluded&&!r.completed&&(!['agree','up_to_date','confirmed'].includes(reconStatus(r))||['different','unclear'].includes(reconServiceComparison(r,reconAsset(r)).status)||reconRemarkComparison(r,reconAsset(r)).status==='different')}
function filterReconStatus(status){const next=$('#recon-status').value===status?'':status;for(const id of ['recon-search','recon-status','recon-sheet','recon-family','recon-type','recon-year','recon-category','recon-comparison','recon-service-comparison','recon-remark-comparison'])$('#'+id).value='';$('#recon-status').value=next;renderRecon()}
function reconVisible(){const q=$('#recon-search').value.trim().toLowerCase(),status=$('#recon-status').value,type=$('#recon-type').value,year=$('#recon-year').value.trim(),category=$('#recon-category').value,comparison=$('#recon-comparison').value,service=$('#recon-service-comparison').value,remarks=$('#recon-remark-comparison').value;return reconRows.filter(r=>{if(status==='sheet_done'&&r.completion_status!=='done')return false;if(r.completed&&status!=='completed'&&status!=='sheet_done')return false;if(category&&r.category!==category)return false;if(year&&!String(r.planned_month||'').startsWith(year+'-'))return false;const a=reconAsset(r);if(comparison&&reconComparison(r,a).status!==comparison)return false;if(service&&reconServiceComparison(r,a).status!==service)return false;if(remarks&&reconRemarkComparison(r,a).status!==remarks)return false;if(type&&r.inspection_type!==type)return false;if(($('#recon-sheet').value||$('#recon-family').value)&&(!a||!reconScopedAsset(a)))return false;if(q&&!`${r.identifier} ${r.description} ${a?.name||''} ${a?.id||''}`.toLowerCase().includes(q))return false;if(status==='attention')return reconNeedsAttention(r);if(status==='pending')return !!(r.confirmed&&!r.excluded&&Object.keys(r.changes||{}).length);if(status==='late')return !!(r.confirmed&&r.planned_month&&reconDue(r,a)&&r.planned_month>reconDue(r,a));return !status||status==='sheet_done'||status===reconStatus(r)})}
function renderRecon(){refreshReconCompletion();updateReconBatchActions();updateReconGuideLaunch();$('#recon-remove').hidden=!reconRows.length;syncConfirmedReconHighlights(reconRows);$('#recon-view-confirmed').hidden=!Object.keys(confirmedReconHighlights).length;const body=$('#recon-rows');body.replaceChildren();const isMissing=$('#recon-status').value==='missing';$('#recon-year').disabled=isMissing;$('#recon-category').disabled=isMissing;$('#recon-comparison').disabled=isMissing;$('#recon-service-comparison').disabled=isMissing;$('#recon-remark-comparison').disabled=isMissing;let visible=isMissing?reconMissing().filter(x=>`${x.asset.name} ${x.asset.id}`.toLowerCase().includes($('#recon-search').value.toLowerCase())):reconVisible();$('#recon-count').textContent=isMissing?`${visible.length} scoped inspections without a confirmed plan match`:`${visible.length} active rows shown · ${reconRows.filter(row=>row.completed).length} completed items retained in history`;const counts={};for(const r of reconRows)counts[reconStatus(r)]=(counts[reconStatus(r)]||0)+1;$('#recon-review').disabled=!reconRows.some(r=>r.confirmed&&!r.excluded&&r.changes&&Object.keys(r.changes).length);const summary=$('#recon-summary');summary.replaceChildren();for(const [label,value,status] of [['Marked Done in workbook',reconRows.filter(row=>row.completion_status==='done').length,'sheet_done'],['Active items',reconRows.filter(row=>!row.completed).length,''],['Completed',counts.completed||0,'completed'],['Confirmed',counts.confirmed||0,'confirmed'],['Pending changes',selectedReconUpdates().length,'pending'],['Date updates available',counts.update_available||0,'update_available'],['Remarks or service status',counts.details_review||0,'details_review'],['Up to date',counts.up_to_date||0,'up_to_date'],['Choose suggested asset',counts.possible||0,'possible'],['Search for asset',counts.unmatched||0,'unmatched'],['Choose inspection type',counts.scope_review||0,'scope_review'],['Need attention',reconRows.filter(reconNeedsAttention).length,'attention'],['Conflicts',counts.conflict||0,'conflict']]){const block=el('button',null,'recon-summary-filter');block.type='button';block.setAttribute('aria-pressed',String($('#recon-status').value===status));block.setAttribute('aria-label',`Filter ${label}: ${value}`);block.onclick=()=>filterReconStatus(status);block.append(el('strong',value),el('span',label));summary.append(block)}
 for(const item of visible){const tr=el('tr');if(isMissing){const a=item.asset,i=item.inspection;for(const v of ['Missing',assetDisplayName(a),a.id,i.inspection_type,'Due '+(i.next_inspection_month||'unknown'),''])tr.append(el('td',v));body.append(tr);continue}const r=item,a=reconAsset(r),due=reconDue(r,a),planned=r.last_month||'Unknown';let badge=el('button',reconLabel(reconStatus(r))+(r.confirmed&&Object.keys(r.changes||{}).length?' · Changes selected':''),'badge '+(reconConflict(r)?'review':reconStatus(r)));badge.type='button';badge.setAttribute('aria-label','Filter status: '+reconLabel(reconStatus(r)));badge.setAttribute('aria-pressed',String($('#recon-status').value===reconStatus(r)));badge.onclick=e=>{e.stopPropagation();filterReconStatus(reconStatus(r))};let cell=el('td');cell.append(badge);if(r.completion_status==='done'){tr.classList.add('recon-sheet-done');cell.append(el('span','Marked Done in workbook','recon-comparison-note'))}const compare=reconComparison(r,a);if(r.confirmed&&compare.status!=='unavailable')cell.append(el('span',({agree:'Dates agree',different:'Dates differ',incomplete:'Dates incomplete'})[compare.status],'recon-comparison-note'));const serviceResult=reconServiceComparison(r,a),remarkResult=reconRemarkComparison(r,a);if(serviceResult.status==='different'||serviceResult.status==='unclear')cell.append(el('span',serviceResult.status==='different'?'Service status differs':'Service status unclear','recon-comparison-note'));if(remarkResult.status==='different')cell.append(el('span','Incoming remark not found in master','recon-comparison-note'));tr.append(cell);let identity=el('td',null,'asset-identity');identity.append(el('span',r.description||r.identifier,'asset-name'),el('span',`Row ${r.row} · ${r.identifier||'No identifier'}`,'asset-context'));tr.append(identity,el('td',a?assetDisplayName(a):'—'),el('td',r.inspection_type||'Check scope'),el('td',`Last: ${planned} · Next: ${r.next_month||'not supplied'} / Master due: ${due||'unknown'}`));let action=el('td'),button=el('button','Review');button.onclick=()=>openRecon(r);const master=el('button','Open master asset','secondary');master.type='button';master.disabled=!a;master.title=a?'Open the existing record with incoming changes highlighted':'Choose a matching asset in Review first';master.onclick=()=>openReconMaster(r);action.className='recon-row-actions';action.append(button,master);tr.append(action);tr.onclick=e=>{if(!e.target.closest('button'))openRecon(r)};body.append(tr)}if(!visible.length){let tr=el('tr'),td=el('td','No items match these filters.');td.colSpan=6;tr.append(td);body.append(tr)}}
function renderReconMapping(){
 const summary=$('#recon-summary');let panel=$('#recon-source-columns');
 if(!panel){panel=el('details',null,'recon-detail-card');panel.id='recon-source-columns';summary.after(panel);}
 panel.hidden=!reconMapping;panel.replaceChildren();
 if(!reconMapping)return;
 const unused=reconMapping.unmapped||[],mapped=reconMapping.columns||{};
 panel.append(el('summary',unused.length?`Workbook columns · ${unused.length} populated columns not used`:'Workbook columns · source mapping'));
 const names={identifier:'Identifier',description:'Asset description',category:'Category',scope:'Inspection type',last:'Actual or historical date',next:'Explicit next due',planned:'Planned date (reference only)',remarks:'Scope & remarks',final_remarks:'Final remarks',service:'Service status',progress:'Progress',report:'Report'};
 const links=Object.entries(mapped).map(([key,data])=>`${names[key]||key}: ${data.column} (${data.header})`);
 panel.append(el('p',links.join(' · ')));
 if(unused.length)panel.append(el('p','Not compared: '+unused.map(item=>`${item.column} (${item.header}, ${item.populated} populated rows)`).join(' · ')+'. These cells remain in the original workbook.'));
}
function reconSelectOptions(){renderReconMapping();const category=$('#recon-category');category.replaceChildren(el('option','All plan categories'));category.firstChild.value='';for(const value of [...new Set(reconRows.map(r=>r.category).filter(Boolean))].sort()){const option=el('option',value);option.value=value;category.append(option)}for(const [id,key,label] of [['recon-sheet','source_sheet','All source sheets'],['recon-family','family','All asset families']]){const select=$('#'+id),previous=select.value;select.replaceChildren(el('option',label));select.firstChild.value='';for(const v of [...new Set(assets.filter(active).map(a=>a[key]).filter(Boolean))].sort()){const o=el('option',v);o.value=v;select.append(o)}select.value=previous}}
function searchReconAssets(query){return assets.filter(a=>active(a)&&matchesAssetSearch({...a,oracle_description:[a.id,a.oracle_description].filter(Boolean).join(' ')},query))}
function reconFieldLabel(key){
 return {last_inspection_month:'Last inspection month',next_inspection_month:'Next inspection month',service_status_original:'Service status',remark:'Remarks',remarks:'Remarks'}[key]||key;
}
function reconSourceValue(row,key){
 const text=value=>String(value??'').trim();
 if(key==='last_inspection_month'){
  const value=text(row.last_original)||text(row.last_month);
  return value?(row.last_date_role==='historical'?'Historical last inspection: ':'Actual inspection: ')+value:'No actual or last inspection date supplied.';
 }
 if(key==='next_inspection_month'){
  const next=text(row.next_original)||text(row.next_month),planned=text(row.planned_original)||text(row.planned_month);
  return (next?'Explicit next due: '+next:'No explicit next due date supplied.')+(planned?'\nPlanned date (reference only): '+planned:'');
 }
 if(key==='service_status_original'){
  return text(row.service_status)?'Service status: '+text(row.service_status):[
   'No dedicated service status supplied.',
   text(row.progress)?'Progress: '+text(row.progress):'',
   text(row.report)?'Report: '+text(row.report):'',
  ].filter(Boolean).join('\n');
 }
 return [text(row.remarks)?'Scope & remarks: '+text(row.remarks):'',text(row.final_remarks)?'Final remarks: '+text(row.final_remarks):''].filter(Boolean).join('\n')||'No workbook remarks supplied.';
}
function reconSavedValue(asset,key,kind){
 if(!asset)return 'No master asset selected.';
 if(key==='remarks'||key==='remark')return (asset.notes||[]).map(n=>String(n.note_text||'').trim()).filter(Boolean).join('\n\n')||'No saved remarks.';
 if(key==='service_status_original')return asset[key]||'Not recorded.';
 const inspection=(asset.inspections||[]).find(i=>i.inspection_type===kind);
 if(!inspection)return 'No saved inspection for this scope.';
 if(key==='next_inspection_month'&&!inspection[key]&&inspection.scheduling_condition&&!/^(?:un)?dated$/i.test(inspection.scheduling_condition))return 'No due month; condition: '+inspection.scheduling_condition;
 return inspection[key]||'Not recorded.';
}
function reconProvenance(row,asset,kind,key,value){
 const layout=el('div',null,'recon-provenance'), cells=[];
 for(const [label,text,tone] of [
  ['Master now · saved',reconSavedValue(asset,key,kind),'saved'],
  ['Reconciliation sheet · incoming',reconSourceValue(row,key),'source'],
  ['Write to master',Array.isArray(value)?value.join('\n\n'):value??'','write'],
 ]){
  const cell=el('div',null,'recon-value-'+tone),body=el('div',text,'recon-value-text');
  cell.append(el('strong',label),body);layout.append(cell);cells.push({cell,body});
 }
 return {layout,saved:cells[0].body,write:cells[2].body,writeCell:cells[2].cell};
}
function reconFieldCue(options){
 const {selected,proposed,blocked,older}=options;
 if(older)return ['blocked','Blocked by older source date · not applied'];
 if(blocked)return ['blocked','Blocked · check scope or completion evidence'];
 if(selected)return ['selected','Selected for review'];
 if(proposed)return ['proposed','Proposed difference'];
 return ['neutral','No change proposed'];
}
function openRecon(row,guide=null){
 const detail=$('#recon-detail');detail.replaceChildren();
 $('#recon-title').textContent=row.description||row.identifier||'Plan item';
 if(guide){
  const panel=el('div',null,'recon-guide-note'),remaining=reconGuideRows().filter(item=>!guide.visited.has(item)).length;
  panel.append(el('strong',`Guided review · ${remaining} remaining in this pass`),el('p',reconGuideInstruction(reconStatus(row))));detail.append(panel);
 }
 const incoming=el('div',null,'recon-detail-card');
 incoming.append(el('h3','Incoming plan'),el('p',`${row.source_sheet||''} · Row ${row.row} · ${row.identifier||'No identifier'} · ${row.category||'No category'}`),
  el('p',`Scope: ${row.scope||'Not specified'} · ${row.last_date_role==='historical'?'Historical last inspection':'Actual inspection date'}: ${row.last_month||row.last_original||'not supplied'} · Next due: ${row.next_month||row.next_original||'not supplied'} · Planned: ${row.planned_month||row.planned_original||'unknown'} · Completion: ${row.completion_status||'not supplied'} · Progress: ${row.progress||'—'} · Report: ${row.report||'—'}`));
 for(const [key,label] of [['remarks','Scope & remarks'],['final_remarks','Final remarks']]){
  if(row[key])incoming.append(el('p',label+(row.merged_source?.[key]?` (shared Excel cell ${row.merged_source[key]})`:'')+': '+row[key]));
 }
 detail.append(incoming);
 const matches=el('div',null,'recon-detail-card'),conflictNotice=el('div',null,'recon-conflicts');
 matches.append(el('h3','1. Choose the master asset'),el('p','Check the tag, location and service against the inspection report. A similar or identical description alone does not confirm the asset.'));
 conflictNotice.setAttribute('role','status');matches.append(conflictNotice);
 const scopeLabel=el('label','Inspection type (review against source)'),scopeSelect=el('select');
 for(const [value,label] of [['','Choose inspection type'],['OSI','OSI'],['Internal','Internal']]){const option=el('option',label);option.value=value;scopeSelect.append(option)}
 scopeSelect.value=row.inspection_type||'';scopeLabel.append(scopeSelect);matches.append(scopeLabel);
 let selectedId=row.chosen||'',selectedKind=row.inspection_type||null;
 const input=el('input'),results=el('div',null,'recon-search-results'),hint=el('p','Type to search, then choose a result.','recon-search-hint');
 input.type='search';input.placeholder='Search by name, tag, asset number or location';input.setAttribute('aria-label','Search master assets');hint.setAttribute('aria-live','polite');
 const masterButton=el('button','Open master asset','secondary'),comparison=el('div',null,'recon-compare');
 masterButton.type='button';
 const fieldCard=el('div',null,'recon-detail-card');
 fieldCard.append(el('h3','2. Choose what to update'),el('p','Compare the saved master and workbook values. Only selected fields will be written, and only after Apply. To correct a date, edit the workbook and preview again.'));
 const identityLabel=el('label','Identity evidence (report, drawing or field verification)'),identityInput=el('input');
 identityInput.type='text';identityInput.maxLength=2000;identityInput.value=row.identity_review||'';identityLabel.append(identityInput);
 const dueLabel=el('label','Engineering reason or approved report for earlier next due'),dueInput=el('input');
 dueInput.type='text';dueInput.maxLength=2000;dueInput.value=row.earlier_due_reason||'';dueLabel.append(dueInput);
 const earlierNotice=el('p','','error');fieldCard.append(identityLabel,earlierNotice,dueLabel);
 const editors={};
 for(const [key,label] of [['last_inspection_month','Last inspection month'],['next_inspection_month','Next inspection month'],['service_status_original','Service status'],['remark','Add remark']]){
  const line=el('div',null,'recon-field'),check=el('input'),box=el(key==='remark'?'textarea':'input'),lab=el('label',label);
  check.type='checkbox';check.setAttribute('aria-label','Select '+label);
  if(key!=='remark')box.type=key.endsWith('_month')?'month':'text';
  box.readOnly=key.endsWith('_month');box.value=row.changes?.[key]||'';check.checked=Object.hasOwn(row.changes||{},key);
  const cue=el('span','','recon-field-cue'),values=reconProvenance(row,null,selectedKind,key,null),stateNote=el('small','','recon-write-status');
  box.setAttribute('aria-label','Proposed value to write: '+label);values.write.replaceChildren(box,stateNote);lab.append(cue);
  const field=el('div',null,'recon-provenance-field');field.append(lab,values.layout);line.append(check,field);fieldCard.append(line);
  editors[key]={check,box,values,stateNote,line,cue};check.onchange=()=>updateFieldComparison();
 }
 const empty=el('p','','muted'),otherFields=el('button','Show other fields','secondary');let showOtherFields=false;
 otherFields.type='button';otherFields.setAttribute('aria-expanded','false');otherFields.onclick=()=>{
  showOtherFields=!showOtherFields;otherFields.textContent=showOtherFields?'Hide other fields':'Show other fields';
  otherFields.setAttribute('aria-expanded',String(showOtherFields));updateFieldComparison();
 };
 fieldCard.append(empty,otherFields);
 function chooseReconResult(asset){
  if(selectedId!==asset.id){
   reconDraftDirty=true;identityInput.value='';dueInput.value='';
   for(const editor of Object.values(editors)){editor.check.checked=false;editor.box.value=''}
  }
  selectedId=asset.id;input.value='';results.replaceChildren();hint.textContent='Selected: '+assetDisplayName(asset)+' · '+asset.id+'. Review the current and incoming fields below.';update();
 }
 if(row.candidates?.length){
  const suggestions=el('div',null,'recon-search-results');
  for(const candidate of row.candidates){
   const button=el('button',null,'recon-result');button.type='button';button.append(el('strong',candidate.name),el('span',`${candidate.id} · ${candidate.evidence}`));
   button.onclick=()=>{const asset=assets.find(a=>a.id===candidate.id);if(asset&&active(asset))chooseReconResult(asset);else hint.textContent='This suggestion is no longer active. Search the register for another asset.'};
   suggestions.append(button);
  }
  matches.append(suggestions);
 }else matches.append(el('p','No suggested match. Search the register below.'));
 input.oninput=()=>{
  const q=input.value.trim();results.replaceChildren();if(!q){hint.textContent='Type to search, then choose a result.';return}
  const hits=searchReconAssets(q);hint.textContent=hits.length?`${hits.length} matching asset${hits.length===1?'':'s'}${hits.length>30?' · showing first 30':''}. Choose a result below.`:'No matching assets. Try another name, tag or asset number.';
  for(const asset of hits.slice(0,30)){
   const button=el('button',null,'recon-result');button.type='button';
   button.append(el('strong',assetDisplayName(asset)),el('span',[asset.id,asset.tag_original,asset.asset_number_original,asset.source_sheet].filter(Boolean).join(' · ')));
   button.onclick=()=>chooseReconResult(asset);results.append(button);
  }
 };
 function currentDraft(){
  const changes={};
  for(const [key,editor] of Object.entries(editors))if(editor.check.checked)changes[key]=editor.box.value.trim();
  return {...row,changes,identity_review:identityInput.value.trim(),earlier_due_reason:dueInput.value.trim()};
 }
 masterButton.onclick=()=>openReconMaster(currentDraft(),selectedId,selectedKind);
 matches.append(input,hint,results,masterButton,comparison);
 scopeSelect.onchange=()=>{
  selectedKind=scopeSelect.value||null;dueInput.value='';
  for(const key of ['last_inspection_month','next_inspection_month']){editors[key].check.checked=false;editors[key].box.value=''}
  update();
 };
 function update(){
  const reasons=reconConflictReasons(row,selectedId,selectedKind);
  conflictNotice.replaceChildren(...reasons.map(reason=>el('p',reason,'error')));
  for(const {other} of reconRelatedRows(row,selectedId,selectedKind)){
   const peer=el('button',`Review related worksheet row ${other.row}`,'secondary');peer.type='button';
   peer.onclick=()=>{if(!reconDraftDirty||confirm('Discard unsaved choices and open the related row?')){reconDraftDirty=false;openRecon(other,guide)}};
   conflictNotice.append(peer);
  }
  const asset=assets.find(a=>a.id===selectedId);masterButton.disabled=!asset;
  comparison.replaceChildren();
  if(asset){
   const dates=reconComparison(row,asset,selectedKind);
   comparison.append(el('strong','Selected master asset: '+assetDisplayName(asset)),el('p',`${asset.family} · ${asset.source_sheet||'Manual'} · ${asset.id}`),
    el('p',({agree:'Dates agree',different:'Dates differ',incomplete:'Dates incomplete',unavailable:'Dates not compared'})[dates.status]+' · '+(row.confirmed&&selectedId===row.chosen&&selectedKind===row.inspection_type?'Confirmed match':'Unconfirmed match')));
   if(row.inspection_type_source)comparison.append(el('p','Scope evidence: '+row.inspection_type_source));
   for(const text of dates.details)comparison.append(el('p',text));
   const service=reconServiceComparison(row,asset);
   comparison.append(el('h4','Service status · '+({agree:'Agrees',different:'Different',unclear:'Needs interpretation',unavailable:'No explicit status in workbook'})[service.status]));
   for(const source of service.sources)comparison.append(el('p',`Workbook ${source.label}: ${source.text}`));
   comparison.append(el('p','Master service status: '+(service.master||'not provided')));
   const remarks=reconRemarkComparison(row,asset);
   comparison.append(el('h4','Remarks · '+({agree:'Incoming text found',different:'Incoming text not found in master',unavailable:'No incoming remarks'})[remarks.status]));
   for(const item of remarks.incoming)comparison.append(el('p',`Workbook ${item.label} (${item.found?'found in master':'not found in master'}): ${item.text}`));
   if(!remarks.master.length)comparison.append(el('p','Master: no recorded remarks'));
   for(const item of remarks.master)comparison.append(el('p',`Master ${item.label}: ${item.text}`));
  }
  updateFieldComparison();
 }
 function updateFieldComparison(){
  const asset=assets.find(a=>a.id===selectedId);
  const preview=asset?reconMasterPreview({...row,changes:{}},asset,selectedKind):{},proposals=preview.changes||{};
  const dateGate=asset?reconDateBlock(row,asset,selectedKind):'';
  const earlier=preview.earlierDue;
  identityLabel.hidden=!asset||!reconIdentityRequired(row,selectedId)||(!row.last_month&&!row.next_month);
  earlierNotice.hidden=dueLabel.hidden=!earlier;dueInput.disabled=!!dateGate;
  earlierNotice.textContent=earlier?`Earlier next due: master ${earlier.current} → workbook ${earlier.incoming}. This is not batch-prepared. Check the engineering basis and enter the reason below.`:'';
  let visible=0;
  for(const [key,editor] of Object.entries(editors)){
   const earlierField=earlier&&key==='next_inspection_month';
   const skipped=preview.skippedDates?.find(date=>date.field===key),proposed=proposals[key]||(earlierField?earlier.incoming:'');
   editor.values.saved.textContent=reconSavedValue(asset,key,selectedKind);
   const blocked=key.endsWith('_month')&&!!dateGate;
   if(key.endsWith('_month')){
    editor.check.disabled=!proposed||blocked;editor.box.disabled=editor.check.disabled;
    if(editor.check.disabled)editor.check.checked=false;
    editor.box.value=proposed||skipped?.incoming||'';
   }else if(!editor.box.value&&!editor.check.checked){editor.box.value=proposed||''}
   const actionable=!!asset&&!!(editor.check.checked||proposed||skipped);
   const [state,label]=reconFieldCue({selected:editor.check.checked,proposed:!!proposed,blocked,older:skipped&&!skipped.historical});
   editor.line.setAttribute('data-review-state',state);
   editor.cue.textContent=skipped?.historical?'Historical date · reference only':earlierField?'Earlier next due · individual review':label;
   editor.stateNote.textContent=skipped?.historical?'Historical dates are not completion evidence.':skipped?'Older inspection history won’t be written.':blocked?dateGate:editor.check.checked?(key==='remark'?'Will append only after Apply':'Will replace the saved value only after Apply'):'Not selected. Master stays as is.';
   if(actionable)visible++;
   editor.line.hidden=!asset||!actionable&&!showOtherFields;
  }
  empty.hidden=!!asset&&visible>0;empty.textContent=asset?'No new field values proposed for this asset. You can save just the match.':'Choose the master asset above to see its proposed updates.';
  otherFields.hidden=!asset||visible===Object.keys(editors).length;
 }
 const panelError=el('p','','error');panelError.hidden=true;panelError.setAttribute('role','alert');
 detail.append(matches,fieldCard,panelError);
 const reportError=text=>{panelError.textContent=text;panelError.hidden=false;panelError.scrollIntoView({block:'nearest'})};
 const actions=el('div',null,'recon-actions'),confirmButton=el('button',guide?'Save decision and go to next':'Save match and selected changes'),exclude=el('button',row.excluded?'Return to review':'Exclude item','secondary'),reset=el('button','Clear decision','secondary');
 confirmButton.onclick=()=>{
  const asset=assets.find(a=>a.id===selectedId);
  if(!asset||!selectedKind)return reportError('Select an asset and resolve the inspection scope first.');
  if(selectedKind==='Internal'&&!/tank|vessel/i.test(asset.family||''))return reportError('Internal inspections are limited to tanks and vessels.');
  const draft=currentDraft(),changes=draft.changes;
  if(Object.values(changes).some(value=>!value))return reportError('Enter a value for each selected field.');
  const dateError=reconDateWriteBlock(draft,asset,selectedKind,changes);if(dateError)return reportError(dateError);
  Object.assign(row,{inspection_type:selectedKind,chosen:asset.id,confirmed:true,excluded:false,changes,version:asset.version,
   identity_review:draft.identity_review,earlier_due_reason:draft.earlier_due_reason});
  reconAliases[reconKey(row)]=asset.id;try{localStorage.setItem('inspection-recon-aliases',JSON.stringify(reconAliases))}catch{}
  if(!guide)$('#recon-dialog').close();persistReconciliation();renderRecon();
  if(guide){advanceReconGuide(guide,row);return}
  message('Match confirmed: '+assetDisplayName(asset)+' · '+asset.id+(Object.keys(changes).length?'. Review selected changes to update the master.':'. No master fields selected; the master was not changed.'));
 };
 exclude.onclick=()=>{row.excluded=!row.excluded;row.confirmed=false;if(!guide)$('#recon-dialog').close();persistReconciliation();renderRecon();if(guide)advanceReconGuide(guide,row)};
 reset.onclick=()=>{
  Object.assign(row,{chosen:null,confirmed:false,excluded:false,inspection_type:row.source_inspection_type||null,changes:{},identity_review:'',earlier_due_reason:''});
  delete reconAliases[reconKey(row)];try{localStorage.setItem('inspection-recon-aliases',JSON.stringify(reconAliases))}catch{}
  $('#recon-dialog').close();persistReconciliation();renderRecon();
 };
 actions.append(confirmButton,exclude,reset);
 if(guide){
  const next=el('button','Skip for now','secondary');next.type='button';
  next.onclick=()=>{if(!reconDraftDirty||confirm('Discard unsaved choices and leave this row open for later?'))advanceReconGuide(guide,row)};actions.append(next);
 }
 detail.append(actions);update();
 const dialog=$('#recon-dialog');if(!dialog.open)dialog.showModal();
 const title=$('#recon-title');title.tabIndex=-1;title.focus?.();
}
let reconDraftDirty=false;
function closeReconDraft(){if(!reconDraftDirty||confirm('Discard the changes in this comparison draft? Confirmed decisions and the master will stay as saved.'))$('#recon-dialog').close()}
$('#recon-close').onclick=closeReconDraft;
$('#recon-dialog').addEventListener('input',()=>{reconDraftDirty=true});
$('#recon-dialog').addEventListener('change',()=>{reconDraftDirty=true});
$('#recon-dialog').addEventListener('close',()=>{reconDraftDirty=false});
$('#recon-dialog').addEventListener('cancel',event=>{event.preventDefault();closeReconDraft()});
for(const id of ['recon-search','recon-status','recon-sheet','recon-family','recon-type','recon-year','recon-category','recon-comparison','recon-service-comparison','recon-remark-comparison'])$('#'+id).addEventListener(['recon-search','recon-year'].includes(id)?'input':'change',renderRecon);
function resetReconFilters(){for(const id of ['recon-search','recon-status','recon-sheet','recon-family','recon-type','recon-year','recon-category','recon-comparison','recon-service-comparison','recon-remark-comparison'])$('#'+id).value=''}
$('#recon-reset-filters').onclick=()=>{resetReconFilters();renderRecon()};
function removeReconciliation(){
 if(!reconRows.length)return;
 if(!confirm('Remove this workbook comparison and its review decisions? Selected changes not yet applied will be discarded. The master database and applied changes will not be changed.'))return;
 try{localStorage.removeItem('inspection-reconciliation-v1')}catch{message('Could not remove the saved workbook from this browser. Your review is still open.',true);return}
 const aliases={...reconAliases};for(const row of reconRows)delete aliases[reconKey(row)];let aliasesRemoved=true;
 try{localStorage.setItem('inspection-recon-aliases',JSON.stringify(aliases));reconAliases=aliases}catch{aliasesRemoved=false}
 reconRows=[];reconWorkbookName='';reconMapping=null;renderReconMapping();reconApplyChoices=new Map();syncConfirmedReconHighlights([]);onlyConfirmedRecon=false;
 for(const id of ['recon-search','recon-status','recon-sheet','recon-family','recon-type','recon-year','recon-category','recon-comparison','recon-service-comparison','recon-remark-comparison'])$('#'+id).value='';
 $('#recon-file').value='';$('#recon-import').disabled=true;$('#recon-file-status').textContent='';$('#recon-work').hidden=true;$('#recon-remove').hidden=true;$('#recon-view-confirmed').hidden=true;$('#recon-review').disabled=true;$('#recon-export').disabled=true;$('#recon-saved').textContent='';$('#recon-rows').replaceChildren();$('#recon-summary').replaceChildren();updateReconBatchActions();
 message(aliasesRemoved?'Workbook comparison removed. The master was not changed.':'Workbook comparison removed, but saved match suggestions could not be cleared.',!aliasesRemoved);
}
$('#recon-remove').onclick=removeReconciliation;
$('#recon-file').onchange=()=>{
 const file=$('#recon-file').files[0];
 $('#recon-import').disabled=!file;
 $('#recon-file-status').textContent=file&&reconRows.length
  ? 'Showing '+reconWorkbookName+'. Preview '+file.name+' to replace this review.'
  : '';
};
$('#recon-import').onclick=async()=>{const file=$('#recon-file').files[0];if(!file)return message('Select a campaign workbook first.',true);if(reconRows.length&&!confirm('Replace the saved reconciliation and its review decisions with this workbook?'))return;const button=$('#recon-import'),label=button.textContent;button.disabled=true;button.textContent='Comparing workbook…';
 $('#recon-file').disabled=true;
 $('#recon-work').inert=true;
 $('.recon-batch-toolbar').inert=true;
 $('#recon-file-status').textContent='Comparing '+file.name+'…';
 $('#recon-remove').disabled=true;message('Reading campaign workbook and matching inspection items…');try{const result=await api('/api/reconciliation/preview',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:await file.arrayBuffer()});reconRows=result.rows.map(r=>{const alias=reconAliases[reconKey(r)];if(alias&&assets.some(a=>a.id===alias)&&!r.candidates.some(c=>c.id===alias))r.candidates.push({id:alias,name:assets.find(a=>a.id===alias).name,evidence:'Previously confirmed for this item; review again'});const conflictingHistory=alias&&alias!==r.auto_asset_id&&assets.some(a=>a.id===alias&&active(a));const incoming=conflictingHistory?{...r,auto_asset_id:null,identity_issue:r.identity_issue||'The previously reviewed asset differs from the current suggestion. Confirm the asset again.'}:r;return {...incoming,chosen:automaticReconChoice(incoming),confirmed:false,excluded:false}});reconWorkbookName=file.name;
 $('#recon-file-status').textContent='';
 reconApplyChoices=new Map();
 resetReconFilters();
 reconMapping={columns:result.columns,unmapped:result.unmapped_columns};reconSelectOptions();$('#recon-work').hidden=false;$('#recon-export').disabled=false;persistReconciliation();renderRecon();message(`Compared ${reconRows.length} plan ${reconRows.length===1?'item':'items'} from ${result.sheet}. No master records changed.`)}catch(err){
  $('#recon-file-status').textContent='Could not compare '+file.name+'.'+(reconRows.length?' Current review: '+reconWorkbookName+'.':'');
  message(err.message,true);
 }finally{
  $('#recon-file').disabled=false;
  $('#recon-work').inert=false;
  $('.recon-batch-toolbar').inert=false;
  button.textContent=label;button.disabled=false;$('#recon-remove').disabled=false;
 }};
function reconciliationExportRows(missing=[]){
 const rows=[['Status','Source row','Identifier','Incoming item','Inspection type','Planned month','Matched asset ID','Matched asset','Master due month','Match evidence','Confirmed','Excluded','Master version at confirmation','Selected last inspection month','Selected next inspection month','Selected service status','Selected remark','Incoming last inspection month','Incoming scope & remarks','Incoming final remarks','Progress','Report','Incoming next due month','Incoming next due original','Completion status','Completion evidence','Applied changes','Applied remarks','Completed','Source sheet','Plan category','Identity evidence','Earlier next due reason','Shared cells']];
 for(const r of reconRows){const a=reconAsset(r),changes=r.changes||{};rows.push([reconLabel(reconStatus(r)),r.row,r.identifier,r.description,r.inspection_type||'',r.planned_month||'',a?.id||r.chosen||'',a?.name||'',reconDue(r,a),(r.candidates||[]).map(c=>c.evidence).join('; '),!!r.confirmed,!!r.excluded,r.version??'',changes.last_inspection_month??'',changes.next_inspection_month??'',changes.service_status_original??'',changes.remark??'',r.last_month||'',r.remarks||'',r.final_remarks||'',r.progress||'',r.report||'',r.next_month||'',r.next_original||'',r.completion_status||'unknown',JSON.stringify(r.completion_evidence||[]),JSON.stringify(r.appliedOverrides||{}),JSON.stringify(r.appliedRemarks||[]),!!r.completed,r.source_sheet||'',r.category||'',r.identity_review||'',r.earlier_due_reason||'',JSON.stringify(r.merged_source||{})])}
 for(const {asset:a,inspection:i} of missing){const row=Array(rows[0].length).fill('');row[0]='Missing from plan';row[4]=i.inspection_type;row[6]=a.id;row[7]=a.name;row[8]=i.next_inspection_month||'';rows.push(row)}
 return rows;
}
$('#recon-export').onclick=()=>{const missing=$('#recon-status').value==='missing'?reconMissing().filter(x=>`${x.asset.name} ${x.asset.id}`.toLowerCase().includes($('#recon-search').value.toLowerCase())):[];const rows=reconciliationExportRows(missing);const csv=rows.map(row=>row.map(v=>{let t=String(v??'');if(/^\s*[=+\-@]/.test(t))t="'"+t;return '"'+t.replaceAll('"','""')+'"'}).join(',')).join('\r\n'),url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'})),link=el('a');link.href=url;link.download='reconciliation-complete-review.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};

function completeReconUpdates(selected,versions){for(const {row} of selected){row.appliedRemarks=[...new Set([...(row.appliedRemarks||[]),...(row.changes?.remarks||[])])];row.appliedOverrides={...row.appliedOverrides,...Object.fromEntries(Object.entries(row.changes||{}).filter(([key])=>key!=='remarks'))};row.applied=true;row.changes={};row.version=versions?(versions[row.chosen]??row.version):row.version+1}}
function selectedReconUpdates(){return reconRows.filter(r=>r.confirmed&&!r.excluded&&!r.completed&&r.changes&&Object.keys(r.changes).length).map(r=>({row:r,asset:reconAsset(r)}))}
function checkedReconUpdates(){return selectedReconUpdates().filter(({row})=>reconApplyChoices.get(row)===true)}
function updateReconApplyCount(){const count=checkedReconUpdates().length;$('#recon-apply-count').textContent=`${count} item${count===1?'':'s'} selected for application. Unchecked items stay in review.`;$('#recon-apply-confirm').disabled=count===0;$('#recon-apply-error').textContent=''}
$('#recon-review').onclick=()=>{const chosen=selectedReconUpdates();reconApplyChoices=new Map();const out=$('#recon-apply-list');out.replaceChildren(el('p','Choose which plan items to apply. A backup will be saved before the master is updated.'));const selectAll=el('button','Select all eligible updates','secondary');selectAll.type='button';selectAll.onclick=()=>{for(const check of out.querySelectorAll('input[type=checkbox]:not(:disabled):not([data-review-only])')){check.checked=true;check.onchange()}};out.append(selectAll);for(const {row,asset} of chosen){const box=el('div',null,'recon-detail-card'),label=el('label',null,'recon-apply-choice'),check=el('input');check.type='checkbox';const blocked=!asset||reconConflict(row);check.disabled=blocked;
const priorDue=asset?.inspections?.find(i=>i.inspection_type===row.inspection_type)?.next_inspection_month;
const earlier=priorDue&&row.changes.next_inspection_month&&row.changes.next_inspection_month<priorDue;
if(earlier){check.dataset.reviewOnly='1';box.append(el('p','Earlier next due: '+priorDue+' → '+row.changes.next_inspection_month+'. Reason: '+row.earlier_due_reason+'. Select this row individually.','error'))}
if(row.identity_review)box.append(el('p','Identity evidence: '+row.identity_review));check.checked=false;check.setAttribute('aria-label',`Apply plan row ${row.row}: ${asset?assetDisplayName(asset):row.description||row.identifier||'Unavailable asset'}`);reconApplyChoices.set(row,check.checked);check.onchange=()=>{reconApplyChoices.set(row,check.checked);updateReconApplyCount()};label.append(check,el('strong',`${asset?assetDisplayName(asset)+' · '+asset.id:'Asset unavailable'} · ${row.inspection_type} · source row ${row.row}`));box.append(label);if(blocked)box.append(el('p',asset?'Resolve this item’s conflict before applying it.':'The matched master asset is no longer available.','error'));for(const [key,value] of Object.entries(row.changes)){const field=el('section',null,'recon-provenance-field');const values=reconProvenance(row,asset,row.inspection_type,key,value);values.writeCell.append(el('small',blocked?'Blocked. Will not be written.':key==='remark'||key==='remarks'?'Appends if this row is checked and applied.':'Replaces the saved value if this row is checked and applied.'));field.append(el('h4',reconFieldLabel(key)),values.layout);box.append(field)}out.append(box)}updateReconApplyCount();$('#recon-apply-dialog').showModal()};
$('#recon-view-updated').hidden=!Object.keys(recentReconUpdates).length;
$('#recon-view-updated').onclick=viewReconciledAssets;
$('#recon-view-confirmed').onclick=viewConfirmedReconAssets;
$('#recon-apply-close').onclick=()=>$('#recon-apply-dialog').close();
$('#recon-apply-confirm').onclick=async()=>{const selected=checkedReconUpdates();if(!selected.length||selected.some(({row,asset})=>!asset||reconConflict(row))){$('#recon-apply-error').textContent='Select at least one item without conflicts, then review it again.';return}const button=$('#recon-apply-confirm');button.disabled=true;try{const updates=selected.map(({row})=>({asset_id:row.chosen,version:row.version,inspection_type:row.inspection_type,fields:row.changes,source:reconciliationSource(row)}));const result=await api('/api/reconciliation/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({updates})});recentReconUpdates=buildReconciliationHighlights(selected);try{sessionStorage.setItem('inspection-recon-highlights',JSON.stringify(recentReconUpdates))}catch{}$('#recon-view-updated').hidden=false;completeReconUpdates(selected,result.versions);persistReconciliation();$('#recon-apply-dialog').close();try{await load();renderRecon();message(`Updated ${result.updated} assets. Backup saved: ${result.backup}`)}catch(refreshError){message(`Updated ${result.updated} assets, but the display could not refresh. Reload the page. Backup saved: ${result.backup}`,true)}}catch(err){$('#recon-apply-error').textContent=err.message}finally{button.disabled=checkedReconUpdates().length===0}};

initialLoad.then(()=>{const saved=readReconciliation();if(!saved||!saved.rows.length)return;reconRows=saved.rows;reconWorkbookName=saved.name;reconMapping=saved.mapping||null;reconSelectOptions();$('#recon-work').hidden=false;$('#recon-export').disabled=false;$('#recon-saved').textContent='Restored from this browser · '+reconWorkbookName;renderRecon()}).catch(()=>{});
