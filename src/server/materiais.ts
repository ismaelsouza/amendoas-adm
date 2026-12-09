import { createHash } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type {
  ContagemMaterial, EntregarMateriais, Materiais, SolicitarMateriais, SolicitacoesMateriais,
} from '../contracts/materiais.js';
import type { Usuario } from '../contracts/pilot.js';
import { isDuplicate } from './db/errors.js';
import { transacao } from './perfis.js';
import { formatar, milesimos } from './quantities.js';
import { dataLocal } from './stock.js';

const semLote = { codigo: 'SEM-LOTE', validade: '9999-12-31' };
type Material = Materiais['materiais'][number];
type Unidade = Material['unidade'];
type Solicitacao = SolicitacoesMateriais['solicitacoes'][number];
type Entrega = Solicitacao['entregas'][number];
type Registro = { numero: number; assinatura: string; autorId: number };
export type RegistroMaterial = { numero: number; criado: boolean }
  | 'cadastro' | 'quantidade' | 'contado' | 'saldo' | 'conflito' | 'naoEncontrado';

export function assinaturaOperacao(dados: unknown): string {
  return createHash('sha256').update(JSON.stringify(dados)).digest('hex');
}

export function repeticao(gravado: Registro, usuario: Usuario, assinatura: string): RegistroMaterial {
  return gravado.autorId === usuario.id && gravado.assinatura === assinatura
    ? { numero: gravado.numero, criado: false } : 'conflito';
}

function quantidadeInteira(unidade: Unidade, quantidade: string): boolean {
  return unidade === 'kg' || milesimos(quantidade) % 1000n === 0n;
}

function etiqueta(codigo: string, validade: string): { codigo: string | null; validade: string | null } {
  return codigo === semLote.codigo && validade === semLote.validade ? { codigo: null, validade: null } : { codigo, validade };
}

async function somarProducao(conexao: PoolConnection, loteId: bigint | number, quantidade: string): Promise<void> {
  await conexao.query(`INSERT INTO saldos_materiais_producao (lote_id, saldo) VALUES (?, ?)
    ON DUPLICATE KEY UPDATE saldo = saldo + VALUES(saldo)`, [loteId, quantidade]);
}

type TabelaOperacao = 'contagens_materiais' | 'solicitacoes_materiais' | 'entregas_materiais';
async function buscarOperacao(db: Pool | PoolConnection, tabela: TabelaOperacao, id: string): Promise<Registro | undefined> {
  const [gravado] = await db.query<Registro[]>(
    `SELECT numero, conteudo_hash AS assinatura, usuario_id AS autorId FROM ${tabela} WHERE operacao_id = ?`, [id],
  );
  return gravado;
}

async function registrar(
  db: Pool, tabela: TabelaOperacao, id: string, usuario: Usuario, assinatura: string,
  executar: (conexao: PoolConnection) => Promise<RegistroMaterial>,
): Promise<RegistroMaterial> {
  try {
    return await transacao(db, async (conexao) => {
      const gravado = await buscarOperacao(conexao, tabela, id);
      return gravado ? repeticao(gravado, usuario, assinatura) : executar(conexao);
    });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const gravado = await buscarOperacao(db, tabela, id);
    if (!gravado) throw error;
    return repeticao(gravado, usuario, assinatura);
  }
}

