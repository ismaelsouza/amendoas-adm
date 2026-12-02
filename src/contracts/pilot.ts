import * as v from 'valibot';

import { acessoPerfilSchema, perfilSchema, perfisSchema } from './acesso.js';
import type { Perfil } from './acesso.js';
export const id = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4_294_967_295));
export const texto = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));
const login = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(/^[a-z0-9._-]{3,60}$/));
export const dataIso = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  v.check((value) => {
    const timestamp = new Date(value);
    return Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value;
  }));

const usuarioSchema = v.object({ id, nome: texto, login });
export type Usuario = v.InferOutput<typeof usuarioSchema>;
export const usuarioComPerfisSchema = v.object({ ...usuarioSchema.entries, perfis: perfisSchema, acessos: v.array(acessoPerfilSchema), ativo: v.boolean() });
export type UsuarioComPerfis = v.InferOutput<typeof usuarioComPerfisSchema>;
export const loginSchema = v.strictObject({
  login,
  senha: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
});
const novaSenha = v.pipe(v.string(), v.minLength(12), v.maxLength(128));
const conta = { nome: texto, login };
function comPerfis<T extends { perfil: Perfil }>(dados: T): Omit<T, 'perfil'> & { perfis: Perfil[] } {
  const { perfil, ...usuario } = dados;
  return { ...usuario, perfis: [perfil] };
}
export const novoUsuarioSchema = v.union([
  v.strictObject({ ...conta, perfis: v.pipe(perfisSchema, v.minLength(1)), senha: novaSenha }),
  v.pipe(v.strictObject({ ...conta, perfil: perfilSchema, senha: novaSenha }), v.transform(comPerfis)),
]);
export const alterarUsuarioSchema = v.union([
  v.strictObject({ ...conta, perfis: perfisSchema, senha: v.exactOptional(novaSenha) }),
  v.pipe(v.strictObject({ ...conta, perfil: perfilSchema, senha: v.exactOptional(novaSenha) }), v.transform(comPerfis)),
]);
export const usuariosSchema = v.object({ usuarios: v.array(usuarioComPerfisSchema) });
export const historicoDeAtribuicoesSchema = v.object({
  alteracoes: v.array(v.object({
    autorId: id, autor: texto, quando: dataIso, perfil: perfilSchema, mudanca: v.picklist(['adicionado', 'retirado']),
  })),
  situacoes: v.array(v.object({ autorId: id, autor: texto, quando: dataIso, ativo: v.boolean(), perfis: perfisSchema })),
  proximoAntesDe: v.nullable(id),
});
export const unidadeSchema = v.picklist(['pacote', 'caixa', 'kg', 'unidade']);
export const quantidade = v.pipe(v.string(), v.regex(/^\d{1,6}(\.\d{1,3})?$/), v.check((value) => Number(value) > 0));
export const preco = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(999_999_999));
const itemEnvio = v.strictObject({ apresentacaoId: id, quantidade, precoUnitarioCentavos: preco });
export const itensVendaSchema = v.pipe(v.array(itemEnvio), v.minLength(1), v.maxLength(100),
  v.check((items) => new Set(items.map((item) => item.apresentacaoId)).size === items.length));
const vendaId = v.pipe(v.string(), v.uuid(), v.toLowerCase());
const pedido = { vendaId, clienteId: id, fechadoEm: dataIso, itens: itensVendaSchema };
export const vendaCampoSchema = v.strictObject(pedido);
export const vendaBalcaoSchema = v.strictObject({ ...pedido, retiradaImediata: v.boolean() });
export type Venda = v.InferOutput<typeof vendaCampoSchema>;
export const confirmacaoSchema = v.object({ vendaId, numero: id });
const origem = v.picklist(['campo', 'balcao']);
export const pedidoSchema = v.object({
  numero: id, origem, responsavel: texto, cliente: texto, fechadoEm: dataIso, retiradaImediata: v.boolean(),
  aguardaConfirmacao: v.boolean(),
  itens: v.array(v.object({
    apresentacaoId: id, apresentacao: texto, unidade: unidadeSchema, quantidade, precoUnitarioCentavos: preco,
  })),
});
export type Pedido = v.InferOutput<typeof pedidoSchema>;
const pedidoFilaSchema = v.object({
  ...pedidoSchema.entries, correcaoPendente: v.boolean(),
  confirmacao: v.nullable(v.object({ autorId: id, autor: texto, quando: dataIso, motivo: v.nullable(texto) })),
});
export type PedidoFila = v.InferOutput<typeof pedidoFilaSchema>;
export const filaSchema = v.object({ pedidos: v.array(pedidoFilaSchema), proximoAntesDe: v.nullable(id) });
export const cadastrosSchema = v.object({
  clientes: v.array(v.object({ id, nome: texto })),
  apresentacoes: v.array(v.object({ id, apresentacao: texto, unidade: unidadeSchema, precoUnitarioCentavos: preco })),
});
export type Cadastros = v.InferOutput<typeof cadastrosSchema>;
export const erroSchema = v.object({ mensagem: v.string() });
export const ambienteValorSchema = v.picklist(['dsv', 'hml', 'prd']);
export type Ambiente = v.InferOutput<typeof ambienteValorSchema>;
export const ambienteSchema = v.object({ ambiente: ambienteValorSchema });
