import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { literal, object, parse, safeParse, variant } from 'valibot';
import {
  conferirEntradaFracionamentoSchema, destinosFracionamentoSchema, fracionamentosSchema,
  lancarFracionamentoSchema, pedirSugestaoSchema, sugestaoFracionamentoSchema,
} from '../../../contracts/fracionamento.js';
import type { DestinosFracionamento, Fracionamentos } from '../../../contracts/fracionamento.js';
import { materiaisSchema } from '../../../contracts/materiais.js';
import type { Materiais } from '../../../contracts/materiais.js';
import { id } from '../../../contracts/pilot.js';
import { api, json } from '../../shared/api/index.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { data, decimal, EstadoEnvio, etiquetaLote, medir, nomeApresentacao, Quando, useConsulta, useEnvio } from './operacao.js';

type Fracionamento = Fracionamentos['fracionamentos'][number];
type Props = {
  usuarioId: number;
  podeConsultar: boolean;
  podeLancar: boolean;
  podeEncaminhar: boolean;
  podeConferir: boolean;
};
type GrupoEmEdicao = {
  chave: string; loteId: string; quantidade: string; peso: string; perda: string; motivo: string; validade: string;
};
const novoGrupo = (): GrupoEmEdicao => ({
  chave: crypto.randomUUID(), loteId: '', quantidade: '', peso: '', perda: '', motivo: '', validade: '',
});
const rota = '/producao/fracionamentos';
const envioSchema = variant('tipo', [
  object({ tipo: literal('lancamento'), corpo: lancarFracionamentoSchema }),
  object({ tipo: literal('encaminhamento'), numero: id }),
  object({ tipo: literal('conferencia'), numero: id, corpo: conferirEntradaFracionamentoSchema }),
]);
const calendarioLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Belem', dateStyle: 'short' });
const estados = { lancado: 'Aguardando chefia', encaminhado: 'Aguardando Estoque', conferido: 'Conferido' };

