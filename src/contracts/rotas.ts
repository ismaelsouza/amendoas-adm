import * as v from 'valibot';
import { recebimentoRotaRegistradoSchema } from './delivery.js';
import { dataIso, id, texto, unidadeSchema } from './pilot.js';
import { saldo } from './stock.js';

const campos = { entregadorId: id, destino: texto };
export const criarRotaSchema = v.strictObject({ ...campos, planejamentoId: v.pipe(v.string(), v.uuid(), v.toLowerCase()) });
export const editarRotaSchema = v.strictObject(campos);
export type CriarRota = v.InferOutput<typeof criarRotaSchema>;
export type EditarRota = v.InferOutput<typeof editarRotaSchema>;
export const numeroRotaSchema = v.object({ numero: id });
export const entregadoresSchema = v.object({ entregadores: v.array(v.object({ id, nome: texto })) });
export type Entregadores = v.InferOutput<typeof entregadoresSchema>;

const rota = { numero: id, pedidoNumero: id, destino: campos.destino, atribuidaEm: dataIso };
export const rotaAppSchema = v.variant('estado', [
  v.object({ ...rota, estado: v.literal('planejada'), remessaNumero: v.null() }),
  v.object({ ...rota, estado: v.literal('despachada'), remessaNumero: id }),
]);
export type RotaApp = v.InferOutput<typeof rotaAppSchema>;
export const rotaAdmSchema = v.object({ ...rota, remessaNumero: v.nullable(id), entregadorId: id, entregador: texto });
export const rotasPedidoSchema = v.object({ rotas: v.array(rotaAdmSchema), podePlanejar: v.boolean() });
export type RotasPedido = v.InferOutput<typeof rotasPedidoSchema>;

const item = { apresentacaoId: id, apresentacao: texto, unidade: unidadeSchema };
export const detalheRotaSchema = v.variant('estado', [
  v.object({ ...rota, estado: v.literal('planejada'), remessaNumero: v.null(),
    itens: v.array(v.object({ ...item, pendente: saldo, disponivel: saldo })) }),
  v.object({ ...rota, estado: v.literal('despachada'), remessaNumero: id,
    itens: v.array(v.object({ ...item, despachada: saldo })), recebimento: v.nullable(recebimentoRotaRegistradoSchema) }),
]);
export type DetalheRota = v.InferOutput<typeof detalheRotaSchema>;
