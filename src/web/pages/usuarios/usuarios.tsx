import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { parse } from 'valibot';
import { nomesDasAcoes, nomesDosEscopos } from '../../../contracts/acesso.js';
import type { AcessoPerfil, Perfil } from '../../../contracts/acesso.js';
import { catalogoPerfisSchema } from '../../../contracts/perfis.js';
import { usuarioComPerfisSchema, usuariosSchema } from '../../../contracts/pilot.js';
import type { UsuarioComPerfis } from '../../../contracts/pilot.js';
import { api, json } from '../../shared/api/index.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { Icone } from '../../shared/ui/icone.js';
import { Historico } from './historico.js';

const textoBusca = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();

export function Usuarios({ usuarioAtual, aoEditarContaAtual }: {
  usuarioAtual: UsuarioComPerfis;
  aoEditarContaAtual: (usuario: UsuarioComPerfis) => void;
}) {
  const [lista, setLista] = useState<UsuarioComPerfis[]>([]);
  const [catalogo, setCatalogo] = useState<AcessoPerfil[]>([]);
  const [editando, setEditando] = useState<UsuarioComPerfis | 'novo' | null>(null);
  const [historico, setHistorico] = useState<UsuarioComPerfis | null>(null);
  const [revisao, setRevisao] = useState<UsuarioComPerfis | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [perfil, setPerfil] = useState('');

  const carregar = useCallback(async (signal?: AbortSignal) => {
    setCarregando(true);
    setErro('');
    const opcoes = signal ? { signal } : undefined;
    const [resultado, perfis] = await Promise.all([
      api('/usuarios', (value) => parse(usuariosSchema, value), opcoes),
      api('/perfis', (value) => parse(catalogoPerfisSchema, value), opcoes),
    ]);
    if (signal?.aborted) return;
    setCarregando(false);
    if (resultado.success) setLista(resultado.data.usuarios);
    else setErro(resultado.mensagem);
    if (perfis.success) setCatalogo(perfis.data.perfis);
    else setErro(perfis.mensagem);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void carregar(controller.signal);
    return () => controller.abort();
  }, [carregar]);

  const termo = textoBusca(busca);
  const encontrados = lista.filter((usuario) => (!perfil || usuario.perfis.some((atual) => atual === perfil))
    && (textoBusca(usuario.nome).includes(termo) || textoBusca(usuario.login).includes(termo)));
  const contagem = new Map<string, number>();
  for (const usuario of lista) {
    for (const perfil of usuario.perfis) contagem.set(perfil, (contagem.get(perfil) ?? 0) + 1);
  }

  return <>
    <CabecalhoPagina titulo="Usuários" descricao="Gerencie as contas e os perfis de acesso."
      acoes={!editando && !carregando && !erro && <button type="button" onClick={() => { setEditando('novo'); setHistorico(null); setRevisao(null); setAviso(''); }}>Novo usuário</button>} />
    {aviso && <p className="status confirmed" role="status">{aviso}</p>}
    {erro && <div className="consulta-erro"><p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={() => void carregar()}>Tentar novamente</button>
    </div>}
    {editando && <Conta key={editando === 'novo' ? 'novo' : editando.id}
      usuario={editando === 'novo' ? null : editando} usuarioAtual={usuarioAtual} catalogo={catalogo}
      onCancel={() => setEditando(null)}
      onSaved={(usuario, trocouSenha) => {
        setEditando(null);
        if (usuario.id === usuarioAtual.id) {
          if (trocouSenha) {
            window.location.reload();
            return;
          }
          aoEditarContaAtual(usuario);
        }
        setAviso('Cadastro salvo para ' + usuario.nome + '.');
        void carregar();
      }} />}
    {historico && <Historico key={historico.id} usuario={historico} catalogo={catalogo} aoFechar={() => setHistorico(null)} />}
    {revisao && <SituacaoConta key={revisao.id} usuario={revisao} aoFechar={() => setRevisao(null)} aoSalvar={() => {
      setRevisao(null); setAviso('Situação da conta atualizada.'); void carregar();
    }} />}
    {carregando && <p className="status" role="status">Carregando usuários…</p>}
    {!carregando && !erro && <section className="usuarios-resumo" aria-label="Resumo dos usuários">
      <div className="resumo-cartao"><Icone nome="usuarios" /><strong>Usuários cadastrados</strong><b>{lista.length}</b></div>
      <dl className="painel-perfis panel">{catalogo.map(({ codigo, nome }) =>
        <div key={codigo}><dt>{nome}</dt><dd>{contagem.get(codigo) ?? 0}</dd></div>)}</dl>
    </section>}
    {!carregando && !erro && lista.length === 0 &&
      <EstadoVazio titulo="Nenhum usuário cadastrado." descricao="Crie uma conta e escolha os perfis de acesso do usuário." />}
    {lista.length > 0 && <div className="panel usuarios-lista">
      <div className="usuarios-busca" role="search" aria-label="Buscar usuários">
        <label>Nome ou login<input type="search" value={busca} placeholder="Buscar por nome ou login"
          onChange={(evento) => setBusca(evento.target.value)} /></label>
        <label>Perfil de acesso<select value={perfil} onChange={(evento) => setPerfil(evento.target.value)}>
          <option value="">Todos os perfis</option>
          {catalogo.map(({ codigo, nome }) => <option value={codigo} key={codigo}>{nome}</option>)}
        </select></label>
      </div>
      {encontrados.length ? <div className="table-panel tabela-operacional" role="region" aria-label="Lista de usuários" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Nome</th><th scope="col">Login</th><th scope="col">Perfis</th><th scope="col">Ações</th></tr></thead>
        <tbody>{encontrados.map((usuario) => <tr key={usuario.id}>
          <th scope="row"><div className="usuario-nome">
            <span aria-hidden="true">{usuario.nome.trim().slice(0, 2).toLocaleUpperCase('pt-BR')}</span>
            {usuario.nome}{!usuario.ativo && <small>Conta inativa</small>}
          </div></th>
          <td>{usuario.login}</td>
          <td><div className="perfis-da-conta">{usuario.acessos.length === 0 ? 'Sem acesso' : usuario.acessos.map(({ codigo, nome, ativo }) =>
            <span key={codigo} className="etiqueta" data-perfil={codigo}>{nome}{ativo ? '' : ' · Inativo'}</span>)}</div></td>
          <td><div className="actions">
            {usuario.ativo && <button className="link" type="button" aria-label={'Editar ' + usuario.nome}
              onClick={() => { setEditando(usuario); setHistorico(null); setRevisao(null); setAviso(''); }}>Editar</button>}
            <button className="link" type="button" aria-label={'Histórico de ' + usuario.nome}
              onClick={() => { setHistorico(usuario); setEditando(null); setRevisao(null); setAviso(''); }}>Histórico</button>
            {usuario.id !== usuarioAtual.id && <button className="link" type="button"
              aria-label={`${usuario.ativo ? 'Desativar' : 'Reativar'} ${usuario.nome}`}
              onClick={() => { setRevisao(usuario); setEditando(null); setHistorico(null); setAviso(''); }}>
              {usuario.ativo ? 'Desativar' : 'Reativar'}
            </button>}
          </div></td>
        </tr>)}</tbody>
      </table>
      </div> : <EstadoVazio titulo="Nenhum usuário encontrado" descricao="Tente outro nome, login ou perfil de acesso." />}
    </div>}
  </>;
}

