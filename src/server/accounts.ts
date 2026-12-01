import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type { InferOutput } from 'valibot';
import { perfisIniciais } from '../contracts/acesso.js';
import type { Canal, Perfil } from '../contracts/acesso.js';
import type { Usuario, UsuarioComPerfis, alterarUsuarioSchema, historicoDeAtribuicoesSchema } from '../contracts/pilot.js';
import { checkPassword, hashPassword } from './password.js';

type Conta = InferOutput<typeof alterarUsuarioSchema>;
type LinhaUsuario = Usuario & { perfil: Perfil | null };
type Historico = InferOutput<typeof historicoDeAtribuicoesSchema>;
const colunasUsuario = 'u.id, u.nome, u.login';
const atribuicoes = `JOIN usuarios_perfis up ON up.usuario_id = u.id
  JOIN perfis p ON p.codigo = up.perfil_codigo`;
export const sessionDurationMs = 24 * 60 * 60 * 1000;

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function agruparUsuarios(linhas: LinhaUsuario[]): UsuarioComPerfis[] {
  const usuarios = new Map<number, UsuarioComPerfis>();
  for (const { perfil, ...conta } of linhas) {
    const usuario = usuarios.get(conta.id) ?? { ...conta, perfis: [] };
    if (perfil !== null) usuario.perfis.push(perfil);
    usuarios.set(conta.id, usuario);
  }
  return Array.from(usuarios.values());
}

