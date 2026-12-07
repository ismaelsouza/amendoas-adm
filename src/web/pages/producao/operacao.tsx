import { useEffect, useRef, useState } from 'react';
import { type GenericSchema, object, parse } from 'valibot';
import { id } from '../../../contracts/pilot.js';
import { api, json } from '../../shared/api/index.js';
import './operacao.css';

const confirmacaoSchema = object({ numero: id });
const calendario = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Belem' });

export const decimal = (valor: string) => valor.trim().replace(',', '.');
export const medir = (valor: string, unidade: string) => `${valor.replace('.', ',')} ${unidade}`;
export const data = (valor: string) => valor.split('-').reverse().join('/');
export const nomeApresentacao = ({ produto, apresentacao }: { produto: string; apresentacao: string }) =>
  produto === apresentacao ? produto : `${produto} · ${apresentacao}`;
export const etiquetaLote = ({ codigo, validade }: { codigo: string | null; validade: string | null }) =>
  codigo && validade ? `${codigo} · ${data(validade)}` : 'Sem lote';

export function Quando({ valor }: { valor: string }) {
  return <time dateTime={valor}>{calendario.format(new Date(valor))}</time>;
}

export function useConsulta<T>(rota: string | null, schema: GenericSchema<unknown, T>, versao: number) {
  const [estado, setEstado] = useState<{ dados: T | null; erro: string; carregando: boolean }>({
    dados: null, erro: '', carregando: Boolean(rota),
  });
  useEffect(() => {
    if (!rota) return;
    const controller = new AbortController();
    setEstado((atual) => ({ ...atual, erro: '', carregando: true }));
    void api(rota, (valor) => parse(schema, valor), { signal: controller.signal }).then((resposta) => {
      if (controller.signal.aborted) return;
      setEstado(resposta.success
        ? { dados: resposta.data, erro: '', carregando: false }
        : { dados: null, erro: resposta.mensagem, carregando: false });
    });
    return () => controller.abort();
  }, [rota, schema, versao]);
  return rota ? estado : { dados: null, erro: '', carregando: false };
}

export function useEnvio<T>(
  chave: string, schema: GenericSchema<unknown, T>,
  descrever: (envio: T) => { rota: string; corpo: unknown; recibo: string },
  aoConfirmar: () => void,
) {
  const [pendente, setPendente] = useState<T | null>(() => {
    try {
      const salvo = sessionStorage.getItem(chave);
      return salvo ? parse(schema, JSON.parse(salvo)) : null;
    } catch {
      return null;
    }
  });
  const [enviando, setEnviando] = useState(false);
  const ocupado = useRef(false);
  const [erro, setErro] = useState('');
  const [recibo, setRecibo] = useState('');

  async function enviar(envio: T) {
    if (ocupado.current) return;
    ocupado.current = true;
    setEnviando(true);
    setErro('');
    setRecibo('');
    try {
      sessionStorage.setItem(chave, JSON.stringify(envio));
    } catch {
      setErro('Não foi possível guardar o envio nesta aba. Abra o ADM com o armazenamento habilitado.');
      ocupado.current = false;
      setEnviando(false);
      return;
    }
    const operacao = descrever(envio);
    const resposta = await api(operacao.rota, (valor) => parse(confirmacaoSchema, valor), json('POST', operacao.corpo));
    if (!resposta.success && (resposta.status === 0 || resposta.status >= 500 || resposta.status === 408
      || (pendente && (resposta.status === 401 || resposta.status === 403)))) {
      setPendente(envio);
      setErro(resposta.mensagem);
    } else {
      try { sessionStorage.removeItem(chave); } catch { /* O reenvio recupera a mesma confirmação. */ }
      setPendente(null);
      if (resposta.success) {
        setRecibo(`${operacao.recibo} nº ${resposta.data.numero}.`);
        aoConfirmar();
      } else {
        setErro(resposta.mensagem);
      }
    }
    ocupado.current = false;
    setEnviando(false);
  }

  return { pendente, enviando, erro, recibo, enviar, setErro };
}

export function EstadoEnvio({ erro, recibo, pendente, reenviar, enviando }: {
  erro: string; recibo: string; pendente: boolean; reenviar: (() => void) | undefined; enviando: boolean;
}) {
  return <>
    {erro && <p role="alert" className="erro">{erro}</p>}
    {recibo && <p role="status" className="status">{recibo}</p>}
    {pendente && <div className="panel fluxo-pendente">
      <p role="status">{reenviar
        ? 'Há um envio sem confirmação. Reenvie os mesmos dados para recuperar o registro.'
        : 'Há um envio sem confirmação. Sua conta precisa da permissão dessa operação para reenviar.'}</p>
      {reenviar && <button type="button" disabled={enviando} onClick={reenviar}>Reenviar operação</button>}
    </div>}
  </>;
}
