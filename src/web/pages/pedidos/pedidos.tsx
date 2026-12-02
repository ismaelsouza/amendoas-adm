import { useCallback, useEffect, useState } from 'react';
import { parse } from 'valibot';
import { permite } from '../../../contracts/acesso.js';
import type { AcessoPerfil } from '../../../contracts/acesso.js';
import { filaSchema } from '../../../contracts/pilot.js';
import type { PedidoFila } from '../../../contracts/pilot.js';
import { api, json } from '../../shared/api/index.js';
import { Icone } from '../../shared/ui/icone.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { AvisoDeFaltas } from '../../widgets/aviso-de-faltas/index.js';
import { CorrecoesDoPedido } from './correcoes.js';
import { EntregasPedido } from './entregas.js';
import { PedidoBalcao, recuperarPedidoBalcao } from './pedido-balcao.js';
import { SaidaPedido } from './saida.js';
import { RotasDoPedido } from './rotas.js';
import { dinheiro } from './valor.js';

const data = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Belem' });

export function Pedidos({ usuarioId, perfis, cadastros }: {
  usuarioId: number; perfis: readonly AcessoPerfil[];
  cadastros: { total: number | null; atualizar(): void; abrir(): void } | null;
}) {
  const podeRegistrar = permite(perfis, 'web', 'registrarBalcao') && permite(perfis, 'web', 'consultarCadastrosBalcao');
  const podeConsultar = permite(perfis, 'web', 'consultarPedidos');
  const podeExpedir = permite(perfis, 'web', 'consultarSaida');
  const podeAtribuirRotas = permite(perfis, 'web', 'atribuirRotas');
  const podeConfirmar = permite(perfis, 'web', 'confirmarCampo');
  const podeVerCorrecoes = permite(perfis, 'web', 'consultarCorrecoes');
  const podeVerEntregas = permite(perfis, 'web', 'consultarEntregas');
  const [pedidos, setPedidos] = useState<PedidoFila[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [confirmado, setConfirmado] = useState<number | null>(null);
  const [novo, setNovo] = useState(() => podeRegistrar && recuperarPedidoBalcao(usuarioId) !== null);
  const [selecionado, setSelecionado] = useState<number | null>(null);
  const [versaoFaltas, setVersaoFaltas] = useState(0);
  const [painel, setPainel] = useState<{ pedido: number; tipo: 'saida' | 'entregas' | 'correcoes' | 'rotas' } | null>(null);
  const [confirmando, setConfirmando] = useState<number | null>(null);
  const [erroConfirmacao, setErroConfirmacao] = useState('');

  const carregar = useCallback(async (antesDe: number | null = null, signal?: AbortSignal) => {
    setCarregando(true);
    setErro('');
    const resultado = await api('/pedidos' + (antesDe === null ? '' : '?antesDe=' + antesDe),
      (value) => parse(filaSchema, value), signal ? { signal } : undefined);
    if (signal?.aborted) return;
    setCarregando(false);
    if (resultado.success) {
      setPedidos((atuais) => antesDe === null ? resultado.data.pedidos : [...atuais, ...resultado.data.pedidos]);
      setCursor(resultado.data.proximoAntesDe);
      if (antesDe === null) setVersaoFaltas((versao) => versao + 1);
    } else {
      setErro(resultado.mensagem);
    }
  }, []);

  useEffect(() => {
    if (!podeConsultar) return;
    const controller = new AbortController();
    void carregar(null, controller.signal);
    return () => controller.abort();
  }, [carregar, podeConsultar]);

  function alternarDetalhe(numero: number) {
    setErroConfirmacao('');
    if (selecionado === numero) {
      setSelecionado(null);
      setPainel(null);
    } else {
      setSelecionado(numero);
    }
    requestAnimationFrame(() => {
      if (selecionado !== numero) window.scrollTo(0, 0);
      document.getElementById(`resumo-pedido-${numero}`)?.focus();
    });
  }

  async function confirmarPedido(numero: number) {
    if (confirmando !== null) return;
    setConfirmando(numero);
    setErroConfirmacao('');
    const resultado = await api(`/pedidos/${numero}/confirmacao`, () => null, json('POST', {}));
    setConfirmando(null);
    if (!resultado.success) {
      setErroConfirmacao(resultado.mensagem);
      return;
    }
    await carregar();
    document.getElementById(`resumo-pedido-${numero}`)?.focus();
  }

  const emDetalhe = pedidos.some((pedido) => pedido.numero === selecionado);
  const deCampo = pedidos.filter(({ origem }) => origem === 'campo').length;
  if (!podeConsultar) return <>
    <CabecalhoPagina titulo="Pedidos" descricao="A consulta à fila exige uma permissão própria." acoes={podeRegistrar && !novo &&
      <button type="button" onClick={() => { setNovo(true); setConfirmado(null); }}>Novo pedido de balcão</button>} />
    {confirmado !== null && <p className="status confirmed" role="status">Pedido nº {confirmado} registrado.</p>}
    {podeRegistrar && novo && <PedidoBalcao usuarioId={usuarioId} onCancel={() => setNovo(false)} onSaved={(numero) => {
      setNovo(false);
      setConfirmado(numero);
    }} />}
  </>;
  return <div>
    <div hidden={emDetalhe}>
      <CabecalhoPagina titulo="Fila de pedidos" descricao="Acompanhe as vendas de campo e de balcão." acoes={<>
        <button type="button" className="secondary" disabled={carregando} onClick={() => {
          void carregar();
          cadastros?.atualizar();
        }}>Atualizar fila</button>
        {podeRegistrar && !novo && <button type="button" onClick={() => { setNovo(true); setConfirmado(null); }}>Novo pedido de balcão</button>}
      </>} />
      {!erro && !carregando && <div className="resumo-grade" aria-label="Resumo da fila">
        <div className="resumo-cartao"><Icone nome="pedidos" /><div><strong>Campo</strong><small>Pedidos nesta lista</small></div><b>{deCampo}</b></div>
        <div className="resumo-cartao resumo-balcao"><Icone nome="produtos" /><div><strong>Balcão</strong>
          <small>Pedidos nesta lista</small></div><b>{pedidos.length - deCampo}</b></div>
        {cadastros && <button type="button" className="resumo-cartao resumo-cadastros" onClick={cadastros.abrir}>
          <Icone nome="cadastros" /><div><strong>Cadastros a conferir</strong><small>Abrir conferência</small></div>
          {cadastros.total !== null && <b>{cadastros.total}</b>}
        </button>}
      </div>}
    </div>
    <div hidden={emDetalhe}>
      {confirmado !== null && <p className="status confirmed" role="status">Pedido nº {confirmado} registrado.</p>}
        {podeRegistrar && novo && <PedidoBalcao usuarioId={usuarioId} onCancel={() => setNovo(false)} onSaved={(numero) => {
        setNovo(false);
        setConfirmado(numero);
        void carregar();
      }} />}
    </div>
    <div className={podeExpedir && !emDetalhe ? 'operacao-grade operacao-grade-com-faltas' : 'operacao-grade'}>
      <div className="fila-coluna">
        {erro && <div className="consulta-erro"><p className="erro" role="alert">{erro}</p>
          <button className="secondary" type="button" onClick={() => void carregar()}>Tentar novamente</button>
        </div>}
        {carregando && <p className="status" role="status">Carregando pedidos…</p>}
        {!carregando && !erro && pedidos.length === 0 && <EstadoVazio titulo="A fila ainda está vazia."
          descricao="Os pedidos registrados pelo vendedor ou no balcão aparecem aqui." />}
        {pedidos.length > 0 && <section className={emDetalhe ? 'fila fila-em-detalhe' : 'fila'}
          aria-label={emDetalhe ? 'Detalhes do pedido' : 'Pedidos na fila'}>
          <h2 hidden={emDetalhe}>Pedidos na fila</h2>
          <div className="fila-head" aria-hidden="true" hidden={emDetalhe}>
            <span>Pedido</span><span>Supermercado</span><span>Origem</span><span>Responsável</span><span>Fechamento</span>
          </div>
          {pedidos.map((pedido) => {
            const aberto = selecionado === pedido.numero;
            const saidaAberta = painel?.pedido === pedido.numero && painel.tipo === 'saida';
            const rotasAbertas = painel?.pedido === pedido.numero && painel.tipo === 'rotas';
            const podeAbrirRotas = podeAtribuirRotas && !pedido.retiradaImediata && !pedido.aguardaConfirmacao;
            const entregasAbertas = painel?.pedido === pedido.numero && painel.tipo === 'entregas';
            const correcoesAbertas = painel?.pedido === pedido.numero && painel.tipo === 'correcoes';
            return <details key={pedido.numero} className="pedido" open={aberto} hidden={emDetalhe && !aberto}>
              <summary className="pedido-resumo" id={`resumo-pedido-${pedido.numero}`} onClick={(evento) => {
                evento.preventDefault();
                alternarDetalhe(pedido.numero);
              }}>
                <strong className="pedido-id">#{pedido.numero}</strong>
                <span className="pedido-cliente">{pedido.cliente}</span>
                <span className="pedido-origem">
                  <span className={`etiqueta origem-${pedido.origem}`}>{pedido.origem === 'campo' ? 'Campo' : 'Balcão'}</span>
                  {pedido.origem === 'campo' && <span className={`etiqueta ${pedido.aguardaConfirmacao ? 'etiqueta-pendente' : 'etiqueta-ok'}`}>
                    {pedido.aguardaConfirmacao ? 'Aguardando confirmação' : 'Confirmado'}
                  </span>}
                  {podeVerCorrecoes && pedido.correcaoPendente && <small className="etiqueta etiqueta-pendente">Correção pendente</small>}
                </span>
                <span className="pedido-responsavel"><small>Responsável</small>{pedido.responsavel}</span>
                <span className="pedido-fechamento"><small>Fechamento</small>
                  <time dateTime={pedido.fechadoEm}>{data.format(new Date(pedido.fechadoEm))}</time>
                </span>
              </summary>
              {aberto && <div className="pedido-detail">
                <button type="button" className="secondary voltar-fila" onClick={() => alternarDetalhe(pedido.numero)}>
                  <Icone nome="voltar" /> Voltar para a fila
                </button>
                {pedido.retiradaImediata && <p className="retirada">Retirada imediata no balcão</p>}
                <section className="panel pedido-itens" aria-label="Itens do pedido">
                  <h2>Itens do pedido</h2>
                  <table className="itens-pedido" aria-label="Itens vigentes">
                    <thead><tr><th scope="col">Apresentação</th><th scope="col">Quantidade</th><th scope="col">Preço unitário</th></tr></thead>
                    <tbody>{pedido.itens.map((item) => <tr key={item.apresentacaoId}>
                      <td>{item.apresentacao}</td>
                      <td>{item.quantidade.replace('.', ',')} {item.unidade}</td>
                      <td>{dinheiro.format(item.precoUnitarioCentavos / 100)}</td>
                    </tr>)}</tbody>
                  </table>
                </section>
                {pedido.aguardaConfirmacao && <p className="status" role="status">
                  O pedido precisa ser confirmado no administrativo antes da saída física.
                </p>}
                {pedido.confirmacao && <p className="status">
                  Confirmado por {pedido.confirmacao.autor} em <time dateTime={pedido.confirmacao.quando}>
                    {data.format(new Date(pedido.confirmacao.quando))}
                  </time>. {pedido.confirmacao.motivo}
                </p>}
                {erroConfirmacao && <p className="erro" role="alert">{erroConfirmacao}</p>}
                <div className="actions pedido-acoes" role="group" aria-label="Operações do pedido">
                  {pedido.aguardaConfirmacao && podeConfirmar && <button type="button" disabled={confirmando !== null}
                    onClick={() => void confirmarPedido(pedido.numero)}>
                    {confirmando === pedido.numero ? 'Confirmando…' : 'Confirmar pedido'}
                  </button>}
                  {podeExpedir && !pedido.aguardaConfirmacao && <button type="button" className="secondary" aria-expanded={saidaAberta}
                    onClick={() => setPainel(saidaAberta ? null : { pedido: pedido.numero, tipo: 'saida' })}>
                    {saidaAberta ? 'Fechar saída' : 'Saída física'}
                  </button>}
                  {podeAbrirRotas && <button type="button" className="secondary" aria-expanded={rotasAbertas}
                    onClick={() => setPainel(rotasAbertas ? null : { pedido: pedido.numero, tipo: 'rotas' })}>
                    {rotasAbertas ? 'Fechar rotas' : 'Rotas da frota própria'}
                  </button>}
                  {podeVerEntregas && <button type="button" className="secondary" aria-expanded={entregasAbertas}
                    onClick={() => setPainel(entregasAbertas ? null : { pedido: pedido.numero, tipo: 'entregas' })}>
                    {entregasAbertas ? 'Fechar entregas' : 'Entregas'}
                  </button>}
                  {podeVerCorrecoes && pedido.origem === 'campo' && <button type="button" className="secondary" aria-expanded={correcoesAbertas}
                    onClick={() => setPainel(correcoesAbertas ? null : { pedido: pedido.numero, tipo: 'correcoes' })}>
                    {correcoesAbertas ? 'Fechar correções' : 'Correções'}
                  </button>}
                </div>
                {podeExpedir && !pedido.aguardaConfirmacao && saidaAberta && <SaidaPedido pedidoNumero={pedido.numero}
                  usuarioId={usuarioId} retiradaImediata={pedido.retiradaImediata} podeRegistrar={permite(perfis, 'web', 'registrarSaida')} />}
                {podeAbrirRotas && rotasAbertas && <RotasDoPedido pedidoNumero={pedido.numero} />}
                {entregasAbertas && podeVerEntregas && <EntregasPedido pedidoNumero={pedido.numero}
                  usuarioId={usuarioId} perfis={perfis} />}
                {correcoesAbertas && podeVerCorrecoes && <CorrecoesDoPedido pedido={pedido.numero}
                  podeAprovar={permite(perfis, 'web', 'aprovarCorrecao')} aoAprovar={() => void carregar()} />}
              </div>}
            </details>;
          })}
        </section>}
        {cursor !== null && !emDetalhe && <button className="secondary next" type="button" disabled={carregando}
          onClick={() => void carregar(cursor)}>Carregar pedidos anteriores</button>}
      </div>
      {permite(perfis, 'web', 'consultarEstoque') && !emDetalhe && <aside className="fila-faltas"><AvisoDeFaltas key={versaoFaltas} compacto /></aside>}
    </div>
  </div>;
}
