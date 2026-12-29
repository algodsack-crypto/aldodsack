import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Dialog from '../../components/Dialog';
import { printer } from '../orders/dispatchPrint';
import { enqueue, printPlan, titles, type Job, type Kind, type Plan, type Progress } from './printManifest';
import { sheetJob } from './fullPrintSheets';
import { labelJob } from './fullPrintZpl';
import type { Item, Shipment } from './types';
import './fullPrint.css';

function message(error:unknown) {
  return error instanceof Error ? error.message : typeof error==='string' ? error : 'Falha ao preparar impressão.';
}

export default function FullPrint({shipment,items}:{shipment:Shipment;items:Item[]}) {
  let plan: Plan;
  try { plan = printPlan(shipment,items); }
  catch (error) { return <p role="status">Impressão FULL · {message(error)}</p>; }
  // Reset imported files and close stale previews on any printable change.
  return <Controls key={JSON.stringify(plan)} plan={plan}/>;
}

type Preview = { job:Job; key:string; signature:string; previous:string|null; pending?:number };
function Controls({plan}:{plan:Plan}) {
  const [preview,setPreview] = useState<Preview>();
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState('');
  const [error,setError] = useState('');
  const [first,setFirst] = useState(1);
  const [last,setLast] = useState(1);
  const [index,setIndex] = useState(0);
  const [image,setImage] = useState('');
  const [loaded,setLoaded] = useState(false);
  const alive = useRef(false), running = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  },[]);

  function display(job:Job, page:number) {
    setLoaded(false);
    setError('');
    setImage('');
    setIndex(page);
    try { setImage(job.image(page)); } catch (e) { setError(message(e)); }
  }
  async function prepare(kind:Kind, files:File[] = []) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setStatus('Conferindo lote…'); setError('');
    try {
      const job = kind==='product' || kind==='volume' ? await labelJob(plan,kind,files) : sheetJob(plan,kind);
      const key = 'full-print-v1/' + plan.id + '/' + kind;
      const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([plan,job.total,job.originals])));
      const signature = btoa(String.fromCharCode(...new Uint8Array(hash)));
      if (!alive.current) return;
      const previous = localStorage.getItem(key);
      const record = previous ? JSON.parse(previous) : null;
      const resume = record?.signature===signature && Number.isSafeInteger(record.sent) && record.sent>=0 &&
        record.sent<job.total && record.end===job.total ? record.sent : 0;
      setFirst(resume+1); setLast(job.total);
      display(job,resume);
      setPreview({job,key,signature,previous,pending:record?.pending});
      setStatus('');
    } catch (e) { setError(message(e)); setStatus(''); }
    finally { running.current = false; setBusy(false); }
  }

  async function confirm() {
    if (!preview || !loaded || running.current || !valid) return;
    running.current = true; setBusy(true); setError('');
    const {key,signature,job} = preview;
    let expected = preview.previous;
    setPreview(undefined);
    setImage('');
    setStatus('Verificando a impressora…');
    try {
      await enqueue(job,first-1,last,printer,() => alive.current,(progress:Progress) => {
        if (localStorage.getItem(key)!==expected) throw Error('O lote mudou. Confira a fila de impressão antes de repetir.');
        expected = JSON.stringify({signature,...progress,end:last});
        localStorage.setItem(key,expected);
        if (alive.current && progress.pending) setStatus('Enviando ' + (progress.sent+1) + ' a ' + progress.pending + ' de ' + last + '…');
      });
      if (alive.current) setStatus(titles[job.kind] + ' · ' + first + ' a ' + last + ' na fila do Windows.');
    } catch (e) { setStatus(''); setError(message(e) + ' Confira a fila do Windows antes de repetir.'); }
    finally { running.current = false; setBusy(false); }
  }

  const job = preview?.job;
  const label = job?.kind==='volume' || job?.kind==='product';
  const valid = job && Number.isInteger(first) && Number.isInteger(last) && first>=1 && last<=job.total && first<=last;
  const close = () => { setPreview(undefined); setImage(''); setError(''); };
  return <section className="full-print" aria-label="Impressão FULL">
    <strong>Brother DCP-T530DW · A4</strong>
    <div className="full-print-actions">
      {(['picking','summary','check'] as const).map(kind =>
        <button className="secondary" type="button" key={kind} disabled={busy} onClick={() => prepare(kind)}>{titles[kind]}</button>)}
    </div>
    <strong>Zebra ZD220 · ZPL II</strong>
    <p>Importe o lote original do Mercado Livre. Use uma etiqueta por produto ou uma por unidade, e uma por volume.
      O código de barras ou QR deve corresponder ao inventário, código de barras do produto ou código da caixa.</p>
    <div className="full-print-actions">
      {(['product','volume'] as const).map(kind => <label key={kind}>{titles[kind]}
        <input type="file" multiple accept=".zpl,.zpl2,.txt,.prn" disabled={busy} onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void prepare(kind,files);
        }}/>
      </label>)}
    </div>
    {status && <p role="status">{status}</p>}
    {!preview && error && <p role="alert">{error}</p>}
    {preview && job && createPortal(<Dialog open title={titles[job.kind]} onClose={close}>
      <div className="full-print-preview">
        <p>{label ? 'Zebra ZD220 · ZPL original' : 'Brother DCP-T530DW · A4'} · {job.total} {label ? 'etiqueta(s)' : 'página(s)'}</p>
        {label && <p>Prévia local do ZPL. Fontes e dimensões podem variar. Confira o código e o destino antes de confirmar.</p>}
        {preview.previous && <p role="alert">{preview.pending ? 'Envio anterior sem confirmação.' : 'Possível reimpressão.'} Confira a fila do Windows e o intervalo.</p>}
        <div className="full-print-actions">
          <button type="button" className="secondary" disabled={!index} onClick={() => display(job,index-1)}>Anterior</button>
          <span>{index+1} / {job.total}</span>
          <button type="button" className="secondary" disabled={index+1===job.total} onClick={() => display(job,index+1)}>Próxima</button>
        </div>
        <strong>{job.name(index)}</strong>
        {image && <img key={index} src={'data:image/png;base64,'+image} alt={'Prévia de impressão '+(index+1)}
          onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); setError('Falha ao carregar a prévia.'); }}/>}
        {error && <p role="alert">{error}</p>}
        <div className="full-print-actions">
          <label>De<input type="number" min={1} max={job.total} value={first || ''} onChange={e => {
            const n = e.target.valueAsNumber;
            setFirst(n);
            if (Number.isInteger(n) && n>=1 && n<=job.total && n!==index+1) display(job,n-1);
          }}/></label>
          <label>Até<input type="number" min={1} max={job.total} value={last || ''} onChange={e => setLast(e.target.valueAsNumber)}/></label>
          <button type="button" className="secondary" onClick={close}>Cancelar</button>
          <button type="button" disabled={!valid || !loaded || !!error || busy} onClick={confirm}>
            {preview.previous ? 'Confirmar reimpressão' : 'Confirmar impressão'}{valid && ' ('+(last-first+1)+')'}
          </button>
        </div>
      </div>
    </Dialog>,document.body)}
  </section>;
}
