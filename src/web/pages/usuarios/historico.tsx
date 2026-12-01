import { useCallback, useEffect, useState } from 'react';
import { parse } from 'valibot';
import type { InferOutput } from 'valibot';
import { perfisIniciais } from '../../../contracts/acesso.js';
import { historicoDeAtribuicoesSchema } from '../../../contracts/pilot.js';
import type { Usuario } from '../../../contracts/pilot.js';
import { api } from '../../shared/api/index.js';

const dataHora = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Belem' });
type Alteracao = InferOutput<typeof historicoDeAtribuicoesSchema>['alteracoes'][number];

export function Historico({ usuario, aoFechar }: { usuario: Usuario; aoFechar: () => void }) {
  const [alteracoes, setAlteracoes] = useState<Alteracao[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const carregar = useCallback(async (antesDe: number | null, signal?: AbortSignal) => {
    setCarregando(true);
    setErro('');
    const rota = `/usuarios/${usuario.id}/historico-de-atribuicoes`;
    const resultado = await api(antesDe === null ? rota : `${rota}?antesDe=${antesDe}`,
      (value) => parse(historicoDeAtribuicoesSchema, value), signal ? { signal } : undefined);
    if (signal?.aborted) return;
    setCarregando(false);
    if (!resultado.success) return setErro(resultado.mensagem);
    setAlteracoes((atuais) => antesDe === null ? resultado.data.alteracoes : [...atuais, ...resultado.data.alteracoes]);
    setCursor(resultado.data.proximoAntesDe);
  }, [usuario.id]);

  useEffect(() => {
    const controller = new AbortController();
    void carregar(null, controller.signal);
    return () => controller.abort();
  }, [carregar]);

  return <section className="panel historico-atribuicoes" aria-label="Histórico de atribuições">
    <div className="painel-titulo">
      <h2>Histórico de atribuições de {usuario.nome}</h2>
      <button type="button" className="secondary" onClick={aoFechar}>Fechar histórico</button>
    </div>
    {carregando && <p role="status">Carregando histórico…</p>}
    {erro && <><p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={() => void carregar(cursor)}>Tentar novamente</button></>}
    {!carregando && !erro && alteracoes.length === 0 && <p>Nenhuma alteração de atribuição registrada.</p>}
    {alteracoes.length > 0 && <div className="table-panel tabela-operacional" role="region" aria-label="Alterações de perfil" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Quando</th><th scope="col">Autor</th><th scope="col">Alteração</th><th scope="col">Perfil</th></tr></thead>
        <tbody>{alteracoes.map(({ quando, autor, perfil, mudanca }, indice) => <tr key={indice}>
          <td><time dateTime={quando}>{dataHora.format(new Date(quando))}</time></td>
          <td>{autor}</td><td>{mudanca === 'adicionado' ? 'Adicionado' : 'Retirado'}</td><td>{perfisIniciais[perfil].nome}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {cursor !== null && !erro && <button type="button" className="secondary next" disabled={carregando}
      onClick={() => void carregar(cursor)}>Carregar alterações anteriores</button>}
  </section>;
}
