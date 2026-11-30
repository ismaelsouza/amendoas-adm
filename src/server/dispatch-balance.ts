import type { Pool, PoolConnection } from 'mariadb';
import type { Expedicao } from '../contracts/dispatch.js';
import type { FaltasParaDespacho } from '../contracts/stock.js';
import { formatar, milesimos } from './quantities.js';
import { dataLocal } from './stock.js';

type Produto = Pick<Expedicao['itens'][number], 'apresentacaoId' | 'apresentacao' | 'unidade'>;
type Movimentado = { pedida: string; despachada: string; reposicao: string; cancelada: string };
export type ItemPedido = Produto & Movimentado;

export function pendenteDeDespacho({ pedida, despachada, reposicao, cancelada }: Movimentado): bigint {
  return milesimos(pedida) - milesimos(despachada) + milesimos(reposicao) - milesimos(cancelada);
}

function itensComMovimentos(porPedido: boolean): string {
  return `FROM itens_pedido i
     LEFT JOIN (
       SELECT s.pedido_numero, l.apresentacao_id, SUM(item.quantidade) AS total
       FROM saidas_estoque s
       JOIN itens_saida_estoque item ON item.saida_numero = s.numero
       JOIN lotes_estoque l ON l.id = item.lote_id
       ${porPedido ? 'WHERE s.pedido_numero = ?' : ''}
       GROUP BY s.pedido_numero, l.apresentacao_id
     ) expedida ON expedida.pedido_numero = i.pedido_numero AND expedida.apresentacao_id = i.apresentacao_id
     LEFT JOIN (
       SELECT s.pedido_numero, item.apresentacao_id, SUM(item.recusada) AS total
       FROM saidas_estoque s
       JOIN recebimentos_remessa r ON r.saida_numero = s.numero
       JOIN itens_recebimento_remessa item ON item.recebimento_numero = r.numero
       WHERE item.repor ${porPedido ? 'AND s.pedido_numero = ?' : ''}
       GROUP BY s.pedido_numero, item.apresentacao_id
     ) reposicao ON reposicao.pedido_numero = i.pedido_numero AND reposicao.apresentacao_id = i.apresentacao_id
     LEFT JOIN (
       SELECT c.pedido_numero, item.apresentacao_id, SUM(item.quantidade) AS total
       FROM cancelamentos_pedido c JOIN itens_cancelamento_pedido item ON item.cancelamento_numero = c.numero
       ${porPedido ? 'WHERE c.pedido_numero = ?' : ''}
       GROUP BY c.pedido_numero, item.apresentacao_id
     ) cancelada ON cancelada.pedido_numero = i.pedido_numero AND cancelada.apresentacao_id = i.apresentacao_id`;
}

export async function lerItensParaDespacho(conexao: PoolConnection, pedidoNumero: number): Promise<ItemPedido[]> {
  return conexao.query<ItemPedido[]>(
    `SELECT i.apresentacao_id AS apresentacaoId, i.apresentacao, i.unidade, i.quantidade AS pedida,
       COALESCE(expedida.total, 0.000) AS despachada, COALESCE(reposicao.total, 0.000) AS reposicao,
       COALESCE(cancelada.total, 0.000) AS cancelada
     ${itensComMovimentos(true)}
     WHERE i.pedido_numero = ? ORDER BY i.apresentacao_id`,
    [pedidoNumero, pedidoNumero, pedidoNumero, pedidoNumero],
  );
}

export async function consultarFaltasParaDespacho(db: Pool, agora: Date): Promise<FaltasParaDespacho> {
  type Demanda = ItemPedido & { produto: string; disponivel: string };
  const demandas = await db.query<Demanda[]>(
    `WITH demanda AS (
       SELECT i.apresentacao_id, SUM(i.quantidade) AS pedida, COALESCE(SUM(expedida.total), 0.000) AS despachada,
         COALESCE(SUM(reposicao.total), 0.000) AS reposicao, COALESCE(SUM(cancelada.total), 0.000) AS cancelada
       ${itensComMovimentos(false)}
       GROUP BY i.apresentacao_id
     )
     SELECT a.id AS apresentacaoId, a.unidade,
       COALESCE(NULLIF(TRIM(p.nome), ''), NULLIF(TRIM(a.apresentacao), ''), 'Produto sem nome') AS produto,
       COALESCE(NULLIF(TRIM(a.apresentacao), ''), CONCAT('Apresentação ', a.id)) AS apresentacao,
       d.pedida, d.despachada, d.reposicao, d.cancelada, COALESCE(saldo.total, 0.000) AS disponivel
     FROM demanda d JOIN apresentacoes a ON a.id = d.apresentacao_id
     LEFT JOIN produtos_apresentacoes pa ON pa.apresentacao_id = a.id
     LEFT JOIN produtos p ON p.id = pa.produto_id
     LEFT JOIN (
       SELECT apresentacao_id, SUM(saldo) AS total FROM lotes_estoque
       WHERE validade >= ? AND saldo > 0 GROUP BY apresentacao_id
     ) saldo ON saldo.apresentacao_id = a.id
     ORDER BY produto, apresentacao, apresentacaoId`,
    [dataLocal(agora)],
  );
  return { faltas: demandas.flatMap((demanda) => {
    const pendente = pendenteDeDespacho(demanda);
    const disponivel = milesimos(demanda.disponivel);
    if (pendente <= disponivel) return [];
    const { apresentacaoId, produto, apresentacao, unidade } = demanda;
    return [{
      apresentacaoId, produto, apresentacao, unidade,
      pendente: formatar(pendente, unidade), disponivel: formatar(disponivel, unidade),
      falta: formatar(pendente - disponivel, unidade),
    }];
  }) };
}
