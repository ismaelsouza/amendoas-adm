import { createHash } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type { RotaPlanejada } from '../contracts/dispatch.js';
import type { CriarRota, DetalheRota, EditarRota, Entregadores, RotaApp, RotasPedido } from '../contracts/rotas.js';
import { consultarRecebimentoDaRota } from './delivery.js';
import { lerItensParaDespacho, pedidosComSaldoPendenteSql, pendenteDeDespacho } from './dispatch-balance.js';
import { isDuplicate } from './orders.js';
import { transacao } from './perfis.js';
import { formatar, milesimos } from './quantities.js';
import { dataLocal } from './stock.js';

type Pedido = { retirada: number; aguardaConfirmacao: number };
type Registro = { numero: number; assinatura: string };
type ResultadoRota = { numero: number; criada: boolean }
  | 'pedido' | 'modalidade' | 'entregador' | 'conflito' | 'planejada' | 'semPendente' | 'rota' | 'despachada';
const entregadorAtivo = `FROM usuarios u JOIN usuarios_perfis up ON up.usuario_id = u.id AND up.ativo
  JOIN perfis p ON p.codigo = up.perfil_codigo AND p.ativo AND p.canal = 'app'
  WHERE u.ativo AND p.codigo = 'entregador'`;
const camposRota = `r.numero, r.pedido_numero AS pedidoNumero, r.destino, r.atribuida_em AS atribuidaEm,
  r.remessa_numero AS remessaNumero`;

export async function listarEntregadores(db: Pool): Promise<Entregadores> {
  const entregadores = await db.query<Entregadores['entregadores']>(
    `SELECT u.id, u.nome ${entregadorAtivo} ORDER BY u.nome, u.id`,
  );
  return { entregadores };
}

async function pedidoDaRota(conexao: PoolConnection, pedido: number, bloquear = false): Promise<Pedido | undefined> {
  const [registro] = await conexao.query<Pedido[]>(`SELECT retirada_imediata AS retirada, aguarda_confirmacao AS aguardaConfirmacao
    FROM pedidos WHERE numero = ? ${bloquear ? 'FOR UPDATE' : ''}`, [pedido]);
  return registro;
}

async function temPendencia(conexao: PoolConnection, pedido: number): Promise<boolean> {
  return (await lerItensParaDespacho(conexao, pedido)).some((item) => pendenteDeDespacho(item) > 0n);
}

export function consultarRotasPedido(db: Pool, pedido: number): Promise<RotasPedido | null> {
  return transacao(db, async (conexao) => {
    const registro = await pedidoDaRota(conexao, pedido);
    if (!registro) return null;
    const rotas = await conexao.query<RotasPedido['rotas']>(`SELECT ${camposRota}, r.entregador_id AS entregadorId, u.nome AS entregador
      FROM rotas_frota r JOIN usuarios u ON u.id = r.entregador_id WHERE r.pedido_numero = ? ORDER BY r.numero DESC`, [pedido]);
    const podePlanejar = !registro.retirada && !registro.aguardaConfirmacao && await temPendencia(conexao, pedido);
    return { rotas, podePlanejar };
  });
}

async function buscarCriacao(db: Pool | PoolConnection, planejamentoId: string): Promise<Registro | undefined> {
  const [registro] = await db.query<Registro[]>(`SELECT numero, assinatura_criacao AS assinatura FROM rotas_frota
    WHERE planejamento_id = ?`, [planejamentoId]);
  return registro;
}

function repetirCriacao(registro: Registro, assinatura: string): ResultadoRota {
  return registro.assinatura === assinatura ? { numero: registro.numero, criada: false } : 'conflito';
}

