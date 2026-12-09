import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type {
  ConferirEntradaFracionamento, DestinosFracionamento, Fracionamentos, LancarFracionamento, PedirSugestao, SugestaoFracionamento,
} from '../contracts/fracionamento.js';
import type { Usuario } from '../contracts/pilot.js';
import { assinaturaOperacao, repeticao } from './materiais.js';
import type { RegistroMaterial } from './materiais.js';
import { isDuplicate } from './db/errors.js';
import { transacao } from './perfis.js';
import { formatar, milesimos } from './quantities.js';
import { dataLocal, gravarEntrada } from './stock.js';

type Fracionamento = Fracionamentos['fracionamentos'][number];
type Grupo = Fracionamento['grupos'][number];
type Apresentacao = { id: number; apresentacao: string; unidade: 'pacote' | 'caixa' };
type Origem = { loteId: number; materialId: number; codigo: string; validade: string; saldo: string };
type Reenvio = { numero: number; autorId: number; assinatura: string };
export type ResultadoFracionamento = RegistroMaterial | 'peso' | 'estado' | 'vencido';

export async function listarDestinosFracionamento(db: Pool): Promise<DestinosFracionamento> {
  const apresentacoes = await db.query<DestinosFracionamento['apresentacoes']>(`SELECT a.id, a.apresentacao, a.unidade,
    COALESCE(p.nome, a.apresentacao) AS produto FROM apresentacoes a
    LEFT JOIN produtos_apresentacoes pa ON pa.apresentacao_id = a.id LEFT JOIN produtos p ON p.id = pa.produto_id
    WHERE NOT a.uso_interno AND a.unidade IN ('pacote', 'caixa') ORDER BY produto, a.apresentacao, a.id`);
  return { apresentacoes };
}

export async function sugerirFracionamento(
  db: Pool, { materialId, pesoUnitario, quantidade }: PedirSugestao, agora: Date,
): Promise<SugestaoFracionamento> {
  const origens = await db.query<Origem[]>(`SELECT l.id AS loteId, l.apresentacao_id AS materialId, l.codigo,
    DATE_FORMAT(l.validade, '%Y-%m-%d') AS validade, s.saldo FROM lotes_estoque l
    JOIN saldos_materiais_producao s ON s.lote_id = l.id JOIN apresentacoes a ON a.id = l.apresentacao_id
    WHERE a.id = ? AND a.tipo_material = 'materia_prima' AND a.unidade = 'kg' AND l.validade >= ? AND s.saldo > 0
    ORDER BY l.validade, l.id`, [materialId, dataLocal(agora)]);
  let faltam = BigInt(quantidade);
  const peso = milesimos(pesoUnitario);
  const lotes: SugestaoFracionamento['lotes'] = [];
  for (const origem of origens) {
    if (faltam === 0n) break;
    const cabem = milesimos(origem.saldo) / peso;
    const unidades = cabem < faltam ? cabem : faltam;
    if (unidades === 0n) continue;
    lotes.push({ loteId: origem.loteId, codigo: origem.codigo, validade: origem.validade,
      quantidade: String(unidades), peso: formatar(unidades * peso, 'kg') });
    faltam -= unidades;
  }
  return { lotes, faltam: String(faltam) };
}

async function buscarLancamento(db: Pool | PoolConnection, id: string): Promise<Reenvio | undefined> {
  const [registro] = await db.query<Reenvio[]>(`SELECT numero, usuario_id AS autorId, conteudo_hash AS assinatura
    FROM fracionamentos WHERE operacao_id = ?`, [id]);
  return registro;
}