function Conta({ usuario, usuarioAtual, catalogo, onSaved, onCancel }: {
  usuario: UsuarioComPerfis | null;
  usuarioAtual: UsuarioComPerfis;
  catalogo: AcessoPerfil[];
  onSaved: (usuario: UsuarioComPerfis, trocouSenha: boolean) => void;
  onCancel: () => void;
}) {
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [perfis, setPerfis] = useState<Perfil[]>(usuario?.perfis ?? ['vendedor']);
  const proprioPerfil = usuario?.id === usuarioAtual.id;

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = new FormData(event.currentTarget);
    const senha = formulario.get('senha');
    const dados = {
      nome: formulario.get('nome'),
      login: formulario.get('login'),
      perfis,
      ...(senha ? { senha } : {}),
    };
    setSalvando(true);
    const resultado = await api(usuario ? '/usuarios/' + usuario.id : '/usuarios',
      (value) => parse(usuarioComPerfisSchema, value), json(usuario ? 'PATCH' : 'POST', dados));
    setSalvando(false);
    if (resultado.success) onSaved(resultado.data, Boolean(senha));
    else setErro(resultado.mensagem);
  }

  return <form className="panel form-panel" onSubmit={salvar}>
    <h2>{usuario ? 'Editar usuário' : 'Novo usuário'}</h2>
    <label>Nome<input name="nome" defaultValue={usuario?.nome} required maxLength={120} /></label>
    <label>Login<input name="login" autoComplete="off" defaultValue={usuario?.login}
      required minLength={3} maxLength={60} pattern="[a-zA-Z0-9._\-]{3,60}" /></label>
    <p id="ajuda-perfis">Selecione os perfis para cada canal. A conta usa o mesmo login e uma sessão separada em cada um.</p>
    {(['web', 'app'] as const).map((canal) => <fieldset key={canal} className="selecao-perfis" disabled={salvando} aria-describedby="ajuda-perfis">
      <legend>Perfis do {canal === 'web' ? 'ADM web' : 'App'}</legend>
      <div className="selecao-perfis-opcoes">
        {catalogo.filter((perfil) => perfil.canal === canal && (perfil.ativo || usuario?.perfis.includes(perfil.codigo)))
          .map(({ codigo, nome, ativo }) =>
          <label className="checkbox" key={codigo}><input type="checkbox" checked={perfis.includes(codigo)}
            disabled={(proprioPerfil && codigo === 'administrador') || (!ativo && !perfis.includes(codigo))}
            onChange={({ target }) => {
              const selecionado = target.checked;
              setPerfis((atuais) => selecionado ? [...atuais, codigo] : atuais.filter((atual) => atual !== codigo));
            }} />
            {nome}{ativo ? '' : ' · Inativo'}</label>)}
      </div>
    </fieldset>)}
    {perfis.length > 0 && <details><summary>Permissões por perfil selecionado</summary>
        {catalogo.filter(({ codigo }) => perfis.includes(codigo)).map(({ codigo, nome, permissoes }) => <div key={codigo}>
          <strong>{nome}</strong>
          {permissoes.length > 0 ? <ul>{permissoes.map(({ acao, escopo }) =>
            <li key={acao}>{nomesDasAcoes[acao]} · {nomesDosEscopos[escopo]}</li>)}</ul> : <p>Sem ações disponíveis.</p>}
        </div>)}
    </details>}
    {proprioPerfil && <p>Você precisa manter o perfil Administrador na sua conta.</p>}
    {perfis.length === 0 && <p className="status">{usuario
      ? 'Ao salvar sem perfis, esta conta ficará sem acesso.' : 'Selecione pelo menos um perfil para criar a conta.'}</p>}
    <label>{usuario ? 'Nova senha (opcional)' : 'Senha'}
      <input name="senha" type="password" autoComplete="new-password" required={!usuario} minLength={12} maxLength={128} />
    </label>
    {erro && <p className="erro" role="alert">{erro}</p>}
    <div className="actions">
      <button type="submit" disabled={salvando || (!usuario && perfis.length === 0)}>{salvando ? 'Salvando…' : 'Salvar usuário'}</button>
      <button type="button" className="secondary" disabled={salvando} onClick={onCancel}>Cancelar</button>
    </div>
  </form>;
}

