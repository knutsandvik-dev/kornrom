import { invoke } from '@tauri-apps/api/core';
import './negativeHistoryPanel.css';
type Run = {id:number; started_at:number; completed_at:number|null; format:string; status:string; saved:number; skipped:number; failed:number};
type Item = {source_path:string; output_path:string|null; status:string; error:string|null; width:number|null; height:number|null; bit_depth:number|null};
function csvCell(value: unknown): string {
  const s=String(value ?? '');
  // Prevent spreadsheet formula injection when opening CSV in Excel.
  const safe=/^[\s]*[=+@\-]/.test(s) ? "'"+s : s;
  return '"'+safe.replace(/"/g,'""')+'"';
}
function csvFor(run: Run, items: Item[]): string {
  const head=['Kjøring','Tidspunkt','Original','Eksportfil','Status','Feil','Bredde','Høyde','Bitdybde'];
  const date=new Date(run.started_at*1000).toISOString();
  return '\ufeff'+[head,...items.map(i=>[run.id,date,i.source_path,i.output_path,i.status,i.error,i.width,i.height,i.bit_depth])]
    .map(row=>row.map(csvCell).join(';')).join('\r\n');
}
function button(text:string,fn:()=>void):HTMLButtonElement {const b=document.createElement('button');b.type='button';b.textContent=text;b.addEventListener('click',fn);return b;}
export function installNegativeHistoryButton(host:HTMLElement, kr46e4Retry?: (names: string[]) => boolean):void {
  if (host.querySelector('.kr-history-open')) return;
  const b=button('Eksporthistorikk',()=>{void openHistory(kr46e4Retry);});b.className='kr-history-open';host.append(b);
}
async function openHistory(kr46e4Retry?: (names: string[]) => boolean):Promise<void> {
  const dlg=document.createElement('dialog');dlg.className='kr-history-dialog';
  const title=document.createElement('h2');title.textContent='Eksporthistorikk';
  const status=document.createElement('p');status.setAttribute('aria-live','polite');
  const runs=document.createElement('div');const detail=document.createElement('div');
  const close=button('Lukk',()=>dlg.close());
  dlg.append(title,status,runs,detail,close);document.body.append(dlg);
  dlg.addEventListener('close',()=>dlg.remove(),{once:true});dlg.showModal();
  async function showRun(run:Run):Promise<void> {
    detail.replaceChildren();status.textContent=`Henter detaljer for kjøring ${run.id}…`;
    try {
      const items=await invoke<Item[]>('negative_history_items',{runId:run.id});
      const heading=document.createElement('h3');heading.textContent=`Kjøring ${run.id}: ${items.length} bilder`;
      const save=button('Lagre CSV',()=>{
        const blob=new Blob([csvFor(run,items)],{type:'text/csv;charset=utf-8'});
        const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`kornrom-eksport-${run.id}.csv`;a.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      });
      const table=document.createElement('table');
      const tr=document.createElement('tr');for(const name of ['Original','Eksportfil','Status','Feil']){const th=document.createElement('th');th.textContent=name;tr.append(th);}table.append(tr);
      for(const item of items){const row=document.createElement('tr');for(const v of [item.source_path,item.output_path,item.status,item.error]){const td=document.createElement('td');td.textContent=v??'';row.append(td);}table.append(row);}
      detail.append(heading,save,table);
      const failed = [...new Set(items.filter(i => i.status === 'failed').map(i => i.source_path))];
      if (failed.length && kr46e4Retry) {
        const retry = button(`Prøv ${failed.length} feilede på nytt…`, () => {
          // Selection only. A separate dialog requires confirmation before exporting.
          if (kr46e4Retry(failed)) dlg.close();
        });
        retry.className = 'kr46e4-retry';
        detail.append(retry);
      }status.textContent='Detaljer lastet';
    } catch(e){status.textContent=`Kunne ikke hente detaljer: ${String(e)}`;}
  }
  try {
    status.textContent='Henter eksporthistorikk…';
    const data=await invoke<Run[]>('negative_history_list',{limit:50});
    if(!data.length)status.textContent='Ingen eksportkjøringer registrert.';
    else status.textContent=`${data.length} siste eksportkjøringer`;
    for(const run of data){const date=new Date(run.started_at*1000).toLocaleString('nb-NO');
      runs.append(button(`${date} · ${run.format} · ${run.saved} lagret · ${run.skipped} hoppet over · ${run.failed} feil`,()=>{void showRun(run);}));}
  }catch(e){status.textContent=`Kunne ikke lese historikken: ${String(e)}`;}
}
