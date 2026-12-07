import { useState } from 'react';
import type { FormEvent } from 'react';
import { literal, object, safeParse, variant } from 'valibot';
import { id } from '../../../contracts/pilot.js';
import {
  contagemMaterialSchema, entregarMateriaisSchema, materiaisSchema, solicitacoesMateriaisSchema, solicitarMateriaisSchema, tiposMaterial,
} from '../../../contracts/materiais.js';
import type { Materiais as Quadro, SolicitacoesMateriais } from '../../../contracts/materiais.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { data, decimal, EstadoEnvio, etiquetaLote, medir, nomeApresentacao, Quando, useConsulta, useEnvio } from './operacao.js';

type Material = Quadro['materiais'][number];
type Solicitacao = SolicitacoesMateriais['solicitacoes'][number];
type Props = {
  usuarioId: number;
  podeSolicitar: boolean;
  podeContar: boolean;
  podeEntregar: boolean;
};
const envioSchema = variant('tipo', [
  object({ tipo: literal('contagem'), corpo: contagemMaterialSchema }),
  object({ tipo: literal('solicitacao'), corpo: solicitarMateriaisSchema }),
  object({ tipo: literal('entrega'), numero: id, corpo: entregarMateriaisSchema }),
]);
const rotas = { contagem: '/materiais/contagens', solicitacao: '/materiais/solicitacoes' };
const recibos = { contagem: 'Contagem registrada', solicitacao: 'Solicitação registrada', entrega: 'Entrega confirmada' };