function SituacaoConta({ usuario, aoFechar, aoSalvar }: { usuario: UsuarioComPerfis; aoFechar(): void; aoSalvar(): void }) {
  const [perfis, setPerfis] = useState<string[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const acao = usuario.ativo ? 'Desativar' : 'Reativar';
  async function confirmar() {
    setOcupado(true);
    setErro('');
    const r = await api(`/usuarios/${usuario.id}/situacao`, () => null,
      json('PATCH', usuario.ativo ? { ativo: false } : { ativo: true, perfis }));
    setOcupado(false);
    if (r.success) aoSalvar();
    else setErro(r.mensagem);
  }

  return <section className="panel form-panel" aria-label="Revisão da situação da conta">
    <h2>{acao} {usuario.nome}</h2>
    <p>{usuario.ativo ? 'A conta perderá acesso aos dois canais. Os vínculos e o histórico serão preservados.'
      : 'Revise quais dos perfis anteriores ficarão disponíveis nesta conta.'}</p>
    <fieldset disabled={ocupado}><legend>Perfis da conta</legend>
      {usuario.acessos.length === 0 && <p>Nenhum perfil vinculado.</p>}
      {usuario.acessos.map(({ codigo, nome, ativo, canal, permissoes }) => <div key={codigo}>
        {usuario.ativo ? <p>{nome}{ativo ? '' : ' · Inativo'}</p> : <label className="checkbox">
          <input type="checkbox" checked={perfis.includes(codigo)} disabled={!ativo} onChange={({ target }) => {
            const escolhido = target.checked;
            setPerfis((atuais) => escolhido ? [...atuais, codigo] : atuais.filter((valor) => valor !== codigo));
          }} />{nome} · {canal === 'web' ? 'ADM web' : 'App'}{ativo ? '' : ' · Perfil inativo'}
        </label>}
        {!usuario.ativo && ativo && permissoes.length > 0 && <details><summary>Permissões de {nome}</summary>
          <ul>{permissoes.map(({ acao, escopo }) => <li key={acao}>{nomesDasAcoes[acao]} · {nomesDosEscopos[escopo]}</li>)}</ul>
        </details>}
      </div>)}
    </fieldset>
    {!usuario.ativo && perfis.length === 0 && <p className="status">Sem perfis selecionados, a conta continuará sem acesso.</p>}
    {erro && <p className="erro" role="alert">{erro}</p>}
    <div className="actions"><button type="button" disabled={ocupado} onClick={() => void confirmar()}>{acao} conta</button>
      <button type="button" className="secondary" disabled={ocupado} onClick={aoFechar}>Cancelar</button></div>
  </section>;
}
