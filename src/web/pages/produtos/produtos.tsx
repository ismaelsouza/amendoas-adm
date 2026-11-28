import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { nullable, parse, safeParse, strictObject, transform, union, pipe } from 'valibot';
import { catalogoProdutosSchema, novoProdutoSchema, produtoCadastradoSchema, versaoFotoSchema } from '../../../contracts/catalogo.js';
import type { Produto } from '../../../contracts/catalogo.js';
import { api, json } from '../../shared/api/index.js';
import { CabecalhoPagina, EstadoVazio } from '../../shared/ui/pagina.js';
import { CamposApresentacao, lerApresentacao, rotulosUnidade } from './campos-apresentacao.js';
import { EditarProduto } from './editar-produto.js';
import { Miniatura, motivoFotoInvalida, SeletorFoto, uploadFoto, urlFoto } from './foto.js';
import './produtos.css';

const dinheiro = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const envioPendenteSchema = union([
  strictObject({ produto: novoProdutoSchema, fotoHash: nullable(versaoFotoSchema) }),
  pipe(novoProdutoSchema, transform((produto) => ({ produto, fotoHash: null }))),
]);

function recuperarCadastro(chave: string) {
  try {
    const salvo = sessionStorage.getItem(chave);
    return salvo ? parse(envioPendenteSchema, JSON.parse(salvo)) : null;
  } catch {
    return null;
  }
}

function FormularioProduto({ chave, aoSalvar, aoCancelar }: {
  chave: string; aoSalvar: (nome: string) => void; aoCancelar: () => void;
}) {
  const [pendente, setPendente] = useState(() => recuperarCadastro(chave));
  const [foto, setFoto] = useState<File | null>(null);
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const erroFoto = foto ? motivoFotoInvalida(foto) : '';
  const nomeProduto = useRef<HTMLInputElement>(null);
  useEffect(() => nomeProduto.current?.focus(), []);

  function limparEnvio() {
    setPendente(null);
    try {
      sessionStorage.removeItem(chave);
    } catch {
      // O navegador pode bloquear o armazenamento da aba.
    }
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando || erroFoto) return;
    const campos = new FormData(event.currentTarget);
    const dados = safeParse(novoProdutoSchema, pendente?.produto ?? {
      cadastroId: crypto.randomUUID(),
      nome: campos.get('nomeProduto'),
      apresentacao: lerApresentacao(campos),
    });
    if (!dados.success) {
      setErro('Confira os nomes, a unidade e o preço em reais. Use até duas casas decimais.');
      return;
    }
    setSalvando(true);
    setErro('');
    let fotoHash: string | null = null;
    try {
      if (foto) {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await foto.arrayBuffer()));
        fotoHash = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      }
    } catch {
      setErro('Não foi possível ler o arquivo de foto. Selecione-o novamente.');
      setSalvando(false);
      return;
    }
    if (pendente && fotoHash !== pendente.fotoHash) {
      setErro('Para confirmar o envio, selecione o mesmo arquivo de foto usado no cadastro.');
      setSalvando(false);
      return;
    }
    const envio = { produto: dados.output, fotoHash };
    setPendente(envio);
    try {
      sessionStorage.setItem(chave, JSON.stringify(envio));
    } catch {
      // A mesma aba ainda consegue reenviar o cadastro com o mesmo identificador.
    }
    const resultado = await api('/produtos', (valor) => parse(produtoCadastradoSchema, valor),
      foto ? uploadFoto('POST', foto, dados.output) : json('POST', dados.output));
    setSalvando(false);
    if (resultado.success) {
      limparEnvio();
      aoSalvar(dados.output.nome);
    } else {
      if ([400, 409, 413, 415, 422].includes(resultado.status)) limparEnvio();
      setErro(resultado.mensagem);
    }
  }

  return <form className="panel form-panel" onSubmit={salvar} aria-labelledby="novo-produto-titulo">
    <h2 id="novo-produto-titulo">Novo produto</h2>
    <fieldset disabled={pendente !== null || salvando}>
      <label>Nome do produto
        <input ref={nomeProduto} name="nomeProduto" maxLength={120} required defaultValue={pendente?.produto.nome} />
      </label>
    </fieldset>
    <CamposApresentacao legenda="Apresentação inicial" apresentacao={pendente?.produto.apresentacao}
      desabilitado={pendente !== null || salvando} />
    <fieldset className="produto-apresentacao">
      <legend>Foto opcional</legend>
      <SeletorFoto foto={foto} desabilitado={salvando || (pendente !== null && pendente.fotoHash === null)}
        aoEscolher={(arquivo) => {
          setErro('');
          setFoto(arquivo);
        }} />
    </fieldset>
    {(erro || erroFoto) && <p className="erro" role="alert">{erro || erroFoto}</p>}
    {pendente && !salvando && <p className="status">
      {pendente.fotoHash && !foto ? 'Envio sem confirmação. Selecione a mesma foto para confirmar o envio.'
        : 'Envio sem confirmação. Tente confirmar novamente ou volte à grade para conferir se o produto já aparece.'}
    </p>}
    <div className="actions">
      <button type="submit" disabled={salvando || Boolean(erroFoto) || (Boolean(pendente?.fotoHash) && !foto)}>
        {salvando ? 'Salvando…' : pendente ? 'Confirmar envio' : 'Salvar produto'}
      </button>
      <button type="button" className="secondary" disabled={salvando} onClick={() => {
        limparEnvio();
        aoCancelar();
      }}>{pendente ? 'Voltar à grade' : 'Cancelar'}</button>
    </div>
  </form>;
}