function QuadroMateriais({ materiais }: Quadro) {
  return <section className="panel" aria-labelledby="saldo-materiais">
    <h2 id="saldo-materiais">Saldo disponível por local</h2>
    <div className="table-panel" role="region" tabIndex={0} aria-labelledby="saldo-materiais">
      <table>
        <thead><tr><th scope="col">Material</th><th scope="col">Depósito</th><th scope="col">Produção</th><th scope="col">Lotes</th></tr></thead>
        <tbody>{materiais.map((material) => <tr key={material.id}>
          <th scope="row">{nomeApresentacao(material)}<small>{tiposMaterial[material.tipoMaterial]}</small></th>
          <td>{medir(material.disponivelDeposito, material.unidade)}</td>
          <td>{medir(material.disponivelProducao, material.unidade)}</td>
          <td>{material.lotes.length > 0 ? <details>
            <summary aria-label={`Lotes de ${nomeApresentacao(material)}`}>Ver por lote</summary>
            <ul>{material.lotes.map((lote) => <li key={lote.loteId}>{etiquetaLote(lote)}: depósito {medir(lote.deposito, material.unidade)},
              Produção {medir(lote.producao, material.unidade)}</li>)}</ul>
          </details> : 'Sem saldo registrado'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function Contagem({ materiais, bloqueado, aoEnviar }: {
  materiais: Material[]; bloqueado: boolean; aoEnviar: (valor: unknown) => void;
}) {
  const [local, setLocal] = useState<'deposito' | 'producao'>('deposito');
  const [materialId, setMaterialId] = useState('');
  const [lotes, setLotes] = useState(() => [crypto.randomUUID()]);
  const disponiveis = materiais.filter((material) => local === 'deposito' ? !material.depositoInicializado : !material.producaoInicializada);
  const material = disponiveis.find(({ id }) => String(id) === materialId);

  function registrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!material) return;
    const dados = new FormData(evento.currentTarget);
    aoEnviar({ tipo: 'contagem', corpo: {
      operacaoId: crypto.randomUUID(), local, materialId: material.id,
      lotes: lotes.map((chave) => ({
        quantidade: decimal(String(dados.get(`quantidade-${chave}`) ?? '')),
        ...(material.unidade === 'kg' ? { codigo: dados.get(`codigo-${chave}`), validade: dados.get(`validade-${chave}`) } : {}),
      })),
    } });
  }

  return <form className="panel" onSubmit={registrar}>
    <h2>Contagem inicial</h2>
    <p>Registre o que já está fisicamente no local. Materiais com saldo anterior não precisam de nova contagem.</p>
    <fieldset disabled={bloqueado}>
      <div className="fluxo-campos">
        <label>Local<select value={local} onChange={(e) => {
          setLocal(e.target.value === 'producao' ? 'producao' : 'deposito');
          setMaterialId('');
          setLotes([crypto.randomUUID()]);
        }}><option value="deposito">Depósito</option><option value="producao">Produção</option></select></label>
        <label>Material<select required value={materialId} onChange={(e) => {
          setMaterialId(e.target.value);
          setLotes([crypto.randomUUID()]);
        }}>
          <option value="">{disponiveis.length ? 'Selecione o material' : 'Nenhum material para contar neste local'}</option>
          {disponiveis.map((item) => <option key={item.id} value={item.id}>{nomeApresentacao(item)}</option>)}
        </select></label>
      </div>
      {material && lotes.map((chave, indice) => <div className="fluxo-linha" key={chave}>
        <div className="fluxo-campos">
          {material.unidade === 'kg' && <>
            <label>Código do lote<input name={`codigo-${chave}`} required maxLength={80} /></label>
            <label>Validade do lote<input type="date" name={`validade-${chave}`} required /></label>
          </>}
          <label>Quantidade contada ({material.unidade})<input name={`quantidade-${chave}`}
            inputMode={material.unidade === 'kg' ? 'decimal' : 'numeric'} required /></label>
        </div>
        {lotes.length > 1 && <button className="secondary" type="button" onClick={() => setLotes(lotes.filter((id) => id !== chave))}>
          Remover lote {indice + 1}
        </button>}
      </div>)}
      <div className="actions">
        {material?.unidade === 'kg' && <button type="button" className="secondary" disabled={lotes.length >= 100}
          onClick={() => setLotes([...lotes, crypto.randomUUID()])}>Adicionar lote contado</button>}
        <button type="submit" disabled={!material}>Registrar contagem</button>
      </div>
    </fieldset>
  </form>;
}

function NovaSolicitacao({ materiais, bloqueado, aoEnviar }: {
  materiais: Material[]; bloqueado: boolean; aoEnviar: (valor: unknown) => void;
}) {
  const [itens, setItens] = useState(() => [{ chave: crypto.randomUUID(), materialId: '' }]);
  return <form className="panel" onSubmit={(evento) => {
    evento.preventDefault();
    const dados = new FormData(evento.currentTarget);
    aoEnviar({ tipo: 'solicitacao', corpo: { operacaoId: crypto.randomUUID(), itens: itens.map(({ chave, materialId }) => ({
      materialId: Number(materialId), quantidade: decimal(String(dados.get(chave) ?? '')),
    })) } });
  }}>
    <h2>Solicitar ao depósito</h2>
    <p>Informe quanto a Produção precisa receber. O saldo só muda quando o Estoque confirma a entrega.</p>
    <fieldset disabled={bloqueado}>
      {itens.map(({ chave, materialId }, indice) => {
        const material = materiais.find(({ id }) => String(id) === materialId);
        return <div className="fluxo-linha" key={chave}>
          <div className="fluxo-campos">
            <label>Material {indice + 1}<select value={materialId} required onChange={(e) => setItens(itens.map((item) =>
              item.chave === chave ? { ...item, materialId: e.target.value } : item))}>
              <option value="">Selecione o material</option>
              {materiais.map((item) => <option key={item.id} value={item.id}
                disabled={itens.some((linha) => linha.chave !== chave && linha.materialId === String(item.id))}>
                {nomeApresentacao(item)} ({tiposMaterial[item.tipoMaterial]})
              </option>)}
            </select></label>
            <label>Quantidade solicitada{material ? ` (${material.unidade})` : ''}<input name={chave}
              inputMode={material?.unidade === 'kg' ? 'decimal' : 'numeric'} required /></label>
          </div>
          {itens.length > 1 && <button type="button" className="secondary"
            onClick={() => setItens(itens.filter((item) => item.chave !== chave))}>Remover material {indice + 1}</button>}
        </div>;
      })}
      <div className="actions">
        <button type="button" className="secondary" disabled={itens.length >= Math.min(100, materiais.length)}
          onClick={() => setItens([...itens, { chave: crypto.randomUUID(), materialId: '' }])}>Adicionar material</button>
        <button type="submit">Enviar solicitação</button>
      </div>
    </fieldset>
  </form>;
}

function Entregar({ solicitacao, materiais, bloqueado, aoEnviar }: {
  solicitacao: Solicitacao; materiais: Quadro['materiais']; bloqueado: boolean; aoEnviar: (valor: unknown) => void;
}) {
  const pendentes = solicitacao.itens.filter(({ pendente }) => Number(pendente) > 0);
  const linhas = pendentes.flatMap((item) => {
    const lotes = materiais.find(({ id }) => id === item.materialId)?.lotes.filter(({ deposito }) => Number(deposito) > 0) ?? [];
    return lotes.length ? [{ item, lotes }] : [];
  });
  if (!pendentes.length) return null;
  if (!linhas.length) return <p>O depósito não tem saldo disponível para os materiais pendentes.</p>;
  return <form onSubmit={(e) => {
    e.preventDefault();
    const dados = new FormData(e.currentTarget);
    const lotes = linhas.flatMap((linha) => linha.lotes.flatMap(({ loteId }) => {
      const quantidade = decimal(String(dados.get(`lote-${loteId}`) ?? ''));
      return quantidade && Number(quantidade) !== 0 ? [{ loteId, quantidade }] : [];
    }));
    aoEnviar({ tipo: 'entrega', numero: solicitacao.numero, corpo: { operacaoId: crypto.randomUUID(), lotes } });
  }}>
    <h3>Registrar entrega</h3>
    <p>Preencha só os lotes que saíram do depósito nesta entrega. O restante continua pendente.</p>
    <fieldset disabled={bloqueado}>
      {linhas.map(({ item, lotes }) => <fieldset className="fluxo-grupo" key={item.materialId}>
        <legend>{nomeApresentacao(item)} · {medir(item.pendente, item.unidade)} pendentes</legend>
        {lotes.map((lote) => <label key={lote.loteId}>
          Entregar · {etiquetaLote(lote)} · {medir(lote.deposito, item.unidade)} no depósito
          <input name={`lote-${lote.loteId}`} inputMode={item.unidade === 'kg' ? 'decimal' : 'numeric'} />
        </label>)}
      </fieldset>)}
      <div className="actions"><button type="submit">Confirmar entrega</button></div>
    </fieldset>
  </form>;
}

function Registro({ solicitacao, podeEntregar, materiais, bloqueado, versaoEnvio, aoEnviar }: {
  solicitacao: Solicitacao; podeEntregar: boolean; materiais: Material[];
  bloqueado: boolean; versaoEnvio: number; aoEnviar: (valor: unknown) => void;
}) {
  const aberta = solicitacao.itens.some(({ pendente }) => Number(pendente) > 0);
  const parcial = solicitacao.entregas.length > 0;
  return <details className="panel fluxo-registro">
    <summary>Solicitação nº {solicitacao.numero} <span className={`etiqueta ${aberta ? 'etiqueta-pendente' : ''}`}>
      {aberta ? (parcial ? 'Atendida em parte' : 'Aguardando entrega') : 'Atendida'}
    </span></summary>
    <div className="fluxo-historico">
      <p>Solicitada por {solicitacao.responsavel} · <Quando valor={solicitacao.quando} /></p>
      <div className="table-panel" role="region" aria-label={`Quantidades da solicitação ${solicitacao.numero}`} tabIndex={0}>
        <table aria-label="Quantidades solicitadas, entregues e pendentes">
          <thead><tr><th scope="col">Material</th><th scope="col">Solicitada</th><th scope="col">Entregue</th><th scope="col">Pendente</th></tr></thead>
          <tbody>{solicitacao.itens.map((item) => <tr key={item.materialId}>
            <th scope="row">{nomeApresentacao(item)}</th><td>{medir(item.pedida, item.unidade)}</td>
            <td>{medir(item.entregue, item.unidade)}</td><td>{medir(item.pendente, item.unidade)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {podeEntregar && <Entregar key={versaoEnvio} {...{ solicitacao, materiais, bloqueado, aoEnviar }} />}
      {solicitacao.entregas.length > 0 && <section className="fluxo-historico" aria-label="Histórico de entregas">
        <h3>Histórico de entregas</h3>
        {solicitacao.entregas.map((entrega) => <article key={entrega.numero} className="fluxo-linha">
          <p><strong>Entrega nº {entrega.numero}</strong> · {entrega.responsavel} · <Quando valor={entrega.quando} /></p>
          <ul>{entrega.lotes.map((lote) => {
            const item = solicitacao.itens.find(({ materialId }) => materialId === lote.materialId);
            return <li key={lote.loteId}>{item && nomeApresentacao(item)}: {medir(lote.quantidade, item?.unidade ?? '')}
              {lote.codigo && lote.validade && ` · Lote ${lote.codigo} · ${data(lote.validade)}`}</li>;
          })}</ul>
        </article>)}
      </section>}
    </div>
  </details>;
}

export function Materiais({ usuarioId, podeSolicitar, podeContar, podeEntregar }: Props) {
  const [versao, setVersao] = useState(0);
  const [versaoEnvio, setVersaoEnvio] = useState(0);
  const atualizar = () => setVersao((atual) => atual + 1);
  const quadro = useConsulta('/materiais', materiaisSchema, versao);
  const historico = useConsulta('/materiais/solicitacoes', solicitacoesMateriaisSchema, versao);
  const envio = useEnvio(`amendoas-materiais-${usuarioId}`, envioSchema, (dados) => ({
    rota: dados.tipo === 'entrega' ? `${rotas.solicitacao}/${dados.numero}/entregas` : rotas[dados.tipo],
    corpo: dados.corpo, recibo: recibos[dados.tipo],
  }), () => { setVersaoEnvio((atual) => atual + 1); atualizar(); });
  const permissoes = { contagem: podeContar, solicitacao: podeSolicitar, entrega: podeEntregar };
  const pendente = envio.pendente;
  const carregando = quadro.carregando || historico.carregando;
  const bloqueado = carregando || envio.enviando;
  const materiais = quadro.dados?.materiais ?? [];

  function aoEnviar(valor: unknown) {
    const dados = safeParse(envioSchema, valor);
    if (dados.success) void envio.enviar(dados.output);
    else envio.setErro('Confira os lotes, as validades e as quantidades antes de enviar.');
  }

  return <div className="fluxo-producao">
    <CabecalhoPagina titulo="Materiais" descricao="Confira o saldo no depósito e na Produção e acompanhe as solicitações de materiais."
      acoes={<button type="button" className="secondary" onClick={atualizar} disabled={bloqueado}>Atualizar materiais</button>} />
    <EstadoEnvio {...envio} pendente={Boolean(pendente)}
      reenviar={pendente && permissoes[pendente.tipo] ? () => void envio.enviar(pendente) : undefined} />
    {carregando && <p className="status" role="status">Consultando materiais e solicitações…</p>}
    {(quadro.erro || historico.erro) && <p className="erro" role="alert">{quadro.erro || historico.erro}</p>}
    {quadro.dados && (materiais.length > 0 ? <QuadroMateriais materiais={materiais} />
      : <EstadoVazio titulo="Nenhum material cadastrado" descricao="O Administrador identifica os materiais no cadastro de Produtos." />)}
    {!pendente && materiais.length > 0 && podeContar && <Contagem key={`contagem-${versaoEnvio}`} {...{ materiais, bloqueado, aoEnviar }} />}
    {!pendente && materiais.length > 0 && podeSolicitar &&
      <NovaSolicitacao key={`solicitacao-${versaoEnvio}`} {...{ materiais, bloqueado, aoEnviar }} />}
    {historico.dados && <section className="fluxo-historico" aria-labelledby="solicitacoes-materiais">
      <h2 id="solicitacoes-materiais">Solicitações ao depósito</h2>
      {historico.dados.solicitacoes.length === 0 && <EstadoVazio titulo="Nenhuma solicitação registrada"
        descricao="As solicitações da Produção aparecem aqui com as quantidades entregues e pendentes." nivelTitulo="h3" />}
      {historico.dados.solicitacoes.map((solicitacao) => <Registro key={solicitacao.numero}
        podeEntregar={podeEntregar && Boolean(quadro.dados) && !pendente} {...{ solicitacao, materiais, bloqueado, versaoEnvio, aoEnviar }} />)}
    </section>}
  </div>;
}
