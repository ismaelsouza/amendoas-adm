import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { parse, safeParse } from 'valibot';
import { editarRotaSchema, entregadoresSchema, formatarDestino, numeroRotaSchema, rotasPedidoSchema } from '../../../contracts/rotas.js';
import type { Entregadores, RotasPedido } from '../../../contracts/rotas.js';
import { api, json } from '../../shared/api/index.js';
import { EnderecoDaRota, lerDestino } from './endereco-rota.js';

export function RotasDoPedido({ pedidoNumero }: { pedidoNumero: number }) {
  const rota = `/pedidos/${pedidoNumero}/rotas`;
  const tentativa = useRef<{ assinatura: string; id: string } | null>(null);
  const [consulta, setConsulta] = useState<RotasPedido | null>(null);
  const [entregadores, setEntregadores] = useState<Entregadores['entregadores']>([]);
  const [carregando, setCarregando] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');
  const [recibo, setRecibo] = useState('');

  const carregar = useCallback(async (signal?: AbortSignal) => {
    setCarregando(true);
    const opcoes = signal ? { signal } : undefined;
    const [rotas, contas] = await Promise.all([
      api(rota, (valor) => parse(rotasPedidoSchema, valor), opcoes),
      api('/rotas/entregadores', (valor) => parse(entregadoresSchema, valor), opcoes),
    ]);
    if (signal?.aborted) return;
    setCarregando(false);
    if (!rotas.success || !contas.success) {
      setErro(!rotas.success ? rotas.mensagem : !contas.success ? contas.mensagem : 'Não foi possível consultar as rotas.');
      setConsulta(null);
      return;
    }
    setConsulta(rotas.data);
    setEntregadores(contas.data.entregadores);
  }, [rota]);

  useEffect(() => {
    const controller = new AbortController();
    void carregar(controller.signal);
    return () => controller.abort();
  }, [carregar]);

  const planejada = consulta?.rotas.find(({ remessaNumero }) => remessaNumero === null);
  async function salvar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando || carregando) return;
    setErro('');
    setRecibo('');
    const campos = new FormData(evento.currentTarget);
    const destino = lerDestino(campos, consulta?.enderecoSupermercado, planejada);
    const dados = safeParse(editarRotaSchema, { entregadorId: Number(campos.get('entregador')), destino });
    if (!dados.success) return setErro('Selecione o entregador e confira se o endereço está completo.');
    setEnviando(true);
    const atual = dados.output;
    const assinatura = JSON.stringify(atual);
    if (tentativa.current?.assinatura !== assinatura) {
      tentativa.current = { assinatura, id: crypto.randomUUID() };
    }
    const resposta = await api(planejada ? `${rota}/${planejada.numero}` : rota, (valor) => parse(numeroRotaSchema, valor),
      planejada ? json('PATCH', atual) : json('POST', { ...atual, planejamentoId: tentativa.current.id }));
    setEnviando(false);
    if (!resposta.success) {
      setErro(resposta.mensagem);
      if (resposta.status === 409) await carregar();
      return;
    }
    tentativa.current = null;
    setRecibo(`Rota nº ${resposta.data.numero} ${planejada ? 'atualizada' : 'atribuída'}.`);
    await carregar();
  }

  const podeEditar = consulta?.podePlanejar && entregadores.length > 0;
  const entregadorVigente = entregadores.find(({ id }) => id === planejada?.entregadorId);
  return <section className="panel saida-pedido" aria-label="Rotas da frota própria">
    <div className="actions">
      <h2>Rotas da frota própria</h2>
      <button type="button" className="secondary" disabled={carregando || enviando} onClick={() => { setErro(''); void carregar(); }}>
        Atualizar rotas
      </button>
    </div>
    <p>Planeje a próxima saída sem reservar estoque. Após o despacho, a atribuição fica vinculada à remessa.</p>
    {carregando && <p role="status">Consultando rotas…</p>}
    {erro && <p className="erro" role="alert">{erro}</p>}
    {recibo && <p className="confirmed" role="status">{recibo}</p>}
    {consulta && !consulta.podePlanejar && <p>Não há saldo pendente para uma nova saída de frota própria.</p>}
    {consulta?.podePlanejar && !entregadores.length && <p>Nenhuma conta ativa tem o perfil Entregador.</p>}
    {podeEditar && <form className="saida-form" onSubmit={salvar}
      key={planejada ? `${planejada.numero}-${planejada.atribuidaEm}-${planejada.entregadorId}-${planejada.destino}` : 'nova'}>
      <fieldset disabled={carregando || enviando}>
        <label>Entregador<select name="entregador" required defaultValue={entregadorVigente?.id ?? ''}>
          <option value="">Selecione um entregador</option>
          {entregadores.map(({ id, nome }) => <option key={id} value={id}>{nome}</option>)}
        </select></label>
        <EnderecoDaRota cadastro={consulta?.enderecoSupermercado} registrada={planejada} />
        <div className="actions"><button type="submit">{planejada ? 'Atualizar atribuição' : 'Atribuir rota'}</button></div>
      </fieldset>
    </form>}
    {consulta && consulta.rotas.length > 0 && <div className="table-panel" role="region" tabIndex={0} aria-label="Histórico de rotas">
      <table aria-label="Atribuições da frota própria">
        <thead><tr><th scope="col">Rota</th><th scope="col">Entregador</th><th scope="col">Destino</th><th scope="col">Situação</th></tr></thead>
        <tbody>{consulta.rotas.map((registro) => <tr key={registro.numero}>
          <th scope="row">Nº {registro.numero}</th><td>{registro.entregador}</td>
          <td>{registro.enderecoEntrega ? formatarDestino(registro.enderecoEntrega) : registro.destino}</td>
          <td>{registro.remessaNumero === null ? consulta.podePlanejar ? 'Planejada' : 'Sem saldo pendente'
            : `Remessa nº ${registro.remessaNumero}`}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