export async function consultarMateriais(db: Pool, agora: Date): Promise<Materiais> {
  type Linha = Pick<Material, 'id' | 'produto' | 'apresentacao' | 'tipoMaterial' | 'unidade'> & {
    loteId: number | null; codigo: string; validade: string; deposito: string; producao: string;
    existiaNoDeposito: number; existiaNaProducao: number;
  };
  const hoje = dataLocal(agora);
  const linhas = await db.query<Linha[]>(`SELECT a.id, a.apresentacao, COALESCE(p.nome, a.apresentacao) AS produto,
    a.tipo_material AS tipoMaterial, a.unidade, l.id AS loteId, l.codigo,
    DATE_FORMAT(l.validade, '%Y-%m-%d') AS validade, l.saldo AS deposito, s.saldo AS producao,
    (l.id IS NOT NULL AND (s.lote_id IS NULL OR l.saldo > 0 OR cd.numero IS NOT NULL OR
      EXISTS(SELECT 1 FROM lotes_entrega_material e WHERE e.lote_id = l.id) OR
      EXISTS(SELECT 1 FROM itens_entrada_estoque e WHERE e.lote_id = l.id))) AS existiaNoDeposito,
    (s.lote_id IS NOT NULL) AS existiaNaProducao
    FROM apresentacoes a
    LEFT JOIN produtos_apresentacoes pa ON pa.apresentacao_id = a.id LEFT JOIN produtos p ON p.id = pa.produto_id
    LEFT JOIN lotes_estoque l ON l.apresentacao_id = a.id
    LEFT JOIN saldos_materiais_producao s ON s.lote_id = l.id
    LEFT JOIN contagens_materiais cd ON cd.material_id = a.id AND cd.local = 'deposito'
    WHERE a.tipo_material IS NOT NULL ORDER BY produto, a.apresentacao, a.id, l.validade, l.id`);
  const materiais = new Map<number, Material & { somas: { deposito: bigint; producao: bigint } }>();
  for (const { id, produto, apresentacao, tipoMaterial, unidade, loteId, codigo, validade, deposito, producao,
    existiaNoDeposito, existiaNaProducao } of linhas) {
    let item = materiais.get(id);
    if (!item) {
      item = {
        id, produto, apresentacao, tipoMaterial, unidade, lotes: [],
        disponivelDeposito: '', disponivelProducao: '', depositoInicializado: false, producaoInicializada: false,
        somas: { deposito: 0n, producao: 0n },
      };
      materiais.set(id, item);
    }
    item.depositoInicializado ||= Boolean(existiaNoDeposito);
    item.producaoInicializada ||= Boolean(existiaNaProducao);
    if (loteId === null) continue;
    const noDeposito = validade >= hoje ? milesimos(deposito) : 0n;
    const naProducao = validade >= hoje ? milesimos(producao ?? '0') : 0n;
    item.somas.deposito += noDeposito;
    item.somas.producao += naProducao;
    item.lotes.push({
      loteId, ...etiqueta(codigo, validade), deposito: formatar(noDeposito, unidade), producao: formatar(naProducao, unidade),
    });
  }
  return { materiais: Array.from(materiais.values(), ({ somas, ...item }) => ({
    ...item, disponivelDeposito: formatar(somas.deposito, item.unidade), disponivelProducao: formatar(somas.producao, item.unidade),
  })) };
}

