import { zebraJobSize } from '../../lib/printLimits';
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import Dialog from '../../components/Dialog';
import Icon from '../../components/Icon';
import './DispatchPreview.css';

export type DispatchPreviewData = {
  kind: 'label' | 'sheet' | 'both';
  sheetFrom?:number;
  sheetTotal?:number;
  printer: string;
  day: string;
  count: number;
  reprint: boolean;
  verified?: boolean;
  individual?: number;
  image?: string;
  from?: number;
  total?: number;
  declarations?: number;
  danfes?: number;
  progress: string;
  error?: string;
};

export default function DispatchPreview({ preview, onCancel, onConfirm }: {
  preview: DispatchPreviewData;
  onCancel: () => void;
  onConfirm: (includeDanfe:boolean) => void;
}) {
  const { kind, printer, day, count, reprint, from = 0, total, progress, error } = preview;
  const image = error || kind === 'label' ? undefined : preview.image;
  const [view, setView] = useState<'loading' | 'ready' | 'zoomed' | 'failed'>('loading');
  const [previousImage, setPreviousImage] = useState(image);
  if (image !== previousImage) {
    setPreviousImage(image);
    setView('loading');
  }

  const warningId = useId();
  const label = kind !== 'sheet';
  const showSheet = kind !== 'label';
  const zoomed = view === 'zoomed';
  const ready = !showSheet ? !!preview.verified && !error && !!total && from < total : !!image && (view === 'ready' || zoomed);
  const failure = error || (view === 'failed' && 'Não foi possível carregar a imagem. Cancele e tente novamente.');
  const position = preview.individual ? 'Posição #'+String(preview.individual).padStart(3,'0') : (label ? 'Envio ' : 'Página ') + (from + 1) + (total === undefined ? '' : ' de ' + total);
  const sheetPosition=kind==='both'?'Página '+((preview.sheetFrom??0)+1)+' de '+preview.sheetTotal:position;
  const remaining = total === undefined ? undefined : total - from;
  const {declarations=0,danfes=0}=preview;
  const [includeDanfe,setIncludeDanfe]=useState(true);
  const extra=declarations+(includeDanfe?danfes:0);
  const physical=remaining===undefined?undefined:remaining+extra;
  const unit = label ? (remaining === 1 ? 'arquivo ZPL II' : 'arquivos ZPL II') : (remaining === 1 ? 'página' : 'páginas');

  return createPortal(
    <Dialog open title={kind==='both'?'Imprimir etiquetas e folhas A4':label ? 'Impressão de etiquetas' : 'Impressão de folhas A4'} onClose={onCancel}>
      <div className={!showSheet ? 'dispatch-preview dispatch-zebra' : 'dispatch-preview'}>
        <div className="dispatch-summary">
          <dl>
            <div><dt>Impressora</dt><dd>{printer}</dd></div>
            <div><dt>Dia de envio</dt><dd><time dateTime={day}>{day.split('-').reverse().join('/')}</time></dd></div>
            <div><dt>Lote</dt><dd>{count} {count === 1 ? 'envio' : 'envios'}</dd></div>
            {kind==='both'&&preview.sheetTotal!==undefined&&<div><dt>Folhas A4</dt><dd>{preview.sheetTotal-(preview.sheetFrom??0)}</dd></div>}
            {remaining !== undefined && <div><dt>{kind==='both'?'Zebra':'A imprimir'}</dt><dd>{physical} {extra?'folhas ZPL II':unit}</dd></div>}
          </dl>
          {(label ? ready : image) && preview.verified && <div className="dispatch-scope" role="status">
            {label ? <>
              <strong>Sincronização verificada</strong>
              {!preview.individual && from > 0 && <p>{position}</p>}
              <p>{count} etiquetas · {count} posições na Brother</p>
              {extra>0&&<p>O documento do Mercado Livre sai logo após a etiqueta do mesmo envio.</p>}
              {declarations>0&&<p>{declarations} {declarations===1?'declaração de conteúdo':'declarações de conteúdo'}</p>}
              {danfes>0&&<label><input type="checkbox" checked={includeDanfe}
                onChange={event=>setIncludeDanfe(event.target.checked)}/> Incluir {danfes} {danfes===1?'DANFE simplificado':'DANFEs simplificados'}</label>}
              {remaining!==undefined&&extra<remaining&&<p className="dispatch-label-note">
                {remaining-extra} {remaining-extra===1?'envio sem segunda folha. Será impressa somente a etiqueta.':'envios sem segunda folha. Serão impressas somente as respectivas etiquetas.'}
              </p>}
              {!preview.individual && physical !== undefined && physical > zebraJobSize &&
                <p>Mantenha o Gerenciador aberto até o envio do último bloco à fila do Windows.</p>}
            </> : <>
              <strong>Posições do lote verificadas</strong>
              <p>Cada posição corresponde aos pedidos do respectivo envio.</p>
            </>}
            {preview.individual&&<p>Somente a posição #{String(preview.individual).padStart(3,'0')} será enviada.</p>}
          </div>}
          {image && <div className="dispatch-scope">
            <p>{preview.individual?'Prévia da posição escolhida.':'A prévia mostra apenas a primeira página a imprimir.'}</p>
            <p>A prévia usa o mesmo PDF A4 que será enviado à Brother.</p>
            {!preview.individual && (preview.sheetTotal??total) === 1 && count > 1 && <p>Os {count} envios cabem em uma única página A4.</p>}
          </div>}
          {!showSheet && !ready && (failure
            ? <p className="dispatch-warning" role="alert">{failure}</p>
            : <p role="status">{progress || 'Conferindo o lote…'}</p>)}
          {label && <p className="dispatch-label-note">Ao conferir o lote, o Mercado Livre pode marcar as etiquetas como impressas.</p>}
          {ready&&<p className="dispatch-label-note">O lote será encerrado assim que a fila do Windows aceitar toda a impressão solicitada.</p>}
          {reprint && <div className="dispatch-warning" role="alert" id={warningId}>
            <strong><Icon name="alert" />Possível reimpressão</strong>
            Confira a fila do Windows para evitar cópias duplicadas.
          </div>}
        </div>

        {showSheet && <div className="dispatch-viewer">
          <div className="dispatch-viewer-bar">
            <strong>{image ? sheetPosition : 'Prévia da impressão'}</strong>
            <button type="button" className="secondary" disabled={!ready}
              onClick={() => setView(zoomed ? 'ready' : 'zoomed')}>
              <Icon name="search" size={16} />{zoomed ? 'Ajustar' : 'Ampliar'}
            </button>
          </div>
          <div className="dispatch-paper" tabIndex={zoomed ? 0 : undefined}>
            {failure ? <p role="alert">{failure}</p> : <>
              {!ready && <div role="status">
                <progress aria-label="Preparando impressão" />
                {image ? 'Carregando imagem…' : progress || 'Preparando impressão…'}
              </div>}
              {image && <img key={image} src={'data:image/png;base64,' + image}
                alt={'Folha A4 · ' + sheetPosition}
                className={zoomed ? 'is-zoomed' : undefined}
                onLoad={() => setView('ready')} onError={() => setView('failed')} />}
            </>}
          </div>
        </div>}

        <div className="dispatch-actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
          <button type="button" disabled={!ready} onClick={()=>onConfirm(includeDanfe)} aria-describedby={reprint ? warningId : undefined}>
            {preview.individual?'Confirmar reimpressão individual':(reprint ? 'Confirmar reimpressão' : 'Confirmar impressão')+' do '+(from > 0 ? 'restante do lote' : 'lote completo')}
          </button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}
