import { useEffect, useState } from 'react';
import { parse } from 'valibot';
import { cabecalhoUploadFoto, fotoSalvaSchema, limiteFotoBytes, tiposFoto } from '../../../contracts/catalogo.js';
import type { NovoProduto } from '../../../contracts/catalogo.js';
import { api } from '../../shared/api/index.js';

export function rotaFoto(id: number): string {
  return `/produtos/${id}/foto`;
}

export function urlFoto(id: number, versao: string | null): string | null {
  return versao ? `/api/v1${rotaFoto(id)}?v=${versao}` : null;
}

export function uploadFoto(method: 'POST' | 'PUT', foto: File, produto?: NovoProduto): RequestInit {
  const body = new FormData();
  if (produto !== undefined) body.set('produto', JSON.stringify(produto));
  body.set('foto', foto);
  return { method, headers: { [cabecalhoUploadFoto]: '1' }, body };
}

export function motivoFotoInvalida(foto: File): string {
  if (foto.size > limiteFotoBytes) return 'A foto deve ter até 5 MB.';
  if (!foto.size || (foto.type && !tiposFoto.some((tipo) => tipo === foto.type))) {
    return 'Escolha uma foto JPEG, PNG ou WebP.';
  }
  return '';
}

export function Miniatura({ url, descricao, mini = false }: { url: string | null; descricao: string; mini?: boolean }) {
  const [falhou, setFalhou] = useState(false);
  return <div className={`produto-foto${mini ? ' produto-foto-mini' : ''}`}>
    {url && !falhou
      ? <img src={url} alt={descricao} loading={mini ? 'lazy' : 'eager'} onError={() => setFalhou(true)} />
      : <div className="produto-sem-foto">
        <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 10h32v28H8zM8 31l10-9 7 6 6-9 9 12M17 17h.1" /></svg>
        <span>{url ? 'Foto indisponível' : 'Sem foto'}</span>
      </div>}
  </div>;
}

export function SeletorFoto({ foto, salva = null, desabilitado, aoEscolher }: {
  foto: File | null; salva?: string | null; desabilitado: boolean; aoEscolher: (foto: File | null) => void;
}) {
  const [previa, setPrevia] = useState<{ arquivo: File; url: string } | null>(null);
  useEffect(() => {
    if (!foto || motivoFotoInvalida(foto)) return;
    const url = URL.createObjectURL(foto);
    setPrevia({ arquivo: foto, url });
    return () => URL.revokeObjectURL(url);
  }, [foto]);
  const url = previa?.arquivo === foto ? previa.url : salva;
  return <div className="produto-seletor-foto">
    <Miniatura key={url} url={url} descricao={url === salva ? 'Foto atual do produto' : 'Prévia da foto'} />
    <div>
      <label>Arquivo de foto
        <input type="file" accept={tiposFoto.join(',')} disabled={desabilitado} onChange={(event) => {
          const arquivo = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (arquivo) aoEscolher(arquivo);
        }} />
      </label>
      <p className="produto-foto-dica">JPEG, PNG ou WebP, até 5 MB.</p>
      {foto && <div className="produto-foto-arquivo">
        <span>{foto.name}</span>
        <button type="button" className="secondary" disabled={desabilitado} onClick={() => aoEscolher(null)}>Descartar seleção</button>
      </div>}
    </div>
  </div>;
}

export function EditarFoto({ id, versao, bloqueado, aoAtualizar, aoProcessar }: {
  id: number; versao: string | null; bloqueado: boolean;
  aoAtualizar: (versao: string | null) => void; aoProcessar: (processando: boolean) => void;
}) {
  const [foto, setFoto] = useState<File | null>(null);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [operacao, setOperacao] = useState<'salvar' | 'remover' | null>(null);
  const [confirmarRemocao, setConfirmarRemocao] = useState(false);

  async function atualizar(arquivo: File | null) {
    if (operacao || bloqueado) return;
    setOperacao(arquivo ? 'salvar' : 'remover');
    aoProcessar(true);
    setErro('');
    setAviso('');
    const resultado = arquivo
      ? await api(rotaFoto(id), (valor) => parse(fotoSalvaSchema, valor).versao, uploadFoto('PUT', arquivo))
      : await api(rotaFoto(id), () => null, { method: 'DELETE' });
    setOperacao(null);
    aoProcessar(false);
    if (!resultado.success) {
      setErro(resultado.mensagem);
      if ([400, 413, 415, 422].includes(resultado.status)) setFoto(null);
      return;
    }
    aoAtualizar(resultado.data);
    setFoto(null);
    setConfirmarRemocao(false);
    setAviso(arquivo ? 'Foto salva.' : 'Foto removida.');
  }

  return <section className="produto-editar-foto" aria-labelledby="editar-foto-titulo">
    <h3 id="editar-foto-titulo">Foto do produto</h3>
    <SeletorFoto foto={foto} salva={urlFoto(id, versao)} desabilitado={bloqueado || operacao !== null} aoEscolher={(arquivo) => {
      setErro(arquivo ? motivoFotoInvalida(arquivo) : '');
      setAviso('');
      setConfirmarRemocao(false);
      setFoto(arquivo);
    }} />
    {erro && <p className="erro" role="alert">{erro}</p>}
    {aviso && <p className="confirmed" role="status">{aviso}</p>}
    {confirmarRemocao && <p>Remover a foto atual deste produto?</p>}
    <div className="actions">
      {confirmarRemocao ? <>
        <button type="button" disabled={bloqueado || operacao !== null} onClick={() => void atualizar(null)}>
          {operacao === 'remover' ? 'Removendo…' : 'Confirmar remoção'}
        </button>
        <button type="button" className="secondary" disabled={bloqueado || operacao !== null}
          onClick={() => setConfirmarRemocao(false)}>Manter foto</button>
      </> : <>
        {foto && <button type="button" disabled={bloqueado || operacao !== null || Boolean(motivoFotoInvalida(foto))}
          onClick={() => void atualizar(foto)}>
          {operacao === 'salvar' ? 'Salvando…' : 'Salvar foto'}
        </button>}
        {versao && <button type="button" className="secondary" disabled={bloqueado || operacao !== null || foto !== null}
          onClick={() => { setConfirmarRemocao(true); setAviso(''); setErro(''); }}>Remover foto</button>}
      </>}
    </div>
  </section>;
}
