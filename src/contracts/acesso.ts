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

type PerfilInicial = keyof typeof perfisIniciais;
export const canalSchema = v.picklist(['web', 'app']);
export type Canal = v.InferOutput<typeof canalSchema>;
export type Perfil = string;
export const codigosDosPerfis = Object.keys(perfisIniciais).filter((codigo): codigo is PerfilInicial =>
  Object.hasOwn(perfisIniciais, codigo));
export const perfilSchema = v.pipe(v.string(), v.regex(/^[a-z0-9_-]{1,60}$/));
export const perfisSchema = v.pipe(v.array(perfilSchema), v.maxLength(100),
  v.check((perfis) => new Set(perfis).size === perfis.length));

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
const materiais = { consultarMateriais: operacao };
const consultaFracionamento = { consultarFracionamentos: operacao };
const producao = { consultarDemandaProducao: operacao, ...materiais, solicitarMateriais: operacao,
  ...consultaFracionamento, lancarFracionamento: operacao };
const deposito = { ...materiais, registrarContagemMaterial: operacao, entregarMateriais: operacao,
  ...consultaFracionamento, conferirFracionamento: operacao };
const chefia = { encaminharFracionamento: operacao };
const logistica = { atribuirRotas: operacao };
const entregasAtribuidas = { consultarRotasAtribuidas: proprio, confirmarRecebimentoRota: proprio };
const campo = {
  consultarCadastrosCampo: operacao, cadastrarClienteCampo: operacao, registrarCampo: operacao,
  consultarPedidos: proprio, consultarEntregas: proprio, consultarCorrecoes: proprio, solicitarCorrecao: proprio,
};
export type Escopo = 'operacao' | 'proprio' | 'retirada';
export type Acao = keyof typeof pedidos | keyof typeof vendaBalcao | keyof typeof estoque
  | keyof typeof aprovacoes | keyof typeof gestao | keyof typeof campo | keyof typeof producao | keyof typeof deposito | keyof typeof chefia
  | keyof typeof logistica | keyof typeof entregasAtribuidas;
type Permissao = { acao: Acao; escopo: Escopo };
const permissoes: Record<PerfilInicial, Partial<Record<Acao, { escopo: Escopo }>>> = {
  administrador: { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes, ...gestao, ...producao, ...deposito, ...chefia, ...logistica },
  gerente: { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes },
  estoque: { ...pedidos, ...estoque, ...deposito },
  balcao: { ...pedidos, ...vendaBalcao },
  vendedor: campo,
  financeiro: {},
  producao,
  entregador: entregasAtribuidas,
};

const todasAsAcoes = { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes, ...gestao, ...campo, ...producao, ...deposito, ...chefia,
  ...logistica, ...entregasAtribuidas };
const acoes = Object.keys(todasAsAcoes).filter((acao): acao is Acao => Object.hasOwn(todasAsAcoes, acao));
const escopoSchema = v.picklist(['operacao', 'proprio', 'retirada']);
export const permissoesSchema = v.pipe(v.array(v.strictObject({ acao: v.picklist(acoes), escopo: escopoSchema })),
  v.maxLength(acoes.length), v.check((lista) => new Set(lista.map(({ acao }) => acao)).size === lista.length));
export const acessoPerfilSchema = v.object({
  codigo: perfilSchema, nome: v.string(), canal: canalSchema, permissoes: permissoesSchema, ativo: v.optional(v.boolean(), true),
});
export type AcessoPerfil = v.InferOutput<typeof acessoPerfilSchema>;

const reservadas = new Set<Acao>(['gerirUsuarios', 'confirmarCampo', 'aprovarCorrecao', 'cancelarPendente',
  'consultarRotasAtribuidas', 'confirmarRecebimentoRota']);
const web = { ...pedidos, ...vendaBalcao, ...estoque, ...aprovacoes, ...gestao, ...producao, ...deposito, ...chefia, ...logistica };

