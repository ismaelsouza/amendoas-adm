import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { safeParse } from 'valibot';
import { editarProdutoSchema } from '../../../contracts/catalogo.js';
import type { Produto } from '../../../contracts/catalogo.js';
import { api, json } from '../../shared/api/index.js';
import { CamposApresentacao, lerApresentacao, lerPreco, rotulosUnidade, valorEmReais } from './campos-apresentacao.js';
import { EditarFoto } from './foto.js';

export function EditarProduto({ produto, aoSalvar, aoFechar, aoAtualizarFoto }: {
  produto: Produto;
  aoSalvar: (nome: string) => void;
  aoFechar: () => void;
  aoAtualizarFoto: (versao: string | null) => void;
}) {
  const [novaApresentacao, setNovaApresentacao] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [processandoFoto, setProcessandoFoto] = useState(false);
  const [desatualizado, setDesatualizado] = useState(false);
  const [erro, setErro] = useState('');
  const nomeProduto = useRef<HTMLInputElement>(null);
  useEffect(() => nomeProduto.current?.focus(), []);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando || desatualizado || processandoFoto) return;
    const campos = new FormData(event.currentTarget);
    const apresentacoes = produto.apresentacoes.flatMap((item) => {
      const nome = campos.get(`nome-apresentacao-${item.id}`);
      const preco = campos.get(`preco-${item.id}`);
      const mudouNome = nome !== item.nome.replace(/[\r\n]/g, '');
      const mudouPreco = preco !== valorEmReais.format(item.precoPadraoCentavos / 100);
      if (!mudouNome && !mudouPreco) return [];
      return [{
        id: item.id,
        ...(mudouNome && { nome }),
        ...(mudouPreco && { precoPadraoCentavos: lerPreco(preco) }),
      }];
    });
    const dados = safeParse(editarProdutoSchema, {
      versao: produto.versao, nome: campos.get('nomeProduto'), apresentacoes,
      ...(novaApresentacao && { novaApresentacao: lerApresentacao(campos) }),
    });
    if (!dados.success) {
      setErro('Confira o nome do produto e os dados das apresentações. Informe os preços em reais, com até duas casas decimais.');
      return;
    }
    setSalvando(true);
    setErro('');
    const resultado = await api(`/produtos/${produto.id}`, () => null, json('PATCH', dados.output));
    setSalvando(false);
    if (resultado.success) aoSalvar(dados.output.nome);
    else {
      setErro(resultado.mensagem);
      setDesatualizado(resultado.status === 409);
    }
  }

  return <section className="panel form-panel produto-edicao" aria-labelledby="editar-produto-titulo">
    <h2 id="editar-produto-titulo">Editar produto</h2>
    <form onSubmit={salvar}>
      <fieldset disabled={salvando || desatualizado}>
        <label>Nome do produto
          <input ref={nomeProduto} name="nomeProduto" maxLength={120} required defaultValue={produto.nome} />
        </label>
      </fieldset>
      {produto.apresentacoes.map((item) => {
        const preco = valorEmReais.format(item.precoPadraoCentavos / 100);
        return <fieldset className="produto-apresentacao" key={item.id} disabled={salvando || desatualizado}>
          <legend>{item.nome.trim() || `Apresentação #${item.id}`}</legend>
          <label>Nome da apresentação
            <input name={`nome-apresentacao-${item.id}`} maxLength={120}
              required={item.nome.trim().length > 0} defaultValue={item.nome} />
          </label>
          <div className="produto-valores">
            <p className="produto-unidade">Unidade <strong>{rotulosUnidade[item.unidade]}</strong></p>
            <label>Preço padrão (R$)
              <input name={`preco-${item.id}`} inputMode="decimal" maxLength={Math.max(10, preco.length)}
                required defaultValue={preco} />
            </label>
          </div>
        </fieldset>;
      })}
      {novaApresentacao && <CamposApresentacao legenda="Nova apresentação" desabilitado={salvando || desatualizado} />}
      {erro && <p className="erro" role="alert">{erro}</p>}
      <div className="actions">
        <button type="submit" disabled={salvando || desatualizado || processandoFoto}>
          {salvando ? 'Salvando…' : 'Salvar alterações'}
        </button>
        <button type="button" className="secondary" disabled={salvando || desatualizado}
          onClick={() => setNovaApresentacao(!novaApresentacao)}>
          {novaApresentacao ? 'Descartar nova apresentação' : 'Adicionar apresentação'}
        </button>
        <button type="button" className="secondary" disabled={salvando || processandoFoto} onClick={aoFechar}>Voltar à grade</button>
      </div>
    </form>
    <EditarFoto id={produto.id} versao={produto.fotoVersao} bloqueado={salvando}
      aoAtualizar={aoAtualizarFoto} aoProcessar={setProcessandoFoto} />
  </section>;
}
