import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { parse, safeParse } from 'valibot';
import { acessoPerfilSchema, canalSchema, nomesDasAcoes, nomesDosEscopos, permissoesEditaveis } from '../../../contracts/acesso.js';
import type { AcessoPerfil, Acao, Canal, Escopo } from '../../../contracts/acesso.js';
import { catalogoPerfisSchema, historicoPerfilSchema } from '../../../contracts/perfis.js';
import { api, json } from '../../shared/api/index.js';
import { CabecalhoPagina } from '../../shared/ui/pagina.js';
import { SituacaoPerfil } from './situacao.js';

const canais: Record<Canal, string> = { web: 'ADM web', app: 'App' };
const horario = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Belem' });

export function Perfis() {
  const [lista, setLista] = useState<AcessoPerfil[]>([]);
  const [ficha, setFicha] = useState<AcessoPerfil | 'novo' | null>(null);
  const [historico, setHistorico] = useState<AcessoPerfil | null>(null);
  const [revisao, setRevisao] = useState<AcessoPerfil | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [aviso, setAviso] = useState('');
  const carregar = useCallback(async (signal?: AbortSignal) => {
    setErro('');
    setCarregando(true);
    const r = await api('/perfis', (value) => parse(catalogoPerfisSchema, value), signal ? { signal } : undefined);
    if (signal?.aborted) return;
    setCarregando(false);
    if (r.success) setLista(r.data.perfis);
    else setErro(r.mensagem);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void carregar(controller.signal);
    return () => controller.abort();
  }, [carregar]);

  return <>
    <CabecalhoPagina titulo="Perfis e permissões" descricao="Defina as ações de cada perfil e atribua-o em Usuários."
      acoes={<button type="button" disabled={carregando} onClick={() => { setFicha('novo'); setHistorico(null); setRevisao(null); setAviso(''); }}>Novo perfil</button>} />
    {aviso && <p className="status confirmed" role="status">{aviso}</p>}
    {erro && <p className="erro" role="alert">{erro} <button type="button" className="link" onClick={() => void carregar()}>Tentar novamente</button></p>}
    {ficha && <FichaPerfil key={ficha === 'novo' ? 'novo' : ficha.codigo} perfil={ficha === 'novo' ? null : ficha}
      aoFechar={() => setFicha(null)} aoSalvar={(perfil) => {
        setFicha(null); setAviso(`Perfil ${perfil.nome} salvo.`); void carregar();
      }} />}
    {historico && <HistoricoPerfil key={historico.codigo} perfil={historico} aoFechar={() => setHistorico(null)} />}
    {revisao && <SituacaoPerfil key={revisao.codigo} codigo={revisao.codigo} aoFechar={() => setRevisao(null)} aoSalvar={() => {
      setRevisao(null); setAviso(`Situação de ${revisao.nome} atualizada.`); void carregar();
    }} />}
    {carregando && <p role="status">Carregando perfis…</p>}
    {lista.length > 0 && <div className="panel table-panel tabela-operacional" role="region" aria-label="Lista de perfis" tabIndex={0}>
      <table><thead><tr><th scope="col">Perfil</th><th scope="col">Canal</th><th scope="col">Permissões</th><th scope="col">Ações</th></tr></thead>
        <tbody>{lista.map((perfil) => <tr key={perfil.codigo}>
          <th scope="row">{perfil.nome}{perfil.codigo === 'administrador' && <small> · Protegido</small>}
            {!perfil.ativo && <small> · Inativo</small>}</th>
          <td>{canais[perfil.canal]}</td><td>{perfil.permissoes.length}</td>
          <td><div className="actions">
            <button type="button" className="link" aria-label={`${perfil.codigo === 'administrador' ? 'Ver' : 'Editar'} perfil ${perfil.nome}`}
              onClick={() => { setFicha(perfil); setHistorico(null); setRevisao(null); setAviso(''); }}>{perfil.codigo === 'administrador' ? 'Ver' : 'Editar'}</button>
            <button type="button" className="link" aria-label={`Histórico do perfil ${perfil.nome}`}
              onClick={() => { setHistorico(perfil); setFicha(null); setRevisao(null); setAviso(''); }}>Histórico</button>
            {perfil.codigo !== 'administrador' && <button type="button" className="link"
              aria-label={`${perfil.ativo ? 'Desativar' : 'Reativar'} perfil ${perfil.nome}`}
              onClick={() => { setRevisao(perfil); setFicha(null); setHistorico(null); setAviso(''); }}>
              {perfil.ativo ? 'Desativar' : 'Reativar'}
            </button>}
          </div></td>
        </tr>)}</tbody></table>
    </div>}
  </>;
}