function Lancamento({ materiasPrimas, apresentacoes, bloqueado, aoEnviar }: {
  materiasPrimas: Materiais['materiais'];
  apresentacoes: DestinosFracionamento['apresentacoes'];
  bloqueado: boolean;
  aoEnviar: (valor: unknown) => void;
}) {
  const [materialId, setMaterialId] = useState('');
  const [pesoUnitario, setPesoUnitario] = useState('');
  const [quantidade, setQuantidade] = useState('');
  const [grupos, setGrupos] = useState(() => [novoGrupo()]);
  const [sugerindo, setSugerindo] = useState(false);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState('');
  const sugestaoEmCurso = useRef(false);
  const material = materiasPrimas.find(({ id }) => String(id) === materialId);
  const lotes = material?.lotes.filter(({ producao }) => Number(producao) > 0) ?? [];

  async function sugerir() {
    if (sugestaoEmCurso.current) return;
    setErro('');
    setAviso('');
    const dados = safeParse(pedirSugestaoSchema, { materialId: Number(materialId), pesoUnitario: decimal(pesoUnitario), quantidade: quantidade.trim() });
    if (!dados.success) return setErro('Selecione a matéria-prima e informe o peso e a quantidade inteira desejada.');
    sugestaoEmCurso.current = true;
    setSugerindo(true);
    const resposta = await api(`${rota}/sugestao`, (valor) => parse(sugestaoFracionamentoSchema, valor), json('POST', dados.output));
    sugestaoEmCurso.current = false;
    setSugerindo(false);
    if (!resposta.success) return setErro(resposta.mensagem);
    if (resposta.data.lotes.length > 100) return setErro('A sugestão excedeu 100 lotes. Informe uma quantidade menor.');
    if (!resposta.data.lotes.length) return setErro('Nenhum lote apto tem granel suficiente para uma unidade inteira.');
    setGrupos(resposta.data.lotes.map((lote) => ({ ...novoGrupo(), loteId: String(lote.loteId),
      quantidade: lote.quantidade, peso: lote.peso.replace('.', ',') })));
    setAviso(resposta.data.faltam === '0' ? 'Sugestão preenchida. Confira os grupos e as validades nas etiquetas.'
      : `O saldo apto não cobre ${resposta.data.faltam} unidade(s) da quantidade desejada. Confira os grupos sugeridos.`);
  }

  function alterar(chave: string, campos: Partial<GrupoEmEdicao>) {
    setGrupos((atuais) => atuais.map((grupo) => grupo.chave === chave ? { ...grupo, ...campos } : grupo));
  }

  function registrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const dados = new FormData(evento.currentTarget);
    const validadePadrao = dados.get('validade-padrao');
    aoEnviar({ tipo: 'lancamento', corpo: {
      operacaoId: crypto.randomUUID(), apresentacaoId: Number(dados.get('destino')), pesoUnitario: decimal(pesoUnitario),
      grupos: grupos.map(({ loteId, quantidade, peso, validade, perda, motivo }) => ({
        loteId: Number(loteId), quantidade: quantidade.trim(), peso: decimal(peso), validade: validade || validadePadrao,
        ...(decimal(perda) ? { perda: decimal(perda), motivo } : {}),
      })),
    } });
  }

  return <form className="panel" onSubmit={registrar}>
    <h2>Lançar fracionamento</h2>
    <p>Use o granel disponível na Produção. Cada pacote ou caixa deve ter um único lote de origem.</p>
    {erro && <p role="alert" className="erro">{erro}</p>}
    {aviso && <p role="status" className="status">{aviso}</p>}
    <fieldset disabled={bloqueado || sugerindo}>
      <div className="fluxo-campos">
        <label>Matéria-prima<select required value={materialId} onChange={(e) => {
          setMaterialId(e.target.value);
          setGrupos([novoGrupo()]);
          setErro('');
          setAviso('');
        }}>
          <option value="">Selecione o granel</option>
          {materiasPrimas.map((item) => <option key={item.id} value={item.id}>
            {nomeApresentacao(item)} · {medir(item.disponivelProducao, 'kg')} na Produção
          </option>)}
        </select></label>
        <label>Apresentação produzida<select name="destino" required defaultValue="">
          <option value="">Selecione o produto acabado</option>
          {apresentacoes.map((item) => <option key={item.id} value={item.id}>{nomeApresentacao(item)} ({item.unidade})</option>)}
        </select></label>
        <label>Peso por unidade (kg)<input value={pesoUnitario} onChange={(e) => setPesoUnitario(e.target.value)}
          placeholder="0,250" inputMode="decimal" required /></label>
      </div>
      <fieldset className="fluxo-grupo">
        <legend>Sugestão por vencimento</legend>
        <div className="fluxo-campos">
          <label>Quantidade desejada<input inputMode="numeric" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} /></label>
          <div className="actions"><button type="button" className="secondary" disabled={!lotes.length}
            onClick={() => void sugerir()}>{sugerindo ? 'Consultando…' : 'Preencher grupos sugeridos'}</button></div>
        </div>
      </fieldset>
      {material && !lotes.length && <p>Este material está sem saldo disponível na Produção.</p>}
      {lotes.length > 0 && <>
        <label>Validade comum dos grupos<input name="validade-padrao" type="date" /></label>
        <p>Use a validade comum ou informe a data da etiqueta de cada grupo.</p>
        {grupos.map((grupo, indice) => <fieldset className="fluxo-grupo" key={grupo.chave}>
          <legend>Grupo {indice + 1}</legend>
          <div className="fluxo-campos">
            <label>Lote de origem<select required value={grupo.loteId} onChange={(e) => alterar(grupo.chave, { loteId: e.target.value })}>
              <option value="">Selecione o lote</option>
              {lotes.map((lote) => <option key={lote.loteId} value={lote.loteId}>
                {etiquetaLote(lote)} · {medir(lote.producao, 'kg')}
              </option>)}
            </select></label>
            <label>Quantidade produzida<input required inputMode="numeric" value={grupo.quantidade}
              onChange={(e) => alterar(grupo.chave, { quantidade: e.target.value })} /></label>
            <label>Peso total retirado (kg)<input required inputMode="decimal" value={grupo.peso}
              onChange={(e) => alterar(grupo.chave, { peso: e.target.value })} /></label>
            <label>Validade deste grupo<input type="date" value={grupo.validade}
              onChange={(e) => alterar(grupo.chave, { validade: e.target.value })} /></label>
            <label>Perda incluída no peso total (kg)<input inputMode="decimal" value={grupo.perda}
              onChange={(e) => alterar(grupo.chave, { perda: e.target.value })} /></label>
            {decimal(grupo.perda) && <label>Motivo da perda<input required maxLength={240} value={grupo.motivo}
              onChange={(e) => alterar(grupo.chave, { motivo: e.target.value })} /></label>}
          </div>
          {grupos.length > 1 && <div className="actions"><button type="button" className="secondary"
            onClick={() => setGrupos(grupos.filter(({ chave }) => chave !== grupo.chave))}>Remover grupo {indice + 1}</button></div>}
        </fieldset>)}
        <div className="actions">
          <button type="button" className="secondary" disabled={grupos.length >= 100}
            onClick={() => setGrupos([...grupos, novoGrupo()])}>Adicionar grupo</button>
          <button type="submit">Registrar fracionamento</button>
        </div>
      </>}
    </fieldset>
  </form>;
}

