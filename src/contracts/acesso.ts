import * as v from 'valibot';

export const perfisIniciais = {
  administrador: { nome: 'Administrador', canal: 'web' },
  gerente: { nome: 'Gerente', canal: 'web' },
  estoque: { nome: 'Estoque', canal: 'web' },
  balcao: { nome: 'Balcão', canal: 'web' },
  financeiro: { nome: 'Financeiro', canal: 'web' },
  producao: { nome: 'Produção', canal: 'web' },
  vendedor: { nome: 'Vendedor', canal: 'app' },
  entregador: { nome: 'Entregador', canal: 'app' },
} as const;

export type Perfil = keyof typeof perfisIniciais;
export type Canal = (typeof perfisIniciais)[Perfil]['canal'];
export const codigosDosPerfis = Object.keys(perfisIniciais).filter((codigo): codigo is Perfil =>
  Object.hasOwn(perfisIniciais, codigo));
export const perfilSchema = v.picklist(codigosDosPerfis);
export const perfisSchema = v.pipe(v.array(perfilSchema), v.maxLength(codigosDosPerfis.length),
  v.check((perfis) => new Set(perfis).size === perfis.length
    && new Set(perfis.map((perfil) => perfisIniciais[perfil].canal)).size <= 1));

const operacao = { escopo: 'operacao' } as const;
const proprio = { escopo: 'proprio' } as const;
const retirada = { escopo: 'retirada' } as const;
const pedidos = { consultarPedidos: operacao, consultarEntregas: operacao, confirmarRecebimento: retirada };
const vendaBalcao = { consultarCadastrosBalcao: operacao, registrarBalcao: operacao };
const estoque = {
  consultarEstoque: operacao, registrarEntrada: operacao, consultarSaida: operacao, registrarSaida: operacao,
  consultarDevolucoes: operacao, registrarDevolucao: operacao, confirmarRecebimento: operacao,
};
const aprovacoes = {
  confirmarCampo: operacao, consultarCorrecoes: operacao, aprovarCorrecao: operacao, cancelarPendente: operacao,
};
const gestao = { gerirUsuarios: operacao, gerirProdutos: operacao, conferirCadastros: operacao };
const campo = {
  consultarCadastrosCampo: operacao, cadastrarClienteCampo: operacao, registrarCampo: operacao,
  consultarPedidos: proprio, consultarEntregas: proprio, consultarCorrecoes: proprio, solicitarCorrecao: proprio,
};
export type Escopo = 'operacao' | 'proprio' | 'retirada';
export type Acao = keyof typeof pedidos | keyof typeof vendaBalcao | keyof typeof estoque
  | keyof typeof aprovacoes | keyof typeof gestao | keyof typeof campo;
const permissoes: Record<Perfil, Partial<Record<Acao, { escopo: Escopo }>>> = {
  administrador: { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes, ...gestao },
  gerente: { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes },
  estoque: { ...pedidos, ...estoque },
  balcao: { ...pedidos, ...vendaBalcao },
  vendedor: campo,
  financeiro: {},
  producao: {},
  entregador: {},
};

export function permite(perfis: readonly Perfil[], canal: Canal, acao: Acao, escopo: Escopo = 'operacao'): boolean {
  return perfis.some((perfil) => {
    const permissao = permissoes[perfil][acao];
    return perfisIniciais[perfil].canal === canal
      && permissao !== undefined && (permissao.escopo === 'operacao' || permissao.escopo === escopo);
  });
}
