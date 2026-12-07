import { useEffect, useState } from 'react';
import { parse } from 'valibot';
import type { InferOutput } from 'valibot';
import { nomesDasAcoes, nomesDosEscopos } from '../../../contracts/acesso.js';
import { impactoPerfilSchema } from '../../../contracts/perfis.js';
import { api, json } from '../../shared/api/index.js';

export function SituacaoPerfil({ codigo, aoFechar, aoSalvar }: { codigo: string; aoFechar(): void; aoSalvar(): void }) {
  const [impacto, setImpacto] = useState<InferOutput<typeof impactoPerfilSchema> | null>(null);
  const [restaurar, setRestaurar] = useState<number[]>([]);
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const rota = `/perfis/${codigo}/situacao`;
  useEffect(() => {
    const c = new AbortController();
    void api(rota, (valor) => parse(impactoPerfilSchema, valor), { signal: c.signal }).then((r) => {
      if (c.signal.aborted) return;
      if (r.success) setImpacto(r.data);
      else setErro(r.mensagem);
    });
    return () => c.abort();
  }, [rota]);

  async function confirmar() {
    if (!impacto || ocupado) return;
    setOcupado(true);
    setErro('');
    const contasAfetadas = impacto.contas.map(({ id }) => id);
    const ativo = !impacto.perfil.ativo;
    const r = await api(rota, () => null, json('PATCH', { ativo, contasAfetadas, ...(ativo && { restaurar }) }));
    setOcupado(false);
    if (r.success) aoSalvar();
    else setErro(r.mensagem);
  }

  const acao = impacto?.perfil.ativo ? 'Desativar' : 'Reativar';
  return <section className="panel form-panel" aria-label="Revisão da situação do perfil">
    <h2>{impacto ? `${acao} ${impacto.perfil.nome}` : 'Revisar perfil'}</h2>
    {erro && <p className="erro" role="alert">{erro}</p>}
    {!impacto && !erro && <p role="status">Consultando contas afetadas…</p>}
    {impacto && <>
      <p>{impacto.perfil.ativo ? 'As contas abaixo perderão as permissões deste perfil.' : 'Escolha as contas que voltarão a ter este perfil.'}</p>
      <fieldset disabled={ocupado}><legend>Contas vinculadas</legend>
        {impacto.contas.length === 0 && <p>Nenhuma conta vinculada.</p>}
        {impacto.contas.map(({ id, nome, login, ativo }) => impacto.perfil.ativo
          ? <p key={id}>{nome} · {login}{ativo ? '' : ' · Conta inativa'}</p>
          : <label className="checkbox" key={id}><input type="checkbox" checked={restaurar.includes(id)} onChange={({ target }) => {
            const escolhido = target.checked;
            setRestaurar((atuais) => escolhido ? [...atuais, id] : atuais.filter((valor) => valor !== id));
          }} />{nome} · {login}{ativo ? '' : ' · Conta inativa'}</label>)}
      </fieldset>
      <details><summary>Permissões deste perfil</summary><ul>{impacto.perfil.permissoes.map(({ acao, escopo }) =>
        <li key={acao}>{nomesDasAcoes[acao]} · {nomesDosEscopos[escopo]}</li>)}</ul></details>
    </>}
    <div className="actions">
      {impacto && <button type="button" disabled={ocupado} onClick={() => void confirmar()}>{acao} perfil</button>}
      <button type="button" className="secondary" disabled={ocupado} onClick={aoFechar}>Cancelar</button>
    </div>
  </section>;
}
