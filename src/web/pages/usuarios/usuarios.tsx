import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { parse } from 'valibot';
import { codigosDosPerfis, perfisIniciais } from '../../../contracts/acesso.js';
import type { Canal, Perfil } from '../../../contracts/acesso.js';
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
  const [editando, setEditando] = useState<UsuarioComPerfis | 'novo' | null>(null);
  const [historico, setHistorico] = useState<UsuarioComPerfis | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [perfil, setPerfil] = useState('');

  const carregar = useCallback(async (signal?: AbortSignal) => {
    setCarregando(true);
    setErro('');
    const resultado = await api('/usuarios', (value) => parse(usuariosSchema, value), signal ? { signal } : undefined);
    if (signal?.aborted) return;
    setCarregando(false);
    if (resultado.success) setLista(resultado.data.usuarios);
    else setErro(resultado.mensagem);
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
      acoes={!editando && <button type="button" onClick={() => { setEditando('novo'); setHistorico(null); setAviso(''); }}>Novo usuário</button>} />
    {aviso && <p className="status confirmed" role="status">{aviso}</p>}
    {erro && <div className="consulta-erro"><p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={() => void carregar()}>Tentar novamente</button>
    </div>}
    {editando && <Conta key={editando === 'novo' ? 'novo' : editando.id}
      usuario={editando === 'novo' ? null : editando} usuarioAtual={usuarioAtual}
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
    {historico && <Historico key={historico.id} usuario={historico} aoFechar={() => setHistorico(null)} />}
    {carregando && <p className="status" role="status">Carregando usuários…</p>}
    {!carregando && !erro && <section className="usuarios-resumo" aria-label="Resumo dos usuários">
      <div className="resumo-cartao"><Icone nome="usuarios" /><strong>Usuários cadastrados</strong><b>{lista.length}</b></div>
      <dl className="painel-perfis panel">{Object.entries(perfisIniciais).map(([chave, { nome }]) =>
        <div key={chave}><dt>{nome}</dt><dd>{contagem.get(chave) ?? 0}</dd></div>)}</dl>
    </section>}
    {!carregando && !erro && lista.length === 0 &&
      <EstadoVazio titulo="Nenhum usuário cadastrado." descricao="Crie uma conta e escolha os perfis de acesso do usuário." />}
    {lista.length > 0 && <div className="panel usuarios-lista">
      <div className="usuarios-busca" role="search" aria-label="Buscar usuários">
        <label>Nome ou login<input type="search" value={busca} placeholder="Buscar por nome ou login"
          onChange={(evento) => setBusca(evento.target.value)} /></label>
        <label>Perfil de acesso<select value={perfil} onChange={(evento) => setPerfil(evento.target.value)}>
          <option value="">Todos os perfis</option>
          {Object.entries(perfisIniciais).map(([chave, { nome }]) => <option value={chave} key={chave}>{nome}</option>)}
        </select></label>
      </div>
      {encontrados.length ? <div className="table-panel tabela-operacional" role="region" aria-label="Lista de usuários" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Nome</th><th scope="col">Login</th><th scope="col">Perfis</th><th scope="col">Ações</th></tr></thead>
        <tbody>{encontrados.map((usuario) => <tr key={usuario.id}>
          <th scope="row"><div className="usuario-nome">
            <span aria-hidden="true">{usuario.nome.trim().slice(0, 2).toLocaleUpperCase('pt-BR')}</span>{usuario.nome}
          </div></th>
          <td>{usuario.login}</td>
          <td><div className="perfis-da-conta">{usuario.perfis.length === 0 ? 'Sem acesso' : usuario.perfis.map((perfil) =>
            <span key={perfil} className="etiqueta" data-perfil={perfil}>{perfisIniciais[perfil].nome}</span>)}</div></td>
          <td><div className="actions">
            <button className="link" type="button" aria-label={'Editar ' + usuario.nome}
              onClick={() => { setEditando(usuario); setHistorico(null); setAviso(''); }}>Editar</button>
            <button className="link" type="button" aria-label={'Histórico de ' + usuario.nome}
              onClick={() => { setHistorico(usuario); setEditando(null); setAviso(''); }}>Histórico</button>
          </div></td>
        </tr>)}</tbody>
      </table>
      </div> : <EstadoVazio titulo="Nenhum usuário encontrado" descricao="Tente outro nome, login ou perfil de acesso." />}
    </div>}
  </>;
}

function Conta({ usuario, usuarioAtual, onSaved, onCancel }: {
  usuario: UsuarioComPerfis | null;
  usuarioAtual: UsuarioComPerfis;
  onSaved: (usuario: UsuarioComPerfis, trocouSenha: boolean) => void;
  onCancel: () => void;
}) {
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [perfis, setPerfis] = useState<Perfil[]>(usuario?.perfis ?? ['vendedor']);
  const [canal, setCanal] = useState<Canal>(() => {
    const [perfil] = perfis;
    return perfil ? perfisIniciais[perfil].canal : 'web';
  });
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
    <label>Canal de acesso<select value={canal} disabled={proprioPerfil || salvando} onChange={({ target }) => {
      setCanal(target.value === 'app' ? 'app' : 'web');
      setPerfis([]);
    }}>
      <option value="web">ADM web</option>
      <option value="app">App</option>
    </select></label>
    <fieldset className="selecao-perfis" disabled={salvando} aria-describedby="ajuda-perfis">
      <legend>Perfis de acesso</legend>
      <p id="ajuda-perfis">Selecione os perfis do mesmo canal. Financeiro, Produção e Entregador ganham acesso à medida que suas rotinas são publicadas.</p>
      <div className="selecao-perfis-opcoes">
        {codigosDosPerfis.filter((perfil) => perfisIniciais[perfil].canal === canal).map((perfil) =>
          <label className="checkbox" key={perfil}><input type="checkbox" checked={perfis.includes(perfil)}
            disabled={proprioPerfil && perfil === 'administrador'}
            onChange={({ target }) => {
              const selecionado = target.checked;
              setPerfis((atuais) => selecionado ? [...atuais, perfil] : atuais.filter((atual) => atual !== perfil));
            }} />
            {perfisIniciais[perfil].nome}</label>)}
      </div>
      {proprioPerfil && <p>Você precisa manter o perfil Administrador na sua conta.</p>}
      {perfis.length === 0 && <p className="status">{usuario
        ? 'Ao salvar sem perfis, esta conta ficará sem acesso.' : 'Selecione pelo menos um perfil para criar a conta.'}</p>}
    </fieldset>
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