function FichaPerfil({ perfil, aoFechar, aoSalvar }: {
  perfil: AcessoPerfil | null; aoFechar(): void; aoSalvar(perfil: AcessoPerfil): void;
}) {
  const [canal, setCanal] = useState<Canal>(perfil?.canal ?? 'web');
  const [permissoes, setPermissoes] = useState(perfil?.permissoes ?? []);
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const protegido = perfil?.codigo === 'administrador';
  const opcoes = protegido ? [] : permissoesEditaveis(canal, perfil?.codigo);
  const acoes = new Set(opcoes.map(({ acao }) => acao));
  const fixas = permissoes.filter(({ acao }) => !acoes.has(acao));

  function escolher(acao: Acao, escopo?: Escopo) {
    setPermissoes((atuais) => {
      const outras = atuais.filter((regra) => regra.acao !== acao);
      return escopo ? [...outras, { acao, escopo }] : outras;
    });
  }

  async function salvar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (ocupado || protegido) return;
    const nome = new FormData(evento.currentTarget).get('nome');
    setErro('');
    setOcupado(true);
    const dados = { nome, permissoes: permissoes.filter(({ acao }) => acoes.has(acao)), ...(!perfil && { canal }) };
    const r = await api(perfil ? `/perfis/${perfil.codigo}` : '/perfis', (valor) => parse(acessoPerfilSchema, valor),
      json(perfil ? 'PATCH' : 'POST', dados));
    setOcupado(false);
    if (r.success) aoSalvar(r.data);
    else setErro(r.mensagem);
  }

  return <form className="panel form-panel" onSubmit={salvar}>
    <h2>{protegido ? 'Perfil Administrador' : perfil ? `Editar ${perfil.nome}` : 'Novo perfil'}</h2>
    <label>Nome do perfil<input name="nome" defaultValue={perfil?.nome} required maxLength={120} disabled={protegido || ocupado} /></label>
    <label>Canal<select value={canal} disabled={Boolean(perfil) || ocupado} onChange={({ target }) => {
      const valor = safeParse(canalSchema, target.value);
      if (valor.success) { setCanal(valor.output); setPermissoes([]); }
    }}>
      <option value="web">ADM web</option><option value="app">App</option>
    </select></label>
    <fieldset className="selecao-perfis" disabled={ocupado}>
      <legend>Permissões</legend>
      {acoes.size === 0 && !fixas.length && <p>Este perfil ainda não tem ações disponíveis no canal.</p>}
      {[...acoes].map((acao) => {
        const atual = permissoes.find((regra) => regra.acao === acao);
        const escopos = opcoes.filter((regra) => regra.acao === acao).map((regra) => regra.escopo);
        const primeiro = escopos[0];
        return <div key={acao} className="permissao-opcao">
          <label className="checkbox"><input type="checkbox" checked={Boolean(atual)}
            onChange={({ target }) => escolher(acao, target.checked ? primeiro : undefined)} />{nomesDasAcoes[acao]}</label>
          {atual && escopos.length > 1 && <label>Escopo de {nomesDasAcoes[acao].toLowerCase()}
            <select value={atual.escopo} onChange={({ target }) => escolher(acao, escopos.find((e) => e === target.value))}>
              {escopos.map((escopo) => <option key={escopo} value={escopo}>{nomesDosEscopos[escopo]}</option>)}
            </select></label>}
        </div>;
      })}
      {fixas.length > 0 && <><p>Permissões protegidas</p><ul><ItensPermissoes permissoes={fixas} /></ul></>}
    </fieldset>
    {erro && <p className="erro" role="alert">{erro}</p>}
    <div className="actions">
      {!protegido && <button type="submit" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar perfil'}</button>}
      <button type="button" className="secondary" onClick={aoFechar} disabled={ocupado}>{protegido ? 'Fechar' : 'Cancelar'}</button>
    </div>
  </form>;
}