export function Produtos({ usuarioId }: { usuarioId: number }) {
  const chave = `amendoas:novo-produto:${usuarioId}`;
  const [produtos, setProdutos] = useState<Produto[] | null>(null);
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [versao, setVersao] = useState(0);
  const [mostraFormulario, setMostraFormulario] = useState(() => recuperarCadastro(chave) !== null);
  const [edicaoId, setEdicaoId] = useState<number | null>(null);
  const botaoNovo = useRef<HTMLButtonElement>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const emEdicao = produtos?.find((produto) => produto.id === edicaoId);

  useEffect(() => {
    const consulta = new AbortController();
    void api('/produtos', (valor) => parse(catalogoProdutosSchema, valor), { signal: consulta.signal }).then((resultado) => {
      if (consulta.signal.aborted) return;
      if (resultado.success) setProdutos(resultado.data.produtos);
      else setErro(resultado.mensagem);
    });
    return () => consulta.abort();
  }, [versao]);

  function atualizar() {
    setErro('');
    setProdutos(null);
    setVersao((atual) => atual + 1);
  }

  function fecharFormulario() {
    setMostraFormulario(false);
    botaoNovo.current?.focus();
  }

  function fecharEdicao() {
    setEdicaoId(null);
    atualizar();
    titulo.current?.focus();
  }

  return <>
    <CabecalhoPagina titulo="Produtos" descricao="Cadastre produtos, fotos e preços padrão por apresentação." tituloRef={titulo}
      acoes={<button ref={botaoNovo} type="button" aria-expanded={mostraFormulario} disabled={emEdicao !== undefined} onClick={() => {
        setMensagem('');
        setMostraFormulario(true);
      }}>Novo produto</button>} />
    {mostraFormulario && <FormularioProduto chave={chave} aoCancelar={() => {
      fecharFormulario();
      atualizar();
    }} aoSalvar={(nome) => {
      fecharFormulario();
      setMensagem(`Produto ${nome} cadastrado.`);
      atualizar();
    }} />}
    {emEdicao && <EditarProduto key={emEdicao.id} produto={emEdicao} aoFechar={fecharEdicao}
      aoSalvar={(nome) => {
        fecharEdicao();
        setMensagem(`Produto ${nome} atualizado.`);
      }}
      aoAtualizarFoto={(fotoVersao) => setProdutos((atual) => atual?.map((produto) =>
        produto.id === emEdicao.id ? { ...produto, fotoVersao } : produto) ?? null)} />}
    <div role="status">{mensagem && <p className="confirmed">{mensagem}</p>}</div>
    {erro ? <>
      <p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={atualizar}>Tentar novamente</button>
    </> : produtos === null ? <p className="status" role="status">Carregando produtos…</p>
      : produtos.length === 0 ? <EstadoVazio titulo="Nenhum produto cadastrado" descricao="Cadastre um produto para adicioná-lo ao catálogo." />
        : <ul className="produtos-grade" aria-label="Catálogo de produtos">
        {produtos.map((produto) => {
          const nome = produto.nome.trim() || `Produto #${produto.id}`;
          const foto = urlFoto(produto.id, produto.fotoVersao);
          return <li key={produto.id}>
            <details className="produto-ficha">
              <summary>
                <Miniatura key={foto} url={foto} descricao={`Foto de ${nome}`} mini />
                <div className="produto-resumo">
                  <strong>{nome}</strong>
                  <span>{produto.apresentacoes.map((item) => {
                    const apresentacao = item.nome.trim();
                    return !apresentacao || apresentacao === nome ? rotulosUnidade[item.unidade] : apresentacao;
                  }).join(' · ')}</span>
                </div>
              </summary>
              <dl aria-label={`Apresentações de ${nome}`}>
                {produto.apresentacoes.map((item) => <div key={item.id}>
                  <dt>{item.nome.trim() || `Apresentação #${item.id}`}</dt>
                  <dd>{rotulosUnidade[item.unidade]} · {dinheiro.format(item.precoPadraoCentavos / 100)}</dd>
                </div>)}
              </dl>
              <div className="produto-ficha-acoes">
                <button type="button" className="secondary" disabled={mostraFormulario || emEdicao !== undefined}
                  onClick={() => { setMensagem(''); setEdicaoId(produto.id); }}>Editar produto</button>
              </div>
            </details>
          </li>;
        })}
      </ul>}
  </>;
}