export function acessoInicial(codigo: Perfil): AcessoPerfil | undefined {
  const inicial = codigosDosPerfis.find((valor) => valor === codigo);
  if (!inicial) return undefined;
  const regras = permissoes[inicial];
  return { ...perfisIniciais[inicial], codigo, ativo: true, permissoes: acoes.flatMap((acao) => {
    const regra = regras[acao];
    return regra ? [{ acao, escopo: regra.escopo }] : [];
  }) };
}

export function permissoesEditaveis(canal: Canal, codigo?: Perfil): Permissao[] {
  if (codigo === 'financeiro' || codigo === 'entregador') return [];
  const regras: Partial<Record<Acao, { escopo: Escopo }>> = codigo === 'producao' ? producao : canal === 'app' ? campo : web;
  return acoes.flatMap((acao) => {
    const regra = regras[acao];
    if (!regra || reservadas.has(acao)) return [];
    if (canal === 'web' && acao === 'confirmarRecebimento') {
      return [{ acao, escopo: 'operacao' }, { acao, escopo: 'retirada' }];
    }
    return [{ acao, escopo: regra.escopo }];
  });
}

export function permissoesReservadas(codigo: Perfil): Permissao[] {
  return acessoInicial(codigo)?.permissoes.filter(({ acao }) => reservadas.has(acao)) ?? [];
}

export function permite(perfis: readonly AcessoPerfil[], canal: Canal, acao: Acao, escopo: Escopo = 'operacao'): boolean {
  return perfis.some((perfil) => perfil.ativo && perfil.canal === canal && perfil.permissoes.some((permissao) =>
    permissao.acao === acao && (permissao.escopo === 'operacao' || permissao.escopo === escopo)));
}

export const nomesDasAcoes: Record<Acao, string> = {
  gerirUsuarios: 'Gerenciar usuários, perfis e permissões', gerirProdutos: 'Gerenciar produtos',
  conferirCadastros: 'Conferir cadastros de clientes', consultarPedidos: 'Consultar pedidos',
  consultarEntregas: 'Consultar entregas', confirmarRecebimento: 'Confirmar recebimento',
  consultarCadastrosBalcao: 'Consultar cadastros do balcão', registrarBalcao: 'Registrar pedido de balcão',
  consultarEstoque: 'Consultar estoque', registrarEntrada: 'Registrar entrada de estoque',
  consultarSaida: 'Consultar saída física', registrarSaida: 'Confirmar saída física',
  consultarDevolucoes: 'Consultar devoluções', registrarDevolucao: 'Registrar devolução',
  confirmarCampo: 'Confirmar pedido de campo', consultarCorrecoes: 'Consultar correções',
  aprovarCorrecao: 'Aprovar correção', cancelarPendente: 'Cancelar saldo pendente',
  consultarCadastrosCampo: 'Consultar cadastros de campo', cadastrarClienteCampo: 'Cadastrar cliente de campo',
  registrarCampo: 'Enviar pedido de campo', solicitarCorrecao: 'Solicitar correção',
  consultarDemandaProducao: 'Consultar demanda e saldos da Produção',
  consultarMateriais: 'Consultar saldos e solicitações de materiais',
  solicitarMateriais: 'Solicitar materiais ao depósito',
  registrarContagemMaterial: 'Registrar contagem inicial de material',
  entregarMateriais: 'Confirmar entrega de materiais',
  consultarFracionamentos: 'Consultar fracionamentos',
  lancarFracionamento: 'Lançar fracionamento',
  encaminharFracionamento: 'Encaminhar lote da Produção',
  conferirFracionamento: 'Confirmar entrada de produto acabado',
  atribuirRotas: 'Atribuir rotas da frota própria',
  consultarRotasAtribuidas: 'Consultar as próprias rotas de entrega',
  confirmarRecebimentoRota: 'Confirmar o recebimento das próprias remessas',
};

export const nomesDosEscopos: Record<Escopo, string> = {
  operacao: 'Toda a operação', proprio: 'Pedidos da própria conta', retirada: 'Somente retiradas',
};
