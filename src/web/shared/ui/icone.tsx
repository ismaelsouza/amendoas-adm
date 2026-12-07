const desenhos = {
  pedidos: 'M5 4h14v17l-3-2-4 2-4-2-3 2zM8 9h8M8 13h8',
  estoque: 'm3 7 9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10',
  producao: 'M3 21V9l6 4V9l6 4V4h4l2 17zM7 17h2m3 0h2m3 0h2',
  materiais: 'M4 6h16v4H4zM5 10v10h14V10M10 14h4',
  fracionamentos: 'M4 17h16l-2-9H6zm8-9V4M9 4h6M8 17v3m8-3v3',
  produtos: 'M5 7h14l2 13H3L5 7zM9 8V6a3 3 0 0 1 6 0v2',
  cadastros: 'M4 5h16v14H4zM8 9h3M8 13h3m3 0 2 2 3-4',
  usuarios: 'M16 20v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m16 0v-2a4 4 0 0 0-3-3.9M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7-5.8a3 3 0 0 1 0 5.6',
  perfis: 'M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Zm-3-10 2 2 4-4',
  sair: 'M10 5H5v14h5m4-11 4 4-4 4m-5-4h9',
  menu: 'M4 6h16M4 12h16M4 18h16',
  fechar: 'm6 6 12 12M18 6 6 18',
  olho: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  olhoFechado: 'm3 3 18 18M10 6.2c.6-.1 1.3-.2 2-.2 6.5 0 10 6 10 6a15 15 0 0 1-3.1 3.5M6.1 7.9A16.5 16.5 0 0 0 2 12s3.5 6 10 6c1.5 0 2.8-.3 4-.8',
  seta: 'M5 12h14m-5-5 5 5-5 5',
  voltar: 'M19 12H5m5-5-5 5 5 5',
  alerta: 'M12 9v4m0 3h.01M10.3 4.8 2.8 18a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5L13.7 4.8a2 2 0 0 0-3.4 0Z',
} as const;

export function Icone({ nome }: { nome: keyof typeof desenhos }) {
  return <svg className="icone" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={desenhos[nome]} />
  </svg>;
}
