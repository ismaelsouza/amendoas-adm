import * as v from 'valibot';
import { acessoPerfilSchema, canalSchema, permissoesSchema, perfisSchema } from './acesso.js';
import { dataIso, id, texto } from './pilot.js';

const campos = { nome: texto, permissoes: permissoesSchema };
export const criarPerfilSchema = v.strictObject({ ...campos, canal: canalSchema });
export const editarPerfilSchema = v.strictObject(campos);
export const catalogoPerfisSchema = v.object({ perfis: v.array(acessoPerfilSchema) });
const contaAfetada = v.object({ id, nome: texto, login: texto, ativo: v.boolean() });
export const impactoPerfilSchema = v.object({ perfil: acessoPerfilSchema, contas: v.array(contaAfetada) });
const listaDeContas = v.pipe(v.array(id), v.check((lista) => new Set(lista).size === lista.length));
export const situacaoPerfilSchema = v.variant('ativo', [
  v.strictObject({ ativo: v.literal(false), contasAfetadas: listaDeContas }),
  v.strictObject({ ativo: v.literal(true), contasAfetadas: listaDeContas, restaurar: listaDeContas }),
]);
export const situacaoContaSchema = v.variant('ativo', [
  v.strictObject({ ativo: v.literal(false) }),
  v.strictObject({ ativo: v.literal(true), perfis: perfisSchema }),
]);
export const historicoPerfilSchema = v.object({
  alteracoes: v.array(v.object({
    id, autorId: id, autor: texto, quando: dataIso, tipo: v.picklist(['criado', 'editado', 'desativado', 'reativado']),
    antes: v.nullable(acessoPerfilSchema), depois: acessoPerfilSchema,
    contas: v.optional(v.array(contaAfetada), []),
  })),
  proximoAntesDe: v.nullable(id),
});
