import { createHash } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type { EditarProduto, NovoProduto, Produto } from '../contracts/catalogo.js';
import { salvarFoto } from './fotos-produto.js';
import type { FotoProduto } from './fotos-produto.js';
import { isDuplicate } from './orders.js';

type Apresentacao = Produto['apresentacoes'][number];
const camposApresentacao = 'a.id, a.apresentacao AS nome, a.unidade, a.preco_padrao_centavos AS precoPadraoCentavos';

function hash(dados: unknown): string {
  return createHash('sha256').update(JSON.stringify(dados)).digest('hex');
}

export async function listarProdutos(db: Pool): Promise<Produto[]> {
  type Linha = Apresentacao & { produtoId: number; nomeProduto: string; versao: number; fotoVersao: string | null };
  const linhas = await db.query<Linha[]>(`SELECT p.id AS produtoId, p.nome AS nomeProduto, p.versao, f.versao AS fotoVersao,
    ${camposApresentacao}
    FROM produtos p JOIN produtos_apresentacoes pa ON pa.produto_id = p.id
    JOIN apresentacoes a ON a.id = pa.apresentacao_id
    LEFT JOIN produtos_fotos f ON f.produto_id = p.id
    ORDER BY p.nome, p.id, a.id`);
  const produtos = new Map<number, Produto>();
  for (const { produtoId, nomeProduto, versao, fotoVersao, ...apresentacao } of linhas) {
    const atual = produtos.get(produtoId);
    if (atual) atual.apresentacoes.push(apresentacao);
    else produtos.set(produtoId, { id: produtoId, nome: nomeProduto, versao, fotoVersao, apresentacoes: [apresentacao] });
  }
  return Array.from(produtos.values());
}

async function acrescentarApresentacao(
  conexao: PoolConnection, produtoId: number, apresentacao: NovoProduto['apresentacao'],
): Promise<void> {
  const insercao = await conexao.query<{ insertId: bigint }>(
    'INSERT INTO apresentacoes (apresentacao, unidade, preco_padrao_centavos) VALUES (?, ?, ?)',
    [apresentacao.nome, apresentacao.unidade, apresentacao.precoPadraoCentavos],
  );
  await conexao.query('INSERT INTO produtos_apresentacoes (produto_id, apresentacao_id) VALUES (?, ?)',
    [produtoId, insercao.insertId]);
}

type Cadastro = { success: true; data: { id: number }; criado: boolean } | { success: false; error: 'conflito' };

export async function cadastrarProduto(db: Pool, cadastro: NovoProduto, foto?: FotoProduto): Promise<Cadastro> {
  const { cadastroId, nome, apresentacao } = cadastro;
  const cadastroHash = hash({ nome, apresentacao, ...(foto && { foto: foto.versao }) });
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const insercaoProduto = await conexao.query<{ insertId: bigint }>(
      'INSERT INTO produtos (nome, cadastro_id, cadastro_hash) VALUES (?, ?, ?)', [nome, cadastroId, cadastroHash],
    );
    const id = Number(insercaoProduto.insertId);
    await acrescentarApresentacao(conexao, id, apresentacao);
    if (foto) await salvarFoto(conexao, id, foto);
    await conexao.commit();
    return { success: true, criado: true, data: { id } };
  } catch (error) {
    await conexao.rollback();
    if (!isDuplicate(error)) throw error;
    const [gravado] = await conexao.query<{ id: number; hash: string }[]>(
      'SELECT id, cadastro_hash AS hash FROM produtos WHERE cadastro_id = ?', [cadastroId],
    );
    if (!gravado) throw error;
    if (gravado.hash !== cadastroHash) return { success: false, error: 'conflito' };
    return { success: true, criado: false, data: { id: gravado.id } };
  } finally {
    conexao.release();
  }
}

export async function editarProduto(
  db: Pool, id: number, edicao: EditarProduto,
): Promise<'salvo' | 'naoEncontrado' | 'desatualizado' | 'apresentacoesInvalidas'> {
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const [produto] = await conexao.query<{ versao: number }[]>('SELECT versao FROM produtos WHERE id = ? FOR UPDATE', [id]);
    if (!produto) {
      await conexao.rollback();
      return 'naoEncontrado';
    }
    if (edicao.versao !== produto.versao) {
      await conexao.rollback();
      return 'desatualizado';
    }
    const apresentacoes = await conexao.query<{ id: number }[]>(
      'SELECT apresentacao_id AS id FROM produtos_apresentacoes WHERE produto_id = ?', [id],
    );
    const ids = new Set(apresentacoes.map((item) => item.id));
    if (edicao.apresentacoes.some((item) => !ids.has(item.id))) {
      await conexao.rollback();
      return 'apresentacoesInvalidas';
    }
    await conexao.query('UPDATE produtos SET nome = ?, versao = versao + 1 WHERE id = ?', [edicao.nome, id]);
    for (const item of edicao.apresentacoes) {
      await conexao.query(
        `UPDATE apresentacoes SET apresentacao = COALESCE(?, apresentacao),
          preco_padrao_centavos = COALESCE(?, preco_padrao_centavos) WHERE id = ?`,
        [item.nome ?? null, item.precoPadraoCentavos ?? null, item.id],
      );
    }
    if (edicao.novaApresentacao) await acrescentarApresentacao(conexao, id, edicao.novaApresentacao);
    await conexao.commit();
    return 'salvo';
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}
