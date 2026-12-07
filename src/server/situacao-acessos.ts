import type { Pool } from 'mariadb';
import type { InferOutput } from 'valibot';
import type { impactoPerfilSchema, situacaoContaSchema, situacaoPerfilSchema } from '../contracts/perfis.js';
import { gravarAtribuicoes } from './accounts.js';
import {
  autorDaAlteracao, bloquearContas, consultarAtribuicoes, consultarPerfil, contasDoPerfil,
  gravarHistoricoPerfil, invalidarSessoesSemAcesso, transacao,
} from './perfis.js';

type Resultado = 'salvo' | 'permissao' | 'protegido' | 'invalido' | 'naoEncontrado' | 'desatualizado';
type Impacto = InferOutput<typeof impactoPerfilSchema>;

export async function consultarImpactoPerfil(db: Pool, codigo: string): Promise<Impacto | null> {
  return transacao(db, async (conexao) => {
    const perfil = await consultarPerfil(conexao, codigo);
    return perfil ? { perfil, contas: await contasDoPerfil(conexao, codigo) } : null;
  });
}

export async function mudarSituacaoPerfil(
  db: Pool, autorId: number, codigo: string, dados: InferOutput<typeof situacaoPerfilSchema>, agora: () => Date,
): Promise<Resultado> {
  return transacao(db, async (conexao) => {
    const autor = await autorDaAlteracao(conexao, autorId);
    if (!autor) return 'permissao';
    if (codigo === 'administrador') return 'protegido';
    const antes = await consultarPerfil(conexao, codigo);
    if (!antes) return 'naoEncontrado';
    const contas = await contasDoPerfil(conexao, codigo);
    const revisadas = new Set(dados.contasAfetadas);
    if (antes.ativo === dados.ativo || contas.length !== revisadas.size || contas.some(({ id }) => !revisadas.has(id))) {
      return 'desatualizado';
    }
    const restaurar = dados.ativo ? new Set(dados.restaurar) : null;
    if (dados.ativo && dados.restaurar.some((id) => !revisadas.has(id))) return 'invalido';
    await bloquearContas(conexao, contas.map(({ id }) => id));
    const quando = agora();
    for (const conta of contas) {
      if (restaurar && !restaurar.has(conta.id)) await gravarAtribuicoes(conexao, conta.id, [codigo], [], autor, quando);
    }
    await conexao.query('UPDATE perfis SET ativo = ? WHERE codigo = ?', [dados.ativo, codigo]);
    for (const conta of contas) await invalidarSessoesSemAcesso(conexao, conta.id);
    await gravarHistoricoPerfil(conexao, autor, quando, dados.ativo ? 'reativado' : 'desativado', antes,
      { ...antes, ativo: dados.ativo }, restaurar ? contas.filter(({ id }) => restaurar.has(id)) : contas);
    return 'salvo';
  });
}

export async function mudarSituacaoConta(
  db: Pool, autorId: number, id: number, dados: InferOutput<typeof situacaoContaSchema>, agora: () => Date,
): Promise<Resultado> {
  return transacao(db, async (conexao) => {
    const autor = await autorDaAlteracao(conexao, autorId);
    if (!autor) return 'permissao';
    if (!dados.ativo && autor.id === id) return 'protegido';
    const [conta] = await conexao.query<{ ativo: number }[]>('SELECT ativo FROM usuarios WHERE id = ? FOR UPDATE', [id]);
    if (!conta) return 'naoEncontrado';
    if (Boolean(conta.ativo) === dados.ativo) return 'desatualizado';
    const atribuidos = await consultarAtribuicoes(conexao, id);
    const anteriores = atribuidos.map(({ codigo }) => codigo);
    const elegiveis = atribuidos.filter(({ ativo }) => ativo);
    if (dados.ativo && dados.perfis.some((codigo) => !elegiveis.some((perfil) => perfil.codigo === codigo))) return 'invalido';
    const quando = agora();
    if (dados.ativo) await gravarAtribuicoes(conexao, id, anteriores, dados.perfis, autor, quando);
    await conexao.query('UPDATE usuarios SET ativo = ? WHERE id = ?', [dados.ativo, id]);
    await conexao.query('DELETE FROM sessoes WHERE usuario_id = ?', [id]);
    const perfis = dados.ativo ? dados.perfis : elegiveis.map(({ codigo }) => codigo);
    await conexao.query(`INSERT INTO historico_situacoes_conta (usuario_id, autor_id, autor, quando, ativo, perfis)
      VALUES (?, ?, ?, ?, ?, ?)`, [id, autor.id, autor.nome, quando.toISOString(), dados.ativo, JSON.stringify(perfis)]);
    return 'salvo';
  });
}
