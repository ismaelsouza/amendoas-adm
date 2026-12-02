import * as v from 'valibot';
import { id, preco, texto, unidadeSchema } from './pilot.js';
import { tipoMaterialSchema } from './materiais.js';

const estoqueMinimoSchema = v.pipe(v.string(), v.regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/));
export function minimoCompativel(estoqueMinimo: string | undefined, unidade: v.InferOutput<typeof unidadeSchema>): boolean {
  return estoqueMinimo === undefined || unidade === 'kg' || !estoqueMinimo.includes('.');
}
const novaApresentacaoSchema = v.pipe(v.strictObject({
  nome: texto, unidade: unidadeSchema, precoPadraoCentavos: preco, estoqueMinimo: v.exactOptional(estoqueMinimoSchema),
  tipoMaterial: v.exactOptional(tipoMaterialSchema), usoInterno: v.exactOptional(v.literal(true)),
}), v.forward(v.check(({ estoqueMinimo, unidade }) => minimoCompativel(estoqueMinimo, unidade)), ['estoqueMinimo']),
v.check(({ unidade, usoInterno, tipoMaterial }) =>
  (!usoInterno || tipoMaterial !== undefined) && (unidade !== 'unidade' || usoInterno === true)));
const versaoProdutoSchema = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(4_294_967_295));
export const versaoFotoSchema = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));
export const cabecalhoUploadFoto = 'X-Amendoas-Upload';
export const limiteFotoBytes = 5 * 1024 * 1024;
export const tiposFoto = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const limiteBuscaProdutos = 120;

export const consultaProdutosSchema = v.object({
  busca: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(limiteBuscaProdutos)), ''),
  pagina: v.optional(v.pipe(v.string(), v.regex(/^[1-9]\d{0,9}$/), v.transform(Number), v.maxValue(4_294_967_295)), '1'),
});
export type ConsultaProdutos = v.InferOutput<typeof consultaProdutosSchema>;

export const novoProdutoSchema = v.strictObject({
  cadastroId: v.pipe(v.string(), v.uuid(), v.toLowerCase()),
  nome: texto,
  apresentacao: novaApresentacaoSchema,
});
export type NovoProduto = v.InferOutput<typeof novoProdutoSchema>;

const edicaoApresentacaoSchema = v.pipe(
  v.strictObject({
    id, nome: v.exactOptional(texto), precoPadraoCentavos: v.exactOptional(preco),
    estoqueMinimo: v.exactOptional(estoqueMinimoSchema),
    tipoMaterial: v.exactOptional(tipoMaterialSchema), usoInterno: v.exactOptional(v.boolean()),
  }),
  v.check(({ id: _id, ...alteracoes }) => Object.keys(alteracoes).length > 0),
);
export const editarProdutoSchema = v.strictObject({
  versao: versaoProdutoSchema,
  nome: texto,
  apresentacoes: v.pipe(v.array(edicaoApresentacaoSchema),
    v.check((itens) => new Set(itens.map((item) => item.id)).size === itens.length)),
  novaApresentacao: v.exactOptional(novaApresentacaoSchema),
});
export type EditarProduto = v.InferOutput<typeof editarProdutoSchema>;

export const produtoSchema = v.object({
  id,
  nome: v.string(),
  versao: versaoProdutoSchema,
  fotoVersao: v.nullable(versaoFotoSchema),
  apresentacoes: v.array(v.object({
    id,
    nome: v.string(),
    unidade: unidadeSchema,
    precoPadraoCentavos: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(4_294_967_295)),
    estoqueMinimo: estoqueMinimoSchema,
    tipoMaterial: v.exactOptional(tipoMaterialSchema), usoInterno: v.exactOptional(v.literal(true)),
  })),
});
export const catalogoProdutosSchema = v.object({
  produtos: v.array(produtoSchema),
  total: v.pipe(v.number(), v.integer(), v.minValue(0)),
  pagina: id,
  totalPaginas: id,
});
export type CatalogoProdutos = v.InferOutput<typeof catalogoProdutosSchema>;
export const produtoCadastradoSchema = v.object({ id });
export const fotoSalvaSchema = v.object({ versao: versaoFotoSchema });
export type Produto = v.InferOutput<typeof produtoSchema>;
