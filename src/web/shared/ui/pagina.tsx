import type { ReactNode, Ref } from 'react';

export function CabecalhoPagina({ titulo, descricao, acoes, tituloRef }: {
  titulo: string;
  descricao: string;
  acoes?: ReactNode;
  tituloRef?: Ref<HTMLHeadingElement>;
}) {
  return <header className="page-header">
    <div>
      <h1 ref={tituloRef} tabIndex={tituloRef ? -1 : undefined}>{titulo}</h1>
      <p>{descricao}</p>
    </div>
    {acoes && <div className="actions">{acoes}</div>}
  </header>;
}

export function EstadoVazio({ titulo, descricao, nivelTitulo: Titulo = 'h2' }: {
  titulo: string;
  descricao: string;
  nivelTitulo?: 'h2' | 'h3';
}) {
  return <div className="panel empty-state" role="status">
    <Titulo className="empty-state-title">{titulo}</Titulo>
    <p className="empty-state-description">{descricao}</p>
  </div>;
}
