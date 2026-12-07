import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import * as v from 'valibot';
import { acessoInicial, acessoPerfilSchema, permissoesEditaveis, permissoesReservadas } from '../contracts/acesso.js';
import type { AcessoPerfil, Canal } from '../contracts/acesso.js';
import { historicoPerfilSchema } from '../contracts/perfis.js';
import type { editarPerfilSchema } from '../contracts/perfis.js';
import type { Usuario } from '../contracts/pilot.js';

type DadosPerfil = v.InferOutput<typeof editarPerfilSchema>;
type Historico = v.InferOutput<typeof historicoPerfilSchema>;
export type LinhaPerfil = { codigo: string; nomePerfil: string | null; canal: Canal; permissoes: string | null; perfilAtivo: number };
export const colunasPerfil = 'p.codigo, p.nome AS nomePerfil, p.canal, CAST(p.permissoes AS CHAR) AS permissoes, p.ativo AS perfilAtivo';

export function acessoDaLinha({ codigo, nomePerfil, canal, permissoes, perfilAtivo }: LinhaPerfil): AcessoPerfil {
  const inicial = acessoInicial(codigo);
  return v.parse(acessoPerfilSchema, {
    codigo, nome: nomePerfil ?? inicial?.nome ?? codigo, canal, ativo: Boolean(perfilAtivo),
    permissoes: permissoes === null || codigo === 'administrador' ? inicial?.permissoes ?? [] : JSON.parse(permissoes),
  });
}

export async function listarPerfis(db: Pool | PoolConnection): Promise<AcessoPerfil[]> {
  const linhas = await db.query<LinhaPerfil[]>(`SELECT ${colunasPerfil} FROM perfis p ORDER BY p.canal DESC, p.codigo`);
  return linhas.map(acessoDaLinha);
}

export async function bloquearGestaoDeAcessos(conexao: PoolConnection): Promise<void> {
  await conexao.query("SELECT codigo FROM perfis WHERE codigo = 'administrador' FOR UPDATE");
}

export async function autorDaAlteracao(conexao: PoolConnection, id: number): Promise<Usuario | undefined> {
  // Quem perdeu a gestão enquanto aguardava o bloqueio já não pode alterar acessos.
  await bloquearGestaoDeAcessos(conexao);
  const [autor] = await conexao.query<Usuario[]>(
    `SELECT u.id, u.nome, u.login FROM usuarios u JOIN usuarios_perfis up ON up.usuario_id = u.id
     WHERE u.id = ? AND u.ativo AND up.ativo AND up.perfil_codigo = 'administrador'`, [id],
  );
  return autor;
}

export async function transacao<T>(db: Pool, executar: (conexao: PoolConnection) => Promise<T>): Promise<T> {
  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    const resultado = await executar(conexao);
    await conexao.commit();
    return resultado;
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}

type Resultado = { success: true; data: AcessoPerfil }
  | { success: false; error: 'permissao' | 'protegido' | 'invalido' | 'naoEncontrado' };

export async function salvarPerfil(
  db: Pool, autorId: number, alvo: { codigo: string } | { canal: Canal }, dados: DadosPerfil, agora: () => Date,
): Promise<Resultado> {
  return transacao(db, async (conexao) => {
    const autor = await autorDaAlteracao(conexao, autorId);
    if (!autor) return { success: false, error: 'permissao' };
    const codigo = 'codigo' in alvo ? alvo.codigo : randomUUID();
    if (codigo === 'administrador') return { success: false, error: 'protegido' };
    const antes = 'codigo' in alvo ? await consultarPerfil(conexao, codigo) : null;
    if ('codigo' in alvo && !antes) return { success: false, error: 'naoEncontrado' };
    const canal = antes?.canal ?? ('canal' in alvo ? alvo.canal : null);
    if (!canal) return { success: false, error: 'naoEncontrado' };
    const editaveis = permissoesEditaveis(canal, codigo);
    if (dados.permissoes.some((regra) => !editaveis.some(({ acao, escopo }) =>
      acao === regra.acao && escopo === regra.escopo))) return { success: false, error: 'invalido' };
    const permissoes = [...dados.permissoes, ...permissoesReservadas(codigo)].sort((a, b) => a.acao.localeCompare(b.acao));
    const depois = { codigo, nome: dados.nome, canal, permissoes, ativo: antes?.ativo ?? true };
    if (antes) {
      const contas = await contasDoPerfil(conexao, codigo);
      await bloquearContas(conexao, contas.map(({ id }) => id));
      await conexao.query('UPDATE perfis SET nome = ?, permissoes = ? WHERE codigo = ?',
        [depois.nome, JSON.stringify(permissoes), codigo]);
      for (const conta of contas) await invalidarSessoesSemAcesso(conexao, conta.id);
    } else {
      await conexao.query('INSERT INTO perfis (codigo, canal, nome, permissoes) VALUES (?, ?, ?, ?)',
        [codigo, canal, depois.nome, JSON.stringify(permissoes)]);
    }
    await gravarHistoricoPerfil(conexao, autor, agora(), antes ? 'editado' : 'criado', antes, depois);
    return { success: true, data: depois };
  });
}

