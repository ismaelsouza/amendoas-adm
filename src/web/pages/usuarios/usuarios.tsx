import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { parse } from 'valibot';
import { sessaoSchema, usuariosSchema } from '../../../contracts/pilot.js';
import type { Usuario } from '../../../contracts/pilot.js';
import { api, json } from '../../shared/api/index.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { Icone } from '../../shared/ui/icone.js';
import { nomesDePerfil } from '../../shared/ui/perfis.js';

const textoBusca = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();

export function Usuarios({ usuarioAtual }: { usuarioAtual: Usuario }) {
  const [lista, setLista] = useState<Usuario[]>([]);
  const [editando, setEditando] = useState<Usuario | 'novo' | null>(null);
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
  const encontrados = lista.filter((usuario) => (!perfil || usuario.perfil === perfil)
    && (textoBusca(usuario.nome).includes(termo) || textoBusca(usuario.login).includes(termo)));
  const contagem = new Map<string, number>();
  for (const usuario of lista) {
    contagem.set(usuario.perfil, (contagem.get(usuario.perfil) ?? 0) + 1);
  }

  return <>
    <CabecalhoPagina titulo="Usuários" descricao="Gerencie as contas e os perfis de acesso."
      acoes={!editando && <button type="button" onClick={() => { setEditando('novo'); setAviso(''); }}>Novo usuário</button>} />
    {aviso && <p className="status confirmed" role="status">{aviso}</p>}
    {erro && <div className="consulta-erro"><p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={() => void carregar()}>Tentar novamente</button>
    </div>}
    {editando && <Conta key={editando === 'novo' ? 'novo' : editando.id}
      usuario={editando === 'novo' ? null : editando} usuarioAtual={usuarioAtual}
      onCancel={() => setEditando(null)}
      onSaved={(usuario, trocouSenha) => {
        setEditando(null);
        if (usuario.id === usuarioAtual.id && trocouSenha) {
          window.location.reload();
          return;
        }
        setAviso('Cadastro salvo para ' + usuario.nome + '.');
        void carregar();
      }} />}
    {carregando && <p className="status" role="status">Carregando usuários…</p>}
    {!carregando && !erro && <section className="usuarios-resumo" aria-label="Resumo dos usuários">
      <div className="resumo-cartao"><Icone nome="usuarios" /><strong>Usuários cadastrados</strong><b>{lista.length}</b></div>
      <dl className="painel-perfis panel">{Object.entries(nomesDePerfil).map(([chave, nome]) =>
        <div key={chave}><dt>{nome}</dt><dd>{contagem.get(chave) ?? 0}</dd></div>)}</dl>
    </section>}
    {!carregando && !erro && lista.length === 0 &&
      <EstadoVazio titulo="Nenhum usuário cadastrado." descricao="Crie uma conta e escolha o perfil de acesso do usuário." />}
    {lista.length > 0 && <div className="panel usuarios-lista">
      <div className="usuarios-busca" role="search" aria-label="Buscar usuários">
        <label>Nome ou login<input type="search" value={busca} placeholder="Buscar por nome ou login"
          onChange={(evento) => setBusca(evento.target.value)} /></label>
        <label>Perfil de acesso<select value={perfil} onChange={(evento) => setPerfil(evento.target.value)}>
          <option value="">Todos os perfis</option>
          {Object.entries(nomesDePerfil).map(([chave, nome]) => <option value={chave} key={chave}>{nome}</option>)}
        </select></label>
      </div>
      {encontrados.length ? <div className="table-panel tabela-operacional" role="region" aria-label="Lista de usuários" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Nome</th><th scope="col">Login</th><th scope="col">Perfil</th><th scope="col">Ações</th></tr></thead>
        <tbody>{encontrados.map((usuario) => <tr key={usuario.id}>
          <th scope="row"><div className="usuario-nome">
            <span aria-hidden="true">{usuario.nome.trim().slice(0, 2).toLocaleUpperCase('pt-BR')}</span>{usuario.nome}
          </div></th>
          <td>{usuario.login}</td><td><span className="etiqueta" data-perfil={usuario.perfil}>{nomesDePerfil[usuario.perfil]}</span></td>
          <td><button className="link" type="button" aria-label={'Editar ' + usuario.nome}
            onClick={() => { setEditando(usuario); setAviso(''); }}>Editar</button></td>
        </tr>)}</tbody>
      </table>
      </div> : <EstadoVazio titulo="Nenhum usuário encontrado" descricao="Tente outro nome, login ou perfil de acesso." />}
    </div>}
  </>;
}

function Conta({ usuario, usuarioAtual, onSaved, onCancel }: {
  usuario: Usuario | null;
  usuarioAtual: Usuario;
  onSaved: (usuario: Usuario, trocouSenha: boolean) => void;
  onCancel: () => void;
}) {
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const proprioPerfil = usuario?.id === usuarioAtual.id;

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = new FormData(event.currentTarget);
    const senha = formulario.get('senha');
    const dados = {
      nome: formulario.get('nome'),
      login: formulario.get('login'),
      perfil: proprioPerfil ? usuarioAtual.perfil : formulario.get('perfil'),
      ...(senha ? { senha } : {}),
    };
    setSalvando(true);
    const resultado = await api(usuario ? '/usuarios/' + usuario.id : '/usuarios',
      (value) => parse(sessaoSchema, value), json(usuario ? 'PATCH' : 'POST', dados));
    setSalvando(false);
    if (resultado.success) onSaved(resultado.data, Boolean(senha));
    else setErro(resultado.mensagem);
  }

  return <form className="panel form-panel" onSubmit={salvar}>
    <h2>{usuario ? 'Editar usuário' : 'Novo usuário'}</h2>
    <label>Nome<input name="nome" defaultValue={usuario?.nome} required maxLength={120} /></label>
    <label>Login<input name="login" autoComplete="off" defaultValue={usuario?.login}
      required minLength={3} maxLength={60} pattern="[a-zA-Z0-9._\-]{3,60}" /></label>
    <label>Perfil<select name="perfil" disabled={proprioPerfil} defaultValue={usuario?.perfil ?? 'vendedor'}>
      {Object.entries(nomesDePerfil).map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
    </select></label>
    <label>{usuario ? 'Nova senha (opcional)' : 'Senha'}
      <input name="senha" type="password" autoComplete="new-password" required={!usuario} minLength={12} maxLength={128} />
    </label>
    {erro && <p className="erro" role="alert">{erro}</p>}
    <div className="actions">
      <button type="submit" disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar usuário'}</button>
      <button type="button" className="secondary" disabled={salvando} onClick={onCancel}>Cancelar</button>
    </div>
  </form>;
}
