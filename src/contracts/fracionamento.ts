import * as v from 'valibot';
import { operacaoIdSchema } from './materiais.js';
import { id, quantidade, texto, unidadeSchema } from './pilot.js';
import { saldo, validade } from './stock.js';

const inteiroPositivo = v.pipe(v.string(), v.regex(/^[1-9]\d{0,5}$/));
const inteiro = v.pipe(v.string(), v.regex(/^(0|[1-9]\d{0,5})$/));
const motivoDaPerda = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240));
const grupoSchema = v.pipe(v.strictObject({
  loteId: id, quantidade: inteiroPositivo, peso: quantidade, validade,
  perda: v.exactOptional(quantidade), motivo: v.exactOptional(motivoDaPerda),
}), v.check(({ perda, motivo }) => Boolean(perda) === Boolean(motivo)));
export const lancarFracionamentoSchema = v.strictObject({
  operacaoId: operacaoIdSchema, apresentacaoId: id, pesoUnitario: quantidade,
  grupos: v.pipe(v.array(grupoSchema), v.minLength(1), v.maxLength(100),
    v.check((grupos) => new Set(grupos.map(({ loteId, validade }) => `${loteId}:${validade}`)).size === grupos.length)),
});
export type LancarFracionamento = v.InferOutput<typeof lancarFracionamentoSchema>;
export const conferirEntradaFracionamentoSchema = v.strictObject({
  grupos: v.pipe(v.array(v.strictObject({ id, apta: inteiro })), v.minLength(1), v.maxLength(100),
    v.check((grupos) => new Set(grupos.map((grupo) => grupo.id)).size === grupos.length)),
});
export type ConferirEntradaFracionamento = v.InferOutput<typeof conferirEntradaFracionamentoSchema>;
export const pedirSugestaoSchema = v.strictObject({ materialId: id, pesoUnitario: quantidade, quantidade: inteiroPositivo });
export type PedirSugestao = v.InferOutput<typeof pedirSugestaoSchema>;
export const sugestaoFracionamentoSchema = v.object({
  faltam: saldo, lotes: v.array(v.object({ loteId: id, codigo: v.string(), validade, quantidade: saldo, peso: saldo })),
});
export type SugestaoFracionamento = v.InferOutput<typeof sugestaoFracionamentoSchema>;

const evento = v.object({ responsavel: v.string(), quando: v.string() });
const estado = v.picklist(['lancado', 'encaminhado', 'conferido']);
export const fracionamentosSchema = v.object({
  fracionamentos: v.array(v.object({
    numero: id, apresentacaoId: id, produto: v.string(), apresentacao: v.string(), unidade: unidadeSchema,
    pesoUnitario: saldo, estado, lancamento: evento, encaminhamento: v.nullable(evento),
    conferencia: v.nullable(evento), entradaNumero: v.nullable(id),
    grupos: v.array(v.object({
      id, loteId: id, codigo: v.string(), validadeOrigem: validade, validade, quantidade: saldo,
      peso: saldo, perda: saldo, motivo: v.nullable(v.string()), apta: v.nullable(saldo),
    })),
  })),
});
export type Fracionamentos = v.InferOutput<typeof fracionamentosSchema>;
export const destinosFracionamentoSchema = v.object({
  apresentacoes: v.array(v.object({ id, produto: texto, apresentacao: texto, unidade: unidadeSchema })),
});
export type DestinosFracionamento = v.InferOutput<typeof destinosFracionamentoSchema>;