function Conferencia({ fracionamento, bloqueado, aoEnviar }: {
  fracionamento: Fracionamento; bloqueado: boolean; aoEnviar: (envio: unknown) => void;
}) {
  const hoje = calendarioLocal.format(new Date());
  return <form onSubmit={(evento) => {
    evento.preventDefault();
    const dados = new FormData(evento.currentTarget);
    aoEnviar({ tipo: 'conferencia', numero: fracionamento.numero, corpo: {
      grupos: fracionamento.grupos.map((grupo) => ({
        id: grupo.id, apta: grupo.validade < hoje ? '0' : String(dados.get(`apta-${grupo.id}`) ?? '').trim(),
      })),
    } });
  }}>
    <h3>Conferir entrada</h3>
    <p>Informe quantas unidades de cada grupo estão aptas. Use 0 quando nenhuma puder entrar no estoque.</p>
    <fieldset disabled={bloqueado}>
      <div className="fluxo-campos">{fracionamento.grupos.map((grupo) => <label key={grupo.id}>
        Apta · {grupo.codigo} · {data(grupo.validade)} · até {grupo.quantidade}
        {grupo.validade < hoje ? <span>0 (vencido)</span> : <input name={`apta-${grupo.id}`} inputMode="numeric" pattern="0|[1-9][0-9]*" required />}
      </label>)}</div>
      <div className="actions"><button type="submit">Confirmar entrada</button></div>
    </fieldset>
  </form>;
}

