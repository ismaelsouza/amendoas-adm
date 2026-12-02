import { useEffect, useState } from 'react';
import { parse } from 'valibot';
import { demandaProducaoSchema } from '../../../contracts/stock.js';
import type { DemandaProducao } from '../../../contracts/stock.js';
import { api } from '../../shared/api/index.js';
import { Icone } from '../../shared/ui/icone.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import './demanda.css';

type Consulta = DemandaProducao | { erro: string };
type Linha = DemandaProducao['apresentacoes'][number];
const temFalta = (linha: Linha) => Number(linha.falta) > 0;
const prioridade = (linha: Linha) => Number(temFalta(linha)) * 2 + Number(linha.noMinimo);

export function Demanda() {
  const [consulta, setConsulta] = useState<Consulta | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api('/producao/demanda', (valor) => parse(demandaProducaoSchema, valor), { signal: controller.signal })
      .then((resultado) => {
        if (!controller.signal.aborted) setConsulta(resultado.success ? resultado.data : { erro: resultado.mensagem });
      });
    return () => controller.abort();
  }, [versao]);

  const linhas = consulta && 'apresentacoes' in consulta
    ? consulta.apresentacoes.toSorted((a, b) => prioridade(b) - prioridade(a))
    : [];
  return <>
    <CabecalhoPagina titulo="Demanda e saldos"
      descricao="Confira os pedidos de campo e balcão que ainda precisam sair e avalie a reposição por apresentação."
      acoes={<button type="button" className="secondary" disabled={!consulta} onClick={() => {
        setConsulta(null);
        setVersao((atual) => atual + 1);
      }}>Atualizar saldos</button>} />
    {!consulta && <p className="status" role="status">Consultando demanda e saldos…</p>}
    {consulta && 'erro' in consulta && <p className="erro" role="alert">{consulta.erro}</p>}
    {consulta && 'apresentacoes' in consulta && linhas.length === 0 &&
      <EstadoVazio titulo="Nenhuma apresentação cadastrada" descricao="As apresentações aparecem aqui depois do cadastro do produto." />}
    {linhas.length > 0 && <section className="panel demanda-producao">
      <h2 id="quadro-demanda">Quadro por apresentação</h2>
      <p>O saldo pronto exclui lotes vencidos. O alerta de mínimo vale mesmo quando os pedidos estão cobertos.</p>
      <div className="table-panel" role="region" tabIndex={0} aria-labelledby="quadro-demanda">
        <table>
          <thead><tr><th scope="col">Produto e apresentação</th><th scope="col">A despachar</th>
            <th scope="col">Saldo pronto</th><th scope="col">Falta para despacho</th><th scope="col">Estoque mínimo</th></tr></thead>
          <tbody>{linhas.map((linha) => {
            const { apresentacaoId, produto, apresentacao, unidade, pendente, disponivel, falta, estoqueMinimo, noMinimo } = linha;
            const medir = (valor: string) => `${valor.replace('.', ',')} ${unidade}`;
            return <tr key={apresentacaoId}>
              <th scope="row">{produto}{produto !== apresentacao && <small>{apresentacao}</small>}</th>
              <td>{medir(pendente)}</td><td>{medir(disponivel)}</td>
              <td>{temFalta(linha) ? <strong className="falta-valor">{medir(falta)}</strong> : medir(falta)}</td>
              <td>{medir(estoqueMinimo)}{noMinimo && <span className="etiqueta etiqueta-pendente demanda-alerta">
                <Icone nome="alerta" /> No mínimo ou abaixo
              </span>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </section>}
  </>;
}