export async function consultarPerfil(db: Pool | PoolConnection, codigo: string): Promise<AcessoPerfil | null> {
  const [linha] = await db.query<LinhaPerfil[]>(`SELECT ${colunasPerfil} FROM perfis p WHERE p.codigo = ?`, [codigo]);
  return linha ? acessoDaLinha(linha) : null;
}

export async function gravarHistoricoPerfil(
  conexao: PoolConnection, autor: Usuario, agora: Date, tipo: Historico['alteracoes'][number]['tipo'],
  antes: AcessoPerfil | null, depois: AcessoPerfil, contas: Historico['alteracoes'][number]['contas'] = [],
): Promise<void> {
  await conexao.query(`INSERT INTO historico_perfis (perfil_codigo, autor_id, autor, quando, tipo, antes, depois, contas)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  [depois.codigo, autor.id, autor.nome, agora.toISOString(), tipo, antes && JSON.stringify(antes), JSON.stringify(depois), JSON.stringify(contas)]);
}

export async function historicoPerfil(db: Pool, codigo: string, antesDe?: number): Promise<Historico> {
  type Linha = Omit<Historico['alteracoes'][number], 'antes' | 'depois' | 'contas'> & {
    antes: string | null; depois: string; contas: string | null;
  };
  const registros = await db.query<Linha[]>(`SELECT id, autor_id AS autorId, autor, quando, tipo,
    CAST(antes AS CHAR) AS antes, CAST(depois AS CHAR) AS depois, CAST(contas AS CHAR) AS contas
    FROM historico_perfis WHERE perfil_codigo = ? ${antesDe === undefined ? '' : 'AND id < ?'} ORDER BY id DESC LIMIT 21`,
  antesDe === undefined ? [codigo] : [codigo, antesDe]);
  return v.parse(historicoPerfilSchema, {
    alteracoes: registros.slice(0, 20).map(({ antes, depois, contas, ...linha }) => ({
      ...linha, antes: antes && JSON.parse(antes), depois: JSON.parse(depois), contas: contas ? JSON.parse(contas) : [],
    })),
    proximoAntesDe: registros[20] ? registros[19]?.id ?? null : null,
  });
}

type ContaAfetada = Usuario & { ativo: boolean };

export async function contasDoPerfil(db: Pool | PoolConnection, codigo: string): Promise<ContaAfetada[]> {
  const linhas = await db.query<(Usuario & { ativo: number })[]>(`SELECT u.id, u.nome, u.login, u.ativo
    FROM usuarios u JOIN usuarios_perfis up ON up.usuario_id = u.id
    WHERE up.perfil_codigo = ? AND up.ativo ORDER BY u.id`, [codigo]);
  return linhas.map(({ ativo, ...u }) => ({ ...u, ativo: Boolean(ativo) }));
}

export async function bloquearContas(db: PoolConnection, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const marcadores = ids.map(() => '?').join(', ');
  await db.query(`SELECT id FROM usuarios WHERE id IN (${marcadores}) ORDER BY id FOR UPDATE`, ids);
}

export async function consultarAtribuicoes(db: PoolConnection, id: number, canal?: Canal): Promise<AcessoPerfil[]> {
  const rows = await db.query<LinhaPerfil[]>(`SELECT ${colunasPerfil}
    FROM usuarios_perfis up JOIN perfis p ON p.codigo = up.perfil_codigo WHERE up.usuario_id = ? AND up.ativo
    ${canal === undefined ? '' : 'AND p.canal = ?'} ORDER BY p.codigo`, canal === undefined ? [id] : [id, canal]);
  return rows.map(acessoDaLinha);
}

export function acessaCanal(acessos: readonly AcessoPerfil[], canal: Canal): boolean {
  return acessos.some((perfil) => perfil.ativo && perfil.canal === canal && (canal === 'web' || perfil.permissoes.length > 0));
}

export async function invalidarSessoesSemAcesso(db: PoolConnection, id: number): Promise<void> {
  const acessos = await consultarAtribuicoes(db, id);
  for (const canal of ['app', 'web'] as const) {
    if (!acessaCanal(acessos, canal)) await db.query('DELETE FROM sessoes WHERE usuario_id = ? AND canal = ?', [id, canal]);
  }
}
