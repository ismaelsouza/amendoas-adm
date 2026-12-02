import * as v from 'valibot';
import { id, quantidade, unidadeSchema } from './pilot.js';
import { codigoLote, saldo, validade } from './stock.js';

export const tiposMaterial = {
  materia_prima: 'Matéria-prima', embalagem: 'Embalagem', rotulo: 'Rótulo', adesivo: 'Adesivo',
} as const;
export const tipoMaterialSchema = v.picklist(['materia_prima', 'embalagem', 'rotulo', 'adesivo']);
export const operacaoIdSchema = v.pipe(v.string(), v.uuid(), v.toLowerCase());
const localSchema = v.picklist(['deposito', 'producao']);
const loteContado = v.pipe(v.strictObject({
  quantidade, codigo: v.exactOptional(codigoLote), validade: v.exactOptional(validade),
}), v.check((lote) => Boolean(lote.codigo) === Boolean(lote.validade)));

export const contagemMaterialSchema = v.strictObject({
  operacaoId: operacaoIdSchema, materialId: id, local: localSchema,
  lotes: v.pipe(v.array(loteContado), v.minLength(1), v.maxLength(100),
    v.check((lotes) => new Set(lotes.map((lote) => JSON.stringify([lote.codigo, lote.validade]))).size === lotes.length)),
});
export type ContagemMaterial = v.InferOutput<typeof contagemMaterialSchema>;

export const solicitarMateriaisSchema = v.strictObject({
  operacaoId: operacaoIdSchema,
  itens: v.pipe(v.array(v.strictObject({ materialId: id, quantidade })), v.minLength(1), v.maxLength(100),
    v.check((itens) => new Set(itens.map(({ materialId }) => materialId)).size === itens.length)),
});
export type SolicitarMateriais = v.InferOutput<typeof solicitarMateriaisSchema>;

export const entregarMateriaisSchema = v.strictObject({
  operacaoId: operacaoIdSchema,
  lotes: v.pipe(v.array(v.strictObject({ loteId: id, quantidade })), v.minLength(1), v.maxLength(100),
    v.check((lotes) => new Set(lotes.map(({ loteId }) => loteId)).size === lotes.length)),
});
export type EntregarMateriais = v.InferOutput<typeof entregarMateriaisSchema>;

const etiqueta = { codigo: v.nullable(v.string()), validade: v.nullable(validade) };
const loteMaterial = v.object({ loteId: id, ...etiqueta, deposito: saldo, producao: saldo });
const material = v.object({
  id, produto: v.string(), apresentacao: v.string(), tipoMaterial: tipoMaterialSchema, unidade: unidadeSchema,
  disponivelDeposito: saldo, disponivelProducao: saldo,
  depositoInicializado: v.boolean(), producaoInicializada: v.boolean(), lotes: v.array(loteMaterial),
});
export const materiaisSchema = v.object({ materiais: v.array(material) });
export type Materiais = v.InferOutput<typeof materiaisSchema>;

const evento = { responsavel: v.string(), quando: v.string() };
export const solicitacoesMateriaisSchema = v.object({
  solicitacoes: v.array(v.object({
    numero: id, ...evento,
    itens: v.array(v.object({
      materialId: id, produto: v.string(), apresentacao: v.string(), unidade: unidadeSchema,
      pedida: saldo, entregue: saldo, pendente: saldo,
    })),
    entregas: v.array(v.object({
      numero: id, ...evento,
      lotes: v.array(v.object({ loteId: id, materialId: id, ...etiqueta, quantidade: saldo })),
    })),
  })),
});
export type SolicitacoesMateriais = v.InferOutput<typeof solicitacoesMateriaisSchema>;
