import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import type { InferOutput } from 'valibot';
import { parse } from 'valibot';
import { perfisSchema } from '../contracts/acesso.js';
import type { AcessoPerfil, Canal, Perfil } from '../contracts/acesso.js';
import type { Usuario, UsuarioComPerfis, alterarUsuarioSchema, historicoDeAtribuicoesSchema } from '../contracts/pilot.js';
import { checkPassword, hashPassword } from './password.js';
import { acessaCanal, acessoDaLinha, autorDaAlteracao, colunasPerfil, consultarAtribuicoes, invalidarSessoesSemAcesso } from './perfis.js';
import type { LinhaPerfil } from './perfis.js';

type Conta = InferOutput<typeof alterarUsuarioSchema>;
type LinhaUsuario = Usuario & { contaAtiva: number }
  & (LinhaPerfil | { codigo: null; nomePerfil: null; canal: null; permissoes: null; perfilAtivo: null });
type Historico = InferOutput<typeof historicoDeAtribuicoesSchema>;
const colunasUsuario = 'u.id, u.nome, u.login, u.ativo AS contaAtiva';
const atribuicoes = `JOIN usuarios_perfis up ON up.usuario_id = u.id AND up.ativo
  JOIN perfis p ON p.codigo = up.perfil_codigo`;