export async function criarSessao(db: Pool, canal: Canal, login: string, senha: string): Promise<{
  usuario: UsuarioComPerfis; token: string;
} | null> {
  const [credencial] = await db.query<{ id: number; hash: string }[]>(
    'SELECT id, senha_hash AS hash FROM usuarios WHERE login = ?', [login],
  );
  const valida = await checkPassword(senha, credencial?.hash);
  if (!valida || !credencial) return null;

  const token = randomBytes(32).toString('base64url');
  const agora = Date.now();
  await db.query('DELETE FROM sessoes WHERE expira_em <= ?', [agora]);
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    // A edição da conta usa a mesma linha. Não abra uma sessão com credenciais ou acesso revogados.
    const [conta] = await conexao.query<Usuario[]>(
      `SELECT id, nome, login FROM usuarios WHERE id = ? AND login = ? AND BINARY senha_hash = ? FOR UPDATE`,
      [credencial.id, login, credencial.hash],
    );
    const perfis = conta ? await consultarAtribuicoes(conexao, conta.id, canal) : [];
    if (!conta || !perfis.length || (canal === 'app' && !perfis.includes('vendedor'))) {
      await conexao.rollback();
      return null;
    }
    await conexao.query('INSERT INTO sessoes (token_hash, usuario_id, canal, expira_em) VALUES (?, ?, ?, ?)',
      [digest(token), conta.id, canal, agora + sessionDurationMs]);
    await conexao.commit();
    return { usuario: { ...conta, perfis }, token };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

export async function consultarSessao(db: Pool, canal: Canal, token: string): Promise<UsuarioComPerfis | null> {
  const linhas = await db.query<LinhaUsuario[]>(
    `SELECT ${colunasUsuario}, p.codigo AS perfil FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     ${atribuicoes} WHERE s.token_hash = ? AND s.canal = ? AND p.canal = ? AND s.expira_em > ?
     ORDER BY p.codigo`,
    [digest(token), canal, canal, Date.now()],
  );
  return agruparUsuarios(linhas)[0] ?? null;
}

export async function encerrarSessao(db: Pool, canal: Canal, token: string): Promise<void> {
  await db.query('DELETE FROM sessoes WHERE token_hash = ? AND canal = ?', [digest(token), canal]);
}

export async function listarUsuarios(db: Pool): Promise<UsuarioComPerfis[]> {
  return agruparUsuarios(await db.query<LinhaUsuario[]>(`SELECT ${colunasUsuario}, up.perfil_codigo AS perfil
    FROM usuarios u LEFT JOIN usuarios_perfis up ON up.usuario_id = u.id
    ORDER BY u.nome, u.id, up.perfil_codigo`));
}

export async function consultarHistoricoDeAtribuicoes(db: Pool, id: number, antesDe?: number): Promise<Historico> {
  const limite = 20;
  const registros = await db.query<(Historico['alteracoes'][number] & { id: number })[]>(
    `SELECT id, autor_id AS autorId, autor, quando, perfil_codigo AS perfil, mudanca
     FROM historico_atribuicoes WHERE usuario_id = ? ${antesDe === undefined ? '' : 'AND id < ?'}
     ORDER BY id DESC LIMIT ${limite + 1}`, antesDe === undefined ? [id] : [id, antesDe],
  );
  return {
    alteracoes: registros.slice(0, limite).map(({ id: _, ...alteracao }) => alteracao),
    proximoAntesDe: registros.length > limite ? registros[limite - 1]?.id ?? null : null,
  };
}

async function consultarAtribuicoes(conexao: PoolConnection, id: number, canal?: Canal): Promise<Perfil[]> {
  const rows = await conexao.query<{ codigo: Perfil }[]>(
    `SELECT p.codigo FROM usuarios u ${atribuicoes} WHERE u.id = ?
     ${canal === undefined ? '' : 'AND p.canal = ?'} ORDER BY p.codigo`,
    canal === undefined ? [id] : [id, canal],
  );
  return rows.map(({ codigo }) => codigo);
}

async function autorDaAlteracao(conexao: PoolConnection, id: number): Promise<Usuario | undefined> {
  // Serializa a gestão de acessos. Quem foi revogado enquanto aguardava o bloqueio já não pode editar.
  await conexao.query("SELECT codigo FROM perfis WHERE codigo = 'administrador' FOR UPDATE");
  const [autor] = await conexao.query<Usuario[]>(
    `SELECT ${colunasUsuario} FROM usuarios u ${atribuicoes}
     WHERE u.id = ? AND p.codigo = 'administrador' AND p.canal = 'web'`, [id],
  );
  return autor;
}

async function gravarAtribuicoes(
  conexao: PoolConnection, id: number, atuais: Perfil[], novos: Perfil[], autor: Usuario, agora: Date,
): Promise<void> {
  const removidos = atuais.filter((perfil) => !novos.includes(perfil));
  const adicionados = novos.filter((perfil) => !atuais.includes(perfil));
  if (removidos.length) {
    await conexao.batch('DELETE FROM usuarios_perfis WHERE usuario_id = ? AND perfil_codigo = ?',
      removidos.map((perfil) => [id, perfil]));
  }
  if (adicionados.length) {
    await conexao.batch('INSERT INTO usuarios_perfis (usuario_id, perfil_codigo) VALUES (?, ?)',
      adicionados.map((perfil) => [id, perfil]));
  }
  const mudancas = [
    ...removidos.map((perfil) => [perfil, 'retirado']),
    ...adicionados.map((perfil) => [perfil, 'adicionado']),
  ];
  if (mudancas.length) {
    await conexao.batch(`INSERT INTO historico_atribuicoes (usuario_id, autor_id, autor, quando, perfil_codigo, mudanca)
      VALUES (?, ?, ?, ?, ?, ?)`, mudancas.map(([perfil, mudanca]) =>
      [id, autor.id, autor.nome, agora.toISOString(), perfil, mudanca]));
  }
}

export async function criarUsuario(
  db: Pool, administradorId: number, conta: Conta & { senha: string }, agora: () => Date,
): Promise<UsuarioComPerfis | null> {
  const { senha, ...usuario } = conta;
  const hash = await hashPassword(senha);
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const autor = await autorDaAlteracao(conexao, administradorId);
    if (!autor) {
      await conexao.rollback();
      return null;
    }
    const { insertId } = await conexao.query<{ insertId: bigint }>(
      'INSERT INTO usuarios (nome, login, senha_hash) VALUES (?, ?, ?)', [usuario.nome, usuario.login, hash],
    );
    const id = Number(insertId);
    await gravarAtribuicoes(conexao, id, [], usuario.perfis, autor, agora());
    await conexao.commit();
    return { ...usuario, id };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

type Alteracao = { success: true; data: UsuarioComPerfis }
  | { success: false; error: 'permissao' | 'perfilProprio' | 'naoEncontrado' };

export async function alterarUsuario(
  db: Pool, administradorId: number, id: number, conta: Conta, agora: () => Date,
): Promise<Alteracao> {
  const { senha, ...alteracoes } = conta;
  const novoHash = senha === undefined ? null : await hashPassword(senha);
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const autor = await autorDaAlteracao(conexao, administradorId);
    if (!autor) {
      await conexao.rollback();
      return { success: false, error: 'permissao' };
    }
    // O autor ainda é administrador sob o bloqueio. Proteger o próprio perfil também protege o último.
    if (id === autor.id && !alteracoes.perfis.includes('administrador')) {
      await conexao.rollback();
      return { success: false, error: 'perfilProprio' };
    }
    const [atual] = await conexao.query<{ id: number }[]>('SELECT id FROM usuarios WHERE id = ? FOR UPDATE', [id]);
    if (!atual) {
      await conexao.rollback();
      return { success: false, error: 'naoEncontrado' };
    }
    const perfisAtuais = await consultarAtribuicoes(conexao, id);
    await conexao.query(
      'UPDATE usuarios SET nome = ?, login = ?, senha_hash = COALESCE(?, senha_hash) WHERE id = ?',
      [alteracoes.nome, alteracoes.login, novoHash, id],
    );
    await gravarAtribuicoes(conexao, id, perfisAtuais, alteracoes.perfis, autor, agora());
    const [perfilAntigo] = perfisAtuais;
    const canalAntigo = perfilAntigo && perfisIniciais[perfilAntigo].canal;
    const mantemAcesso = canalAntigo === 'app' ? alteracoes.perfis.includes('vendedor')
      : alteracoes.perfis.some((perfil) => perfisIniciais[perfil].canal === 'web');
    if (novoHash !== null || !mantemAcesso) {
      await conexao.query('DELETE FROM sessoes WHERE usuario_id = ?', [id]);
    }
    await conexao.commit();
    return { success: true, data: { ...alteracoes, id } };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}
