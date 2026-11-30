import { useEffect, useState } from 'react';
import { parse } from 'valibot';
import { faltasParaDespachoSchema } from '../../../contracts/stock.js';
import type { FaltasParaDespacho } from '../../../contracts/stock.js';
import { api } from '../../shared/api/index.js';

type Consulta = { faltas: FaltasParaDespacho['faltas'] } | { erro: string };
const quantidadeBr = (quantidade: string) => quantidade.replace('.', ',');

export function AvisoDeFaltas() {
  const [consulta, setConsulta] = useState<Consulta | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api('/estoque/faltas-para-despacho', (valor) => parse(faltasParaDespachoSchema, valor), {
      signal: controller.signal,
    }).then((r) => {
      if (controller.signal.aborted) return;
      setConsulta(r.success ? r.data : { erro: r.mensagem });
    });
    return () => controller.abort();
  }, [versao]);

  const faltas = consulta && 'faltas' in consulta ? consulta.faltas : null;
  return <section className="panel estoque-painel faltas-despacho" aria-labelledby="titulo-faltas-despacho">
    <div className="actions">
      <h2 id="titulo-faltas-despacho">Falta para despacho</h2>
      <button type="button" className="secondary" disabled={!consulta} onClick={() => {
        setConsulta(null);
        setVersao((atual) => atual + 1);
      }}>Atualizar faltas</button>
    </div>
    {!consulta && <p className="status" role="status">Consultando faltas para despacho…</p>}
    {consulta && 'erro' in consulta && <p className="erro" role="alert">{consulta.erro}</p>}
    {faltas?.length === 0 && <p role="status">Nenhuma falta para despacho.</p>}
    {faltas && faltas.length > 0 && <>
      <p className="status" role="status">
        {faltas.length === 1 ? '1 apresentação com falta.' : `${faltas.length} apresentações com falta.`}
        {' '}A quantidade em falta considera todos os pedidos pendentes.
      </p>
      <div className="table-panel tabela-operacional" role="region" aria-label="Apresentações em falta" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Produto e apresentação</th><th scope="col">A despachar</th>
            <th scope="col">Disponível</th><th scope="col">Falta</th></tr></thead>
          <tbody>{faltas.map(({ apresentacaoId, produto, apresentacao, unidade, pendente, disponivel, falta }) =>
            <tr key={apresentacaoId}>
              <th scope="row">{produto}{produto !== apresentacao && <small>{apresentacao}</small>}</th>
              <td>{quantidadeBr(pendente)} {unidade}</td>
              <td>{quantidadeBr(disponivel)} {unidade}</td>
              <td><strong>{quantidadeBr(falta)} {unidade}</strong></td>
            </tr>,
          )}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