export const sessionDurationMs = 24 * 60 * 60 * 1000;

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function agruparUsuarios(linhas: LinhaUsuario[]): UsuarioComPerfis[] {
  const usuarios = new Map<number, UsuarioComPerfis>();
  for (const linha of linhas) {
    const { id, nome, login, codigo, contaAtiva } = linha;
    const usuario = usuarios.get(id) ?? { id, nome, login, ativo: Boolean(contaAtiva), perfis: [], acessos: [] };
    if (codigo !== null) {
      usuario.perfis.push(codigo);
      usuario.acessos.push(acessoDaLinha(linha));
    }
    usuarios.set(id, usuario);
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
      `SELECT id, nome, login FROM usuarios WHERE id = ? AND ativo AND login = ? AND BINARY senha_hash = ? FOR UPDATE`,
      [credencial.id, login, credencial.hash],
    );
    const acessos = conta ? (await consultarAtribuicoes(conexao, conta.id, canal)).filter(({ ativo }) => ativo) : [];
    if (!conta || !acessaCanal(acessos, canal)) {
      await conexao.rollback();
      return null;
    }
    await conexao.query('INSERT INTO sessoes (token_hash, usuario_id, canal, expira_em) VALUES (?, ?, ?, ?)',
      [digest(token), conta.id, canal, agora + sessionDurationMs]);
    await conexao.commit();
    return { usuario: { ...conta, ativo: true, perfis: acessos.map(({ codigo }) => codigo), acessos }, token };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

export async function consultarSessao(db: Pool, canal: Canal, token: string): Promise<UsuarioComPerfis | null> {
  const linhas = await db.query<LinhaUsuario[]>(
    `SELECT ${colunasUsuario}, ${colunasPerfil} FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     ${atribuicoes} WHERE s.token_hash = ? AND s.canal = ? AND p.canal = ? AND s.expira_em > ? AND u.ativo AND p.ativo
     ORDER BY p.codigo`,
    [digest(token), canal, canal, Date.now()],
  );
  const usuario = agruparUsuarios(linhas)[0];
  return usuario && acessaCanal(usuario.acessos, canal) ? usuario : null;
}

export async function encerrarSessao(db: Pool, canal: Canal, token: string): Promise<void> {
  await db.query('DELETE FROM sessoes WHERE token_hash = ? AND canal = ?', [digest(token), canal]);
}

export async function listarUsuarios(db: Pool): Promise<UsuarioComPerfis[]> {
  return agruparUsuarios(await db.query<LinhaUsuario[]>(`SELECT ${colunasUsuario}, ${colunasPerfil}
    FROM usuarios u LEFT JOIN usuarios_perfis up ON up.usuario_id = u.id AND up.ativo LEFT JOIN perfis p ON p.codigo = up.perfil_codigo
    ORDER BY u.nome, u.id, up.perfil_codigo`));
}

export async function consultarHistoricoDeAtribuicoes(db: Pool, id: number, antesDe?: number): Promise<Historico> {
  const limite = 20;
  const registros = await db.query<(Historico['alteracoes'][number] & { id: number })[]>(
    `SELECT id, autor_id AS autorId, autor, quando, perfil_codigo AS perfil, mudanca
     FROM historico_atribuicoes WHERE usuario_id = ? ${antesDe === undefined ? '' : 'AND id < ?'}
     ORDER BY id DESC LIMIT ${limite + 1}`, antesDe === undefined ? [id] : [id, antesDe],
  );
  const situacoes = antesDe === undefined ? await db.query<(Omit<Historico['situacoes'][number], 'perfis' | 'ativo'> & { perfis: string; ativo: number })[]>(
    `SELECT autor_id AS autorId, autor, quando, ativo, CAST(perfis AS CHAR) AS perfis FROM historico_situacoes_conta
     WHERE usuario_id = ? ORDER BY id DESC`, [id],
  ) : [];
  return {
    alteracoes: registros.slice(0, limite).map(({ id: _, ...alteracao }) => alteracao),
    situacoes: situacoes.map(({ perfis, ativo, ...situacao }) => ({
      ...situacao, ativo: Boolean(ativo), perfis: parse(perfisSchema, JSON.parse(perfis)),
    })),
    proximoAntesDe: registros.length > limite ? registros[limite - 1]?.id ?? null : null,
  };
}

async function validarPerfis(conexao: PoolConnection, codigos: Perfil[], atuais: Perfil[] = []): Promise<AcessoPerfil[] | null> {
  if (!codigos.length) return [];
  const marcadores = codigos.map(() => '?').join(', ');
  const linhas = await conexao.query<LinhaPerfil[]>(`SELECT ${colunasPerfil} FROM perfis p
    WHERE p.codigo IN (${marcadores}) ORDER BY p.codigo`, codigos);
  if (linhas.length !== codigos.length || linhas.some(({ codigo, perfilAtivo }) => !perfilAtivo && !atuais.includes(codigo))) return null;
  return linhas.map(acessoDaLinha);
}

export async function gravarAtribuicoes(
  conexao: PoolConnection, id: number, atuais: Perfil[], novos: Perfil[], autor: Usuario, agora: Date,
): Promise<void> {
  const removidos = atuais.filter((perfil) => !novos.includes(perfil));
  const adicionados = novos.filter((perfil) => !atuais.includes(perfil));
  if (removidos.length) {
    await conexao.batch('UPDATE usuarios_perfis SET ativo = FALSE WHERE usuario_id = ? AND perfil_codigo = ?',
      removidos.map((perfil) => [id, perfil]));
  }
  if (adicionados.length) {
    await conexao.batch(`INSERT INTO usuarios_perfis (usuario_id, perfil_codigo, ativo) VALUES (?, ?, TRUE)
      ON DUPLICATE KEY UPDATE ativo = TRUE`,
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

type Alteracao = { success: true; data: UsuarioComPerfis }
  | { success: false; error: 'permissao' | 'perfilProprio' | 'naoEncontrado' | 'perfisInvalidos' | 'contaInativa' };

export async function criarUsuario(
  db: Pool, administradorId: number, conta: Conta & { senha: string }, agora: () => Date,
): Promise<Alteracao> {
  const { senha, ...usuario } = conta;
  const hash = await hashPassword(senha);
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const autor = await autorDaAlteracao(conexao, administradorId);
    if (!autor) {
      await conexao.rollback();
      return { success: false, error: 'permissao' };
    }
    const acessos = await validarPerfis(conexao, usuario.perfis);
    if (!acessos) {
      await conexao.rollback();
      return { success: false, error: 'perfisInvalidos' };
    }
    const { insertId } = await conexao.query<{ insertId: bigint }>(
      'INSERT INTO usuarios (nome, login, senha_hash) VALUES (?, ?, ?)', [usuario.nome, usuario.login, hash],
    );
    const id = Number(insertId);
    await gravarAtribuicoes(conexao, id, [], usuario.perfis, autor, agora());
    await conexao.commit();
    return { success: true, data: { ...usuario, id, acessos, ativo: true } };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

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
    const [atual] = await conexao.query<{ ativo: number }[]>('SELECT ativo FROM usuarios WHERE id = ? FOR UPDATE', [id]);
    if (!atual) {
      await conexao.rollback();
      return { success: false, error: 'naoEncontrado' };
    }
    if (!atual.ativo) {
      await conexao.rollback();
      return { success: false, error: 'contaInativa' };
    }
    const perfisAtuais = (await consultarAtribuicoes(conexao, id)).map(({ codigo }) => codigo);
    const acessos = await validarPerfis(conexao, alteracoes.perfis, perfisAtuais);
    if (!acessos) {
      await conexao.rollback();
      return { success: false, error: 'perfisInvalidos' };
    }
    await conexao.query(
      'UPDATE usuarios SET nome = ?, login = ?, senha_hash = COALESCE(?, senha_hash) WHERE id = ?',
      [alteracoes.nome, alteracoes.login, novoHash, id],
    );
    await gravarAtribuicoes(conexao, id, perfisAtuais, alteracoes.perfis, autor, agora());
    if (novoHash !== null) {
      await conexao.query('DELETE FROM sessoes WHERE usuario_id = ?', [id]);
    } else {
      await invalidarSessoesSemAcesso(conexao, id);
    }
    await conexao.commit();
    return { success: true, data: { ...alteracoes, id, acessos, ativo: true } };
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}
