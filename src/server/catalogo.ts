import { createHash } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import { minimoCompativel } from '../contracts/catalogo.js';
import type { CatalogoProdutos, ConsultaProdutos, EditarProduto, NovoProduto, Produto } from '../contracts/catalogo.js';
import { salvarFoto } from './fotos-produto.js';
import type { FotoProduto } from './fotos-produto.js';
import { isDuplicate } from './db/errors.js';
import { formatar, milesimos } from './quantities.js';

type Apresentacao = Produto['apresentacoes'][number];
const camposApresentacao = `a.id, a.apresentacao AS nome, a.unidade,
  a.preco_padrao_centavos AS precoPadraoCentavos, a.estoque_minimo AS estoqueMinimo,
  a.tipo_material AS tipoMaterial, a.uso_interno AS usoInterno`;
const produtosPorPagina = 12;
const ordemProdutos = 'p.nome COLLATE utf8mb4_unicode_ci, p.id';

function hash(dados: unknown): string {
  return createHash('sha256').update(JSON.stringify(dados)).digest('hex');
}

export async function listarProdutos(db: Pool, consulta: ConsultaProdutos): Promise<CatalogoProdutos> {
  type Linha = Omit<Apresentacao, 'tipoMaterial' | 'usoInterno'> & {
    produtoId: number; nomeProduto: string; versao: number; fotoVersao: string | null;
    tipoMaterial: NonNullable<Apresentacao['tipoMaterial']> | null; usoInterno: number;
  };
  const termo = consulta.busca.normalize('NFD').replace(/\p{M}+/gu, '');
  const padrao = `%${termo.replace(/[!%_]/g, '!$&')}%`;
  const marcas = '\\p{M}+';
  const filtro = `FROM produtos p WHERE EXISTS (
    SELECT 1 FROM produtos_apresentacoes pa WHERE pa.produto_id = p.id
  ) ${consulta.busca ? `AND (
    REGEXP_REPLACE(p.nome, ?, '') COLLATE utf8mb4_unicode_ci LIKE ? ESCAPE '!'
    OR EXISTS (
      SELECT 1 FROM produtos_apresentacoes pa JOIN apresentacoes a ON a.id = pa.apresentacao_id
      WHERE pa.produto_id = p.id AND REGEXP_REPLACE(a.apresentacao, ?, '') COLLATE utf8mb4_unicode_ci LIKE ? ESCAPE '!'
    )
  )` : ''}`;
  const parametros = consulta.busca ? [marcas, padrao, marcas, padrao] : [];
  const conexao = await db.getConnection();
  try {
    // A contagem e a página precisam enxergar o mesmo catálogo durante uma edição concorrente.
    await conexao.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conexao.query('START TRANSACTION READ ONLY');
    const [contagem] = await conexao.query<[{ total: bigint }]>(`SELECT COUNT(*) AS total ${filtro}`, parametros);
    const total = Number(contagem.total);
    const totalPaginas = Math.max(1, Math.ceil(total / produtosPorPagina));
    const pagina = Math.min(consulta.pagina, totalPaginas);
    const linhas = await conexao.query<Linha[]>(`SELECT p.id AS produtoId, p.nome AS nomeProduto, p.versao, f.versao AS fotoVersao,
      ${camposApresentacao}
      FROM (SELECT p.id ${filtro} ORDER BY ${ordemProdutos} LIMIT ? OFFSET ?) selecionados
      JOIN produtos p ON p.id = selecionados.id
      JOIN produtos_apresentacoes pa ON pa.produto_id = p.id
      JOIN apresentacoes a ON a.id = pa.apresentacao_id
      LEFT JOIN produtos_fotos f ON f.produto_id = p.id
      ORDER BY ${ordemProdutos}, a.id`, [...parametros, produtosPorPagina, (pagina - 1) * produtosPorPagina]);
    await conexao.commit();
    const produtos = new Map<number, Produto>();
    for (const { produtoId, nomeProduto, versao, fotoVersao, tipoMaterial, usoInterno, ...dados } of linhas) {
      const apresentacao: Apresentacao = {
        ...dados, estoqueMinimo: formatar(milesimos(dados.estoqueMinimo), dados.unidade),
        ...(tipoMaterial && { tipoMaterial }), ...(usoInterno && { usoInterno: true }),
      };
      const atual = produtos.get(produtoId);
      if (atual) atual.apresentacoes.push(apresentacao);
      else produtos.set(produtoId, { id: produtoId, nome: nomeProduto, versao, fotoVersao, apresentacoes: [apresentacao] });
    }
    return { produtos: Array.from(produtos.values()), total, pagina, totalPaginas };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

async function acrescentarApresentacao(
  conexao: PoolConnection, produtoId: number, apresentacao: NovoProduto['apresentacao'],
): Promise<void> {
  const insercao = await conexao.query<{ insertId: bigint }>(
    `INSERT INTO apresentacoes (apresentacao, unidade, preco_padrao_centavos, estoque_minimo, tipo_material, uso_interno)
      VALUES (?, ?, ?, ?, ?, ?)`,
    [apresentacao.nome, apresentacao.unidade, apresentacao.precoPadraoCentavos, apresentacao.estoqueMinimo ?? '0',
      apresentacao.tipoMaterial ?? null, apresentacao.usoInterno ?? false],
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
): Promise<'salvo' | 'naoEncontrado' | 'desatualizado' | 'apresentacoesInvalidas' | 'minimoInvalido' | 'materialInvalido'> {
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
    const apresentacoes = await conexao.query<Pick<Apresentacao, 'id' | 'unidade' | 'tipoMaterial'>[]>(
      `SELECT a.id, a.unidade, a.tipo_material AS tipoMaterial FROM produtos_apresentacoes pa
       JOIN apresentacoes a ON a.id = pa.apresentacao_id WHERE pa.produto_id = ?`, [id],
    );
    const atuais = new Map(apresentacoes.map((item) => [item.id, item]));
    for (const item of edicao.apresentacoes) {
      const atual = atuais.get(item.id);
      if (!atual || !minimoCompativel(item.estoqueMinimo, atual.unidade)) {
        await conexao.rollback();
        return atual ? 'minimoInvalido' : 'apresentacoesInvalidas';
      }
      if ((item.usoInterno === true && !(item.tipoMaterial ?? atual.tipoMaterial))
        || (item.usoInterno === false && atual.unidade === 'unidade')) {
        await conexao.rollback();
        return 'materialInvalido';
      }
    }
    await conexao.query('UPDATE produtos SET nome = ?, versao = versao + 1 WHERE id = ?', [edicao.nome, id]);
    for (const item of edicao.apresentacoes) {
      await conexao.query(
        `UPDATE apresentacoes SET apresentacao = COALESCE(?, apresentacao),
           preco_padrao_centavos = COALESCE(?, preco_padrao_centavos),
           estoque_minimo = COALESCE(?, estoque_minimo), tipo_material = COALESCE(?, tipo_material),
           uso_interno = COALESCE(?, uso_interno) WHERE id = ?`,
        [item.nome ?? null, item.precoPadraoCentavos ?? null, item.estoqueMinimo ?? null, item.tipoMaterial ?? null,
          item.usoInterno ?? null, item.id],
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