function Historico({ fracionamento, podeEncaminhar, podeConferir, bloqueado, aoEnviar }: {
  fracionamento: Fracionamento; podeEncaminhar: boolean; podeConferir: boolean;
  bloqueado: boolean; aoEnviar: (envio: unknown) => void;
}) {
  const { numero, estado, lancamento, encaminhamento, conferencia, entradaNumero, grupos, unidade, pesoUnitario } = fracionamento;
  return <details className="panel fluxo-registro">
    <summary>Fracionamento nº {numero} · {nomeApresentacao(fracionamento)} <span className={`etiqueta ${estado === 'conferido' ? '' : 'etiqueta-pendente'}`}>
      {estados[estado]}
    </span></summary>
    <div className="fluxo-historico">
      <p>Peso por unidade: {medir(pesoUnitario, 'kg')}</p>
      <ul>
        <li>Lançado por {lancamento.responsavel} · <Quando valor={lancamento.quando} /></li>
        {encaminhamento && <li>Encaminhado por {encaminhamento.responsavel} · <Quando valor={encaminhamento.quando} /></li>}
        {conferencia && <li>Conferido por {conferencia.responsavel} · <Quando valor={conferencia.quando} />
          {entradaNumero ? ` · Entrada de estoque nº ${entradaNumero}` : ' · Nenhuma unidade apta'}</li>}
      </ul>
      <div className="table-panel" role="region" tabIndex={0} aria-label={`Grupos do fracionamento ${numero}`}>
        <table aria-label="Lotes, pesos e quantidades do fracionamento">
          <thead><tr><th scope="col">Origem</th><th scope="col">Validade da etiqueta</th><th scope="col">Produzida</th>
            <th scope="col">Peso retirado</th><th scope="col">Perda</th><th scope="col">Apta</th></tr></thead>
          <tbody>{grupos.map((grupo) => <tr key={grupo.id}>
            <th scope="row">{grupo.codigo}<small>Validade de origem: {data(grupo.validadeOrigem)}</small></th>
            <td>{data(grupo.validade)}</td><td>{medir(grupo.quantidade, unidade)}</td><td>{medir(grupo.peso, 'kg')}</td>
            <td>{medir(grupo.perda, 'kg')}{grupo.motivo && <small>{grupo.motivo}</small>}</td>
            <td>{grupo.apta === null ? 'A conferir' : medir(grupo.apta, unidade)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {podeEncaminhar && estado === 'lancado' && <div className="actions">
        <button type="button" disabled={bloqueado} onClick={() => aoEnviar({ tipo: 'encaminhamento', numero })}>
          Encaminhar para Estoque
        </button>
      </div>}
      {podeConferir && estado === 'encaminhado' && <Conferencia {...{ fracionamento, bloqueado, aoEnviar }} />}
    </div>
  </details>;
}

export function Fracionamentos({ usuarioId, podeConsultar, podeLancar, podeEncaminhar, podeConferir }: Props) {
  const [versao, setVersao] = useState(0);
  const [versaoEnvio, setVersaoEnvio] = useState(0);
  const atualizar = () => setVersao((atual) => atual + 1);
  const origens = useConsulta(podeLancar ? '/materiais' : null, materiaisSchema, versao);
  const destinos = useConsulta(podeLancar ? `${rota}/destinos` : null, destinosFracionamentoSchema, versao);
  const historico = useConsulta(podeConsultar ? rota : null, fracionamentosSchema, versao);
  const envio = useEnvio(`amendoas-fracionamentos-${usuarioId}`, envioSchema, (dados) => {
    if (dados.tipo === 'lancamento') return { rota, corpo: dados.corpo, recibo: 'Fracionamento registrado' };
    if (dados.tipo === 'encaminhamento') return { rota: `${rota}/${dados.numero}/encaminhamento`, corpo: {}, recibo: 'Fracionamento encaminhado' };
    return { rota: `${rota}/${dados.numero}/entrada`, corpo: dados.corpo, recibo: 'Conferência registrada para o fracionamento' };
  }, () => { setVersaoEnvio((atual) => atual + 1); atualizar(); });
  const permissoes = { lancamento: podeLancar, encaminhamento: podeEncaminhar, conferencia: podeConferir };
  const pendente = envio.pendente;
  const carregando = origens.carregando || destinos.carregando || historico.carregando;
  const bloqueado = carregando || envio.enviando;
  const materiasPrimas = origens.dados?.materiais.filter(({ unidade, tipoMaterial }) => unidade === 'kg' && tipoMaterial === 'materia_prima') ?? [];
  const apresentacoes = destinos.dados?.apresentacoes ?? [];

  function aoEnviar(valor: unknown) {
    const dados = safeParse(envioSchema, valor);
    if (dados.success) void envio.enviar(dados.output);
    else envio.setErro('Confira os lotes, as quantidades, os pesos e as validades informadas.');
  }

  return <div className="fluxo-producao">
    <CabecalhoPagina titulo="Fracionamentos" descricao="Acompanhe os lotes desde o consumo do granel até a entrada de produto acabado."
      acoes={<button className="secondary" type="button" onClick={atualizar} disabled={bloqueado}>Atualizar fracionamentos</button>} />
    <EstadoEnvio {...envio} pendente={Boolean(pendente)}
      reenviar={pendente && permissoes[pendente.tipo] ? () => void envio.enviar(pendente) : undefined} />
    {carregando && <p className="status" role="status">Consultando fracionamentos…</p>}
    {(origens.erro || destinos.erro || historico.erro) && <p className="erro" role="alert">{origens.erro || destinos.erro || historico.erro}</p>}
    {!pendente && podeLancar && origens.dados && destinos.dados && (materiasPrimas.length > 0 && apresentacoes.length > 0
      ? <Lancamento key={versaoEnvio} {...{ materiasPrimas, apresentacoes, bloqueado, aoEnviar }} />
      : <EstadoVazio titulo="Cadastro necessário para fracionar"
        descricao="Cadastre a matéria-prima em kg e a apresentação comercial em pacote ou caixa." />)}
    {historico.dados && <section className="fluxo-historico" aria-labelledby="historico-fracionamentos">
      <h2 id="historico-fracionamentos">Histórico de fracionamentos</h2>
      {historico.dados.fracionamentos.length === 0 && <EstadoVazio titulo="Nenhum fracionamento registrado"
        descricao="O histórico mostra os lançamentos, encaminhamentos e entradas conferidas pelo Estoque." nivelTitulo="h3" />}
      {historico.dados.fracionamentos.map((fracionamento) => <Historico key={fracionamento.numero} {...{ fracionamento, bloqueado, aoEnviar }}
        podeEncaminhar={podeEncaminhar && !pendente} podeConferir={podeConferir && !pendente} />)}
    </section>}
  </div>;
}