export async function lancarFracionamento(
  db: Pool, autor: Usuario, { operacaoId, apresentacaoId, pesoUnitario, grupos }: LancarFracionamento, agora: Date,
): Promise<ResultadoFracionamento> {
  const linhas = grupos.toSorted((a, b) => a.loteId - b.loteId || a.validade.localeCompare(b.validade));
  const assinatura = assinaturaOperacao({ apresentacaoId, pesoUnitario, linhas });
  try {
    return await transacao(db, async (conexao) => {
      const gravado = await buscarLancamento(conexao, operacaoId);
      if (gravado) return repeticao(gravado, autor, assinatura);
      const peso = milesimos(pesoUnitario);
      if (linhas.some((grupo) => milesimos(grupo.peso) !== BigInt(grupo.quantidade) * peso + milesimos(grupo.perda ?? '0'))) {
        return 'peso';
      }

      const lotesIds = Array.from(new Set(linhas.map(({ loteId }) => loteId)));
      const marcadores = lotesIds.map(() => '?').join(', ');
      const materias = await conexao.query<{ materialId: number }[]>(`SELECT DISTINCT apresentacao_id AS materialId
        FROM lotes_estoque WHERE id IN (${marcadores})`, lotesIds);
      if (materias.length !== 1) return 'cadastro';
      const materialId = materias[0]?.materialId;
      const apresentacoes = await conexao.query<{ id: number; unidade: string; tipo: string | null; interno: number }[]>(
        `SELECT id, unidade, tipo_material AS tipo, uso_interno AS interno FROM apresentacoes
         WHERE id IN (?, ?) ORDER BY id FOR UPDATE`, [apresentacaoId, materialId],
      );
      const destino = apresentacoes.find(({ id }) => id === apresentacaoId);
      const insumo = apresentacoes.find(({ id }) => id === materialId);
      if (!destino || destino.interno || (destino.unidade !== 'pacote' && destino.unidade !== 'caixa')
        || insumo?.unidade !== 'kg' || insumo.tipo !== 'materia_prima') return 'cadastro';

      const [reenvio] = await conexao.query<Reenvio[]>(`SELECT numero, usuario_id AS autorId, conteudo_hash AS assinatura
        FROM fracionamentos WHERE operacao_id = ? FOR UPDATE`, [operacaoId]);
      if (reenvio) return repeticao(reenvio, autor, assinatura);
      const origens = await conexao.query<Origem[]>(`SELECT l.id AS loteId, l.apresentacao_id AS materialId, l.codigo,
        DATE_FORMAT(l.validade, '%Y-%m-%d') AS validade, s.saldo FROM lotes_estoque l
        JOIN saldos_materiais_producao s ON s.lote_id = l.id WHERE l.id IN (${marcadores})
        ORDER BY l.id FOR UPDATE`, lotesIds);
      if (origens.length !== lotesIds.length) return 'cadastro';
      const porLote = new Map(origens.map((origem) => [origem.loteId, origem]));
      const consumo = new Map<number, bigint>();
      const hoje = dataLocal(agora);
      for (const grupo of linhas) {
        const origem = porLote.get(grupo.loteId);
        if (!origem) return 'cadastro';
        const total = (consumo.get(grupo.loteId) ?? 0n) + milesimos(grupo.peso);
        if (origem.validade < hoje || total > milesimos(origem.saldo)) return 'saldo';
        consumo.set(grupo.loteId, total);
      }
      const { insertId } = await conexao.query<{ insertId: bigint }>(`INSERT INTO fracionamentos
        (operacao_id, conteudo_hash, apresentacao_id, peso_unitario, usuario_id, responsavel, lancado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [operacaoId, assinatura, apresentacaoId, pesoUnitario, autor.id, autor.nome, agora.toISOString()]);
      for (const [loteId, total] of consumo) {
        await conexao.query('UPDATE saldos_materiais_producao SET saldo = saldo - ? WHERE lote_id = ?', [formatar(total, 'kg'), loteId]);
      }
      await conexao.batch(`INSERT INTO grupos_fracionamento
        (fracionamento_numero, origem_lote_id, codigo, validade, quantidade, peso, perda, motivo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      linhas.map((grupo) => [insertId, grupo.loteId, porLote.get(grupo.loteId)?.codigo, grupo.validade,
        grupo.quantidade, grupo.peso, grupo.perda ?? '0', grupo.motivo ?? null]));
      return { numero: Number(insertId), criado: true };
    });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const gravado = await buscarLancamento(db, operacaoId);
    if (!gravado) throw error;
    return repeticao(gravado, autor, assinatura);
  }
}

export async function encaminharFracionamento(db: Pool, numero: number, autor: Usuario, agora: Date): Promise<ResultadoFracionamento> {
  return transacao(db, async (conexao) => {
    const [lote] = await conexao.query<{ encaminhado: string | null }[]>(
      'SELECT encaminhado_em AS encaminhado FROM fracionamentos WHERE numero = ? FOR UPDATE', [numero],
    );
    if (!lote) return 'naoEncontrado';
    if (!lote.encaminhado) await conexao.query(`UPDATE fracionamentos SET encaminhado_por = ?,
      responsavel_encaminhamento = ?, encaminhado_em = ? WHERE numero = ?`, [autor.id, autor.nome, agora.toISOString(), numero]);
    return { numero, criado: false };
  });
}

export async function conferirFracionamento(
  db: Pool, numero: number, autor: Usuario, dados: ConferirEntradaFracionamento, agora: Date,
): Promise<ResultadoFracionamento> {
  const conferencia = assinaturaOperacao(dados.grupos.toSorted((a, b) => a.id - b.id));
  return transacao(db, async (conexao) => {
    const [lote] = await conexao.query<{ apresentacaoId: number; encaminhado: string | null; conferencia: string | null }[]>(
      `SELECT apresentacao_id AS apresentacaoId, encaminhado_em AS encaminhado, conferencia_hash AS conferencia
       FROM fracionamentos WHERE numero = ? FOR UPDATE`, [numero],
    );
    if (!lote) return 'naoEncontrado';
    if (lote.conferencia) return lote.conferencia === conferencia ? { numero, criado: false } : 'conflito';
    if (!lote.encaminhado) return 'estado';
    const [produto] = await conexao.query<Apresentacao[]>(
      'SELECT id, apresentacao, unidade FROM apresentacoes WHERE id = ? FOR UPDATE', [lote.apresentacaoId],
    );
    if (!produto) return 'cadastro';
    const grupos = await conexao.query<{
      id: number; origemLoteId: number; codigo: string; validade: string; quantidade: number;
    }[]>(`SELECT id, origem_lote_id AS origemLoteId, codigo, DATE_FORMAT(validade, '%Y-%m-%d') AS validade, quantidade
      FROM grupos_fracionamento WHERE fracionamento_numero = ? ORDER BY validade, codigo, origem_lote_id`, [numero]);
    const informadas = new Map(dados.grupos.map(({ id, apta }) => [id, Number(apta)]));
    if (informadas.size !== grupos.length) return 'quantidade';
    const hoje = dataLocal(agora);
    const aptos: { id: number; origemLoteId: number; codigo: string; validade: string; quantidade: string }[] = [];
    for (const grupo of grupos) {
      const quantidade = informadas.get(grupo.id);
      if (quantidade === undefined || quantidade > grupo.quantidade) return 'quantidade';
      if (quantidade === 0) continue;
      if (grupo.validade < hoje) return 'vencido';
      aptos.push({ ...grupo, quantidade: String(quantidade) });
    }
    const entrada = aptos.length > 0
      ? await gravarEntrada(conexao, produto, autor, randomUUID(), aptos, agora, conferencia)
      : null;
    const lotes = new Map(aptos.map(({ id }, indice) => [id, entrada?.lotes[indice]]));
    await conexao.batch('UPDATE grupos_fracionamento SET apta = ?, produto_lote_id = ? WHERE id = ?',
      dados.grupos.map(({ id, apta }) => [apta, lotes.get(id) ?? null, id]));
    await conexao.query(`UPDATE fracionamentos SET conferido_por = ?, responsavel_conferencia = ?, conferido_em = ?,
      conferencia_hash = ?, entrada_numero = ? WHERE numero = ?`,
    [autor.id, autor.nome, agora.toISOString(), conferencia, entrada?.numero ?? null, numero]);
    return { numero, criado: false };
  });
}

export async function consultarFracionamentos(db: Pool): Promise<Fracionamentos> {
  type Linha = Pick<Fracionamento, 'numero' | 'apresentacaoId' | 'produto' | 'apresentacao' | 'unidade' | 'pesoUnitario' | 'entradaNumero'>
    & Omit<Grupo, 'id' | 'quantidade' | 'apta'> & {
      grupoId: number; quantidade: number; apta: number | null; lancadoPor: string; lancadoEm: string;
      encaminhadoPor: string | null; encaminhadoEm: string | null; conferidoPor: string | null; conferidoEm: string | null;
    };
  const linhas = await db.query<Linha[]>(`SELECT f.numero, a.id AS apresentacaoId, a.apresentacao, a.unidade,
    COALESCE(p.nome, a.apresentacao) AS produto, f.peso_unitario AS pesoUnitario, f.entrada_numero AS entradaNumero,
    f.responsavel AS lancadoPor, f.lancado_em AS lancadoEm,
    f.responsavel_encaminhamento AS encaminhadoPor, f.encaminhado_em AS encaminhadoEm,
    f.responsavel_conferencia AS conferidoPor, f.conferido_em AS conferidoEm,
    g.id AS grupoId, g.origem_lote_id AS loteId, g.codigo, DATE_FORMAT(l.validade, '%Y-%m-%d') AS validadeOrigem,
    DATE_FORMAT(g.validade, '%Y-%m-%d') AS validade, g.quantidade, g.peso, g.perda, g.motivo, g.apta
    FROM fracionamentos f JOIN grupos_fracionamento g ON g.fracionamento_numero = f.numero
    JOIN lotes_estoque l ON l.id = g.origem_lote_id JOIN apresentacoes a ON a.id = f.apresentacao_id
    LEFT JOIN produtos_apresentacoes pa ON pa.apresentacao_id = a.id LEFT JOIN produtos p ON p.id = pa.produto_id
    ORDER BY f.numero DESC, g.id`);
  const fracionamentos = new Map<number, Fracionamento>();
  for (const { numero, apresentacaoId, produto, apresentacao, unidade, pesoUnitario, entradaNumero, lancadoPor, lancadoEm,
    encaminhadoPor, encaminhadoEm, conferidoPor, conferidoEm, grupoId, quantidade, apta, ...grupo } of linhas) {
    let item = fracionamentos.get(numero);
    if (!item) {
      item = {
        numero, apresentacaoId, produto, apresentacao, unidade, pesoUnitario, entradaNumero, grupos: [],
        estado: conferidoEm ? 'conferido' : encaminhadoEm ? 'encaminhado' : 'lancado',
        lancamento: { responsavel: lancadoPor, quando: lancadoEm },
        encaminhamento: encaminhadoPor !== null && encaminhadoEm ? { responsavel: encaminhadoPor, quando: encaminhadoEm } : null,
        conferencia: conferidoPor !== null && conferidoEm ? { responsavel: conferidoPor, quando: conferidoEm } : null,
      };
      fracionamentos.set(numero, item);
    }
    item.grupos.push({ ...grupo, id: grupoId, quantidade: String(quantidade), apta: apta === null ? null : String(apta) });
  }
  return { fracionamentos: Array.from(fracionamentos.values()) };
}