export async function criarRota(db: Pool, pedido: number, autor: number, dados: CriarRota, agora: Date): Promise<ResultadoRota> {
  const { planejamentoId, entregadorId, destino } = dados;
  const assinatura = createHash('sha256').update(JSON.stringify([pedido, autor, entregadorId, destino])).digest('hex');
  try {
    return await transacao(db, async (conexao) => {
      const registro = await pedidoDaRota(conexao, pedido, true);
      if (!registro) return 'pedido';
      const anterior = await buscarCriacao(conexao, planejamentoId);
      if (anterior) return repetirCriacao(anterior, assinatura);
      if (registro.retirada) return 'modalidade';
      if (registro.aguardaConfirmacao || !await temPendencia(conexao, pedido)) return 'semPendente';
      if (await consultarRotaPlanejada(conexao, pedido)) return 'planejada';
      if (!await podeAtribuirAoEntregador(conexao, entregadorId)) return 'entregador';
      const { insertId } = await conexao.query<{ insertId: bigint }>(`INSERT INTO rotas_frota
        (planejamento_id, assinatura_criacao, pedido_numero, entregador_id, destino, atribuida_por, atribuida_em)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [planejamentoId, assinatura, pedido, entregadorId, destino, autor, agora.toISOString()]);
      return { numero: Number(insertId), criada: true };
    });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const anterior = await buscarCriacao(db, planejamentoId);
    if (!anterior) throw error;
    return repetirCriacao(anterior, assinatura);
  }
}

async function podeAtribuirAoEntregador(conexao: PoolConnection, id: number): Promise<boolean> {
  const [entregador] = await conexao.query<{ id: number }[]>(`SELECT u.id ${entregadorAtivo} AND u.id = ? LOCK IN SHARE MODE`, [id]);
  return Boolean(entregador);
}

export function editarRota(
  db: Pool, pedido: number, numero: number, autor: number, dados: EditarRota, agora: Date,
): Promise<ResultadoRota> {
  return transacao(db, async (conexao) => {
    const registro = await pedidoDaRota(conexao, pedido, true);
    if (!registro) return 'pedido';
    const [rota] = await conexao.query<{ remessaNumero: number | null; entregadorId: number; destino: string }[]>(
      `SELECT remessa_numero AS remessaNumero, entregador_id AS entregadorId, destino FROM rotas_frota
       WHERE pedido_numero = ? AND numero = ?`, [pedido, numero],
    );
    if (!rota) return 'rota';
    if (rota.remessaNumero !== null) return 'despachada';
    if (rota.entregadorId === dados.entregadorId && rota.destino === dados.destino) return { numero, criada: false };
    if (registro.aguardaConfirmacao || !await temPendencia(conexao, pedido)) return 'semPendente';
    if (!await podeAtribuirAoEntregador(conexao, dados.entregadorId)) return 'entregador';
    await conexao.query(`UPDATE rotas_frota SET entregador_id = ?, destino = ?, atribuida_por = ?, atribuida_em = ?, versao = versao + 1
      WHERE numero = ?`, [dados.entregadorId, dados.destino, autor, agora.toISOString(), numero]);
    return { numero, criada: false };
  });
}

export async function consultarRotaPlanejada(conexao: PoolConnection, pedido: number): Promise<RotaPlanejada | undefined> {
  const [rota] = await conexao.query<RotaPlanejada[]>(`SELECT r.numero, r.destino, r.versao, u.nome AS entregador FROM rotas_frota r
    JOIN usuarios u ON u.id = r.entregador_id WHERE r.pedido_numero = ? AND r.remessa_numero IS NULL`, [pedido]);
  return rota;
}

export async function vincularRotaARemessa(conexao: PoolConnection, rota: number, remessa: number): Promise<void> {
  await conexao.query('UPDATE rotas_frota SET remessa_numero = ? WHERE numero = ?', [remessa, rota]);
}

type RotaConsultada = Omit<RotaApp, 'estado'>;

function paraApp(rota: RotaConsultada): RotaApp {
  return rota.remessaNumero === null ? { ...rota, estado: 'planejada', remessaNumero: null }
    : { ...rota, estado: 'despachada', remessaNumero: rota.remessaNumero };
}

export async function listarRotasDoEntregador(db: Pool, entregador: number): Promise<{ rotas: RotaApp[] }> {
  const rotas = await db.query<RotaConsultada[]>(`SELECT ${camposRota} FROM rotas_frota r
    LEFT JOIN (${pedidosComSaldoPendenteSql()}) pendente ON pendente.pedido_numero = r.pedido_numero
    WHERE r.entregador_id = ? AND (r.remessa_numero IS NOT NULL OR pendente.pedido_numero IS NOT NULL)
    ORDER BY r.numero DESC`, [entregador]);
  return { rotas: rotas.map(paraApp) };
}

export function consultarRotaDoEntregador(db: Pool, entregador: number, numero: number, agora: Date): Promise<DetalheRota | null> {
  return transacao(db, async (conexao) => {
    const [registro] = await conexao.query<RotaConsultada[]>(`SELECT ${camposRota} FROM rotas_frota r
      WHERE r.entregador_id = ? AND r.numero = ?`, [entregador, numero]);
    if (!registro) return null;
    const rota = paraApp(registro);
    if (rota.estado === 'despachada') {
      type Item = Extract<DetalheRota, { estado: 'despachada' }>['itens'][number];
      const itens = await conexao.query<Item[]>(`SELECT i.apresentacao_id AS apresentacaoId, i.apresentacao, i.unidade,
        SUM(x.quantidade) AS despachada FROM itens_saida_estoque x JOIN lotes_estoque l ON l.id = x.lote_id
        JOIN itens_pedido i ON i.pedido_numero = ? AND i.apresentacao_id = l.apresentacao_id
        WHERE x.saida_numero = ? GROUP BY i.apresentacao_id, i.apresentacao, i.unidade ORDER BY i.apresentacao_id`,
      [rota.pedidoNumero, rota.remessaNumero]);
      const recebimento = await consultarRecebimentoDaRota(conexao, rota.remessaNumero);
      return { ...rota, recebimento, itens: itens.map((item) => ({ ...item, despachada: formatar(milesimos(item.despachada), item.unidade) })) };
    }

    const itens = (await lerItensParaDespacho(conexao, rota.pedidoNumero)).filter((item) => pendenteDeDespacho(item) > 0n);
    if (itens.length === 0) return null;
    const saldos = await conexao.query<{ id: number; total: string }[]>(`SELECT l.apresentacao_id AS id, SUM(l.saldo) AS total
      FROM lotes_estoque l JOIN itens_pedido i ON i.apresentacao_id = l.apresentacao_id
      WHERE i.pedido_numero = ? AND l.validade >= ? AND l.saldo > 0 GROUP BY l.apresentacao_id`, [rota.pedidoNumero, dataLocal(agora)]);
    const porApresentacao = new Map(saldos.map(({ id, total }) => [id, milesimos(total)]));
    return { ...rota, itens: itens.map(({ apresentacaoId, apresentacao, unidade, ...movimentos }) => ({
      apresentacaoId, apresentacao, unidade, pendente: formatar(pendenteDeDespacho(movimentos), unidade),
      disponivel: formatar(porApresentacao.get(apresentacaoId) ?? 0n, unidade),
    })) };
  });
}