function ItensPermissoes({ permissoes }: { permissoes: AcessoPerfil['permissoes'] }) {
  return permissoes.map(({ acao, escopo }) => <li key={acao}>{nomesDasAcoes[acao]} · {nomesDosEscopos[escopo]}</li>);
}

function HistoricoPerfil({ perfil, aoFechar }: { perfil: AcessoPerfil; aoFechar(): void }) {
  const [dados, setDados] = useState(() => parse(historicoPerfilSchema, { alteracoes: [], proximoAntesDe: null }));
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(true);
  const carregar = useCallback(async (cursor: number | null, signal?: AbortSignal) => {
    setErro('');
    setOcupado(true);
    const consulta = cursor === null ? '' : `?antesDe=${cursor}`;
    const r = await api(`/perfis/${perfil.codigo}/historico${consulta}`, (valor) => parse(historicoPerfilSchema, valor),
      signal ? { signal } : undefined);
    if (signal?.aborted) return;
    setOcupado(false);
    if (r.success) setDados((antes) => ({ ...r.data, alteracoes: [...antes.alteracoes, ...r.data.alteracoes] }));
    else setErro(r.mensagem);
  }, [perfil.codigo]);
  useEffect(() => {
    const controller = new AbortController();
    void carregar(null, controller.signal);
    return () => controller.abort();
  }, [carregar]);

  return <section className="panel historico-atribuicoes" aria-label="Histórico do perfil">
    <div className="painel-titulo"><h2>Histórico de {perfil.nome}</h2>
      <button type="button" className="secondary" onClick={aoFechar}>Fechar histórico</button></div>
    {ocupado && <p role="status">Carregando histórico…</p>}
    {erro && <p className="erro" role="alert">{erro} <button type="button" className="link"
      onClick={() => void carregar(dados.proximoAntesDe)}>Tentar novamente</button></p>}
    {!ocupado && !erro && dados.alteracoes.length === 0 && <p>Nenhuma alteração registrada.</p>}
    {dados.alteracoes.map(({ id, autor, quando, tipo, antes, depois, contas }) => {
      const removidas = (antes?.permissoes ?? []).filter((regra) => !depois.permissoes.some(({ acao, escopo }) => acao === regra.acao && escopo === regra.escopo));
      const novas = depois.permissoes.filter((regra) => !antes?.permissoes.some(({ acao, escopo }) => acao === regra.acao && escopo === regra.escopo));
      return <article key={id} className="historico-entrega">
        <h3>Perfil {tipo}</h3>
        <p>{autor} · <time dateTime={quando}>{horario.format(new Date(quando))}</time></p>
        {antes && antes.nome !== depois.nome && <p>Nome: {antes.nome} → {depois.nome}</p>}
        {novas.length > 0 && <><strong>Adicionadas</strong><ul><ItensPermissoes permissoes={novas} /></ul></>}
        {removidas.length > 0 && <><strong>Retiradas</strong><ul><ItensPermissoes permissoes={removidas} /></ul></>}
        {contas.length > 0 && <><strong>{tipo === 'reativado' ? 'Vínculos restaurados' : 'Contas afetadas'}</strong>
          <ul>{contas.map(({ id, nome, login }) => <li key={id}>{nome} · {login}</li>)}</ul></>}
      </article>;
    })}
    {dados.proximoAntesDe !== null && <button type="button" className="secondary" disabled={ocupado || Boolean(erro)}
      onClick={() => void carregar(dados.proximoAntesDe)}>Ver alterações anteriores</button>}
  </section>;
}