export async function registrarContagem(
  db: Pool, usuario: Usuario, { operacaoId, materialId, local, lotes }: ContagemMaterial, agora: Date,
): Promise<RegistroMaterial> {
  const linhas = lotes.map(({ codigo, validade, quantidade }) => ({
    codigo: codigo ?? semLote.codigo, validade: validade ?? semLote.validade, quantidade,
  })).toSorted((a, b) => a.validade.localeCompare(b.validade) || a.codigo.localeCompare(b.codigo));
  const assinatura = assinaturaOperacao({ materialId, local, linhas });
  return registrar(db, 'contagens_materiais', operacaoId, usuario, assinatura, async (conexao) => {
    const [material] = await conexao.query<{ unidade: Unidade }[]>(
      'SELECT unidade FROM apresentacoes WHERE id = ? AND tipo_material IS NOT NULL FOR UPDATE', [materialId],
    );
    if (!material) return 'cadastro';
    if (lotes.some(({ quantidade, codigo, validade }) =>
      !quantidadeInteira(material.unidade, quantidade) || (material.unidade === 'kg' && !codigo) ||
      (codigo === semLote.codigo && validade === semLote.validade))) return 'quantidade';

    const [gravado] = await conexao.query<Registro[]>(`SELECT numero, conteudo_hash AS assinatura, usuario_id AS autorId
      FROM contagens_materiais WHERE operacao_id = ? FOR UPDATE`, [operacaoId]);
    if (gravado) return repeticao(gravado, usuario, assinatura);
    const [existente] = await conexao.query<{ numero: number }[]>(
      `SELECT numero FROM contagens_materiais WHERE material_id = ? AND local = ? FOR UPDATE`, [materialId, local],
    );
    if (existente) return 'contado';
    const [saldoAnterior] = await conexao.query<{ id: number }[]>(local === 'producao'
      ? `SELECT l.id FROM lotes_estoque l JOIN saldos_materiais_producao s ON s.lote_id = l.id
         WHERE l.apresentacao_id = ? LIMIT 1 FOR UPDATE`
      : `SELECT l.id FROM lotes_estoque l LEFT JOIN saldos_materiais_producao s ON s.lote_id = l.id
         WHERE l.apresentacao_id = ? AND (s.lote_id IS NULL OR l.saldo > 0 OR
           EXISTS(SELECT 1 FROM lotes_entrega_material e WHERE e.lote_id = l.id) OR
           EXISTS(SELECT 1 FROM itens_entrada_estoque e WHERE e.lote_id = l.id))
         LIMIT 1 FOR UPDATE`, [materialId]);
    if (saldoAnterior) return 'contado';
    const { insertId: numero } = await conexao.query<{ insertId: bigint }>(
      `INSERT INTO contagens_materiais (operacao_id, material_id, local, usuario_id, responsavel, quando, conteudo_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, [operacaoId, materialId, local, usuario.id, usuario.nome, agora.toISOString(), assinatura],
    );
    for (const { codigo, validade, quantidade } of linhas) {
      const { insertId: loteId } = await conexao.query<{ insertId: bigint }>(
        `INSERT INTO lotes_estoque (apresentacao_id, validade, codigo, saldo) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), saldo = saldo + VALUES(saldo)`,
        [materialId, validade, codigo, local === 'deposito' ? quantidade : '0'],
      );
      if (local === 'producao') await somarProducao(conexao, loteId, quantidade);
      await conexao.query('INSERT INTO lotes_contagem_material (contagem_numero, lote_id, quantidade) VALUES (?, ?, ?)',
        [numero, loteId, quantidade]);
    }
    return { numero: Number(numero), criado: true };
  });
}

export async function solicitarMateriais(
  db: Pool, usuario: Usuario, { operacaoId, itens }: SolicitarMateriais, agora: Date,
): Promise<RegistroMaterial> {
  const linhas = itens.toSorted((a, b) => a.materialId - b.materialId);
  const assinatura = assinaturaOperacao(linhas);
  return registrar(db, 'solicitacoes_materiais', operacaoId, usuario, assinatura, async (conexao) => {
    const materiais = await conexao.query<{ id: number; unidade: Unidade }[]>(
      `SELECT id, unidade FROM apresentacoes WHERE tipo_material IS NOT NULL AND id IN (${linhas.map(() => '?').join(', ')})`,
      linhas.map(({ materialId }) => materialId),
    );
    const unidades = new Map(materiais.map(({ id, unidade }) => [id, unidade]));
    for (const { materialId, quantidade } of linhas) {
      const unidade = unidades.get(materialId);
      if (!unidade) return 'cadastro';
      if (!quantidadeInteira(unidade, quantidade)) return 'quantidade';
    }
    const { insertId: numero } = await conexao.query<{ insertId: bigint }>(
      `INSERT INTO solicitacoes_materiais (operacao_id, usuario_id, responsavel, quando, conteudo_hash)
       VALUES (?, ?, ?, ?, ?)`, [operacaoId, usuario.id, usuario.nome, agora.toISOString(), assinatura],
    );
    await conexao.batch(`INSERT INTO itens_solicitacao_material (solicitacao_numero, material_id, pedida) VALUES (?, ?, ?)`,
      linhas.map(({ materialId, quantidade }) => [numero, materialId, quantidade]));
    return { numero: Number(numero), criado: true };
  });
}

export async function confirmarEntregaMateriais(
  db: Pool, usuario: Usuario, solicitacao: number, { operacaoId, lotes }: EntregarMateriais, agora: Date,
): Promise<RegistroMaterial> {
  const linhas = lotes.toSorted((a, b) => a.loteId - b.loteId);
  const assinatura = assinaturaOperacao({ solicitacao, linhas });
  return registrar(db, 'entregas_materiais', operacaoId, usuario, assinatura, async (conexao) => {
    const [pedido] = await conexao.query<{ numero: number }[]>(
      'SELECT numero FROM solicitacoes_materiais WHERE numero = ? FOR UPDATE', [solicitacao],
    );
    if (!pedido) return 'naoEncontrado';
    // A leitura com bloqueio enxerga a entrega que acabou enquanto esta confirmação aguardava.
    const [gravada] = await conexao.query<Registro[]>(`SELECT numero, conteudo_hash AS assinatura, usuario_id AS autorId
      FROM entregas_materiais WHERE operacao_id = ? FOR UPDATE`, [operacaoId]);
    if (gravada) return repeticao(gravada, usuario, assinatura);
    const itens = await conexao.query<{ materialId: number; pendente: string }[]>(
      `SELECT material_id AS materialId, pedida - entregue AS pendente FROM itens_solicitacao_material
       WHERE solicitacao_numero = ? FOR UPDATE`, [solicitacao],
    );
    await conexao.query(`SELECT id FROM apresentacoes WHERE id IN (${itens.map(() => '?').join(', ')}) ORDER BY id FOR UPDATE`,
      itens.map(({ materialId }) => materialId));
    const vigentes = await conexao.query<{ id: number; materialId: number; saldo: string; validade: string; unidade: Unidade }[]>(
      `SELECT l.id, l.apresentacao_id AS materialId, l.saldo, DATE_FORMAT(l.validade, '%Y-%m-%d') AS validade, a.unidade
       FROM lotes_estoque l JOIN apresentacoes a ON a.id = l.apresentacao_id
       WHERE l.id IN (${linhas.map(() => '?').join(', ')}) ORDER BY l.id FOR UPDATE`, linhas.map(({ loteId }) => loteId),
    );
    const pendentes = new Map(itens.map(({ materialId, pendente }) => [materialId, milesimos(pendente)]));
    const porLote = new Map(vigentes.map((lote) => [lote.id, lote]));
    const totais = new Map<number, { total: bigint; unidade: Unidade }>();
    const hoje = dataLocal(agora);
    for (const { loteId, quantidade } of linhas) {
      const lote = porLote.get(loteId);
      if (!lote || !pendentes.has(lote.materialId)) return 'cadastro';
      if (!quantidadeInteira(lote.unidade, quantidade)) return 'quantidade';
      const peso = milesimos(quantidade);
      if (lote.validade < hoje || peso > milesimos(lote.saldo)) return 'saldo';
      const total = peso + (totais.get(lote.materialId)?.total ?? 0n);
      if (total > (pendentes.get(lote.materialId) ?? 0n)) return 'saldo';
      totais.set(lote.materialId, { total, unidade: lote.unidade });
    }
    const { insertId: numero } = await conexao.query<{ insertId: bigint }>(
      `INSERT INTO entregas_materiais (solicitacao_numero, operacao_id, usuario_id, responsavel, quando, conteudo_hash)
       VALUES (?, ?, ?, ?, ?, ?)`, [solicitacao, operacaoId, usuario.id, usuario.nome, agora.toISOString(), assinatura],
    );
    for (const { loteId, quantidade } of linhas) {
      await conexao.query('UPDATE lotes_estoque SET saldo = saldo - ? WHERE id = ?', [quantidade, loteId]);
      await somarProducao(conexao, loteId, quantidade);
      await conexao.query('INSERT INTO lotes_entrega_material (entrega_numero, lote_id, quantidade) VALUES (?, ?, ?)',
        [numero, loteId, quantidade]);
    }
    for (const [materialId, { total, unidade }] of totais) {
      await conexao.query(`UPDATE itens_solicitacao_material SET entregue = entregue + ?
        WHERE solicitacao_numero = ? AND material_id = ?`, [formatar(total, unidade), solicitacao, materialId]);
    }
    return { numero: Number(numero), criado: true };
  });
}

export async function consultarSolicitacoes(db: Pool): Promise<SolicitacoesMateriais> {
  const conexao = await db.getConnection();
  try {
    await conexao.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conexao.query('START TRANSACTION READ ONLY');
    type Linha = Pick<Solicitacao, 'numero' | 'responsavel' | 'quando'> & Solicitacao['itens'][number];
    const linhas = await conexao.query<Linha[]>(`SELECT s.numero, s.responsavel, s.quando, a.id AS materialId,
      a.apresentacao, a.unidade, COALESCE(p.nome, a.apresentacao) AS produto, i.pedida, i.entregue,
      i.pedida - i.entregue AS pendente
      FROM solicitacoes_materiais s JOIN itens_solicitacao_material i ON i.solicitacao_numero = s.numero
      JOIN apresentacoes a ON a.id = i.material_id LEFT JOIN produtos_apresentacoes pa ON pa.apresentacao_id = a.id
      LEFT JOIN produtos p ON p.id = pa.produto_id ORDER BY s.numero DESC, i.material_id`);
    const entregas = await conexao.query<(Pick<Entrega, 'numero' | 'responsavel' | 'quando'> & {
      solicitacao: number; codigo: string; validade: string; unidade: Unidade; quantidade: string; loteId: number; materialId: number;
    })[]>(`SELECT e.solicitacao_numero AS solicitacao, e.numero, e.responsavel, e.quando, l.id AS loteId,
      l.apresentacao_id AS materialId, l.codigo, DATE_FORMAT(l.validade, '%Y-%m-%d') AS validade, a.unidade, i.quantidade
      FROM entregas_materiais e JOIN lotes_entrega_material i ON i.entrega_numero = e.numero
      JOIN lotes_estoque l ON l.id = i.lote_id JOIN apresentacoes a ON a.id = l.apresentacao_id ORDER BY e.numero, l.id`);
    await conexao.commit();
    const solicitacoes = new Map<number, Solicitacao>();
    for (const { numero, responsavel, quando, pedida, entregue, pendente, ...item } of linhas) {
      let solicitacao = solicitacoes.get(numero);
      if (!solicitacao) {
        solicitacao = { numero, responsavel, quando, itens: [], entregas: [] };
        solicitacoes.set(numero, solicitacao);
      }
      solicitacao.itens.push({
        ...item, pedida: formatar(milesimos(pedida), item.unidade),
        entregue: formatar(milesimos(entregue), item.unidade), pendente: formatar(milesimos(pendente), item.unidade),
      });
    }
    const porNumero = new Map<number, Entrega>();
    for (const { solicitacao, numero, responsavel, quando, loteId, materialId, codigo, validade, quantidade, unidade } of entregas) {
      let entrega = porNumero.get(numero);
      if (!entrega) {
        entrega = { numero, responsavel, quando, lotes: [] };
        porNumero.set(numero, entrega);
        solicitacoes.get(solicitacao)?.entregas.push(entrega);
      }
      entrega.lotes.push({ loteId, materialId, ...etiqueta(codigo, validade), quantidade: formatar(milesimos(quantidade), unidade) });
    }
    return { solicitacoes: Array.from(solicitacoes.values()) };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}
