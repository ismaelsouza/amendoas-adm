import type { Perfil } from '../../../contracts/pilot.js';

export const nomesDePerfil: Record<Perfil, string> = {
  administrador: 'Administrador', gerente: 'Gerente', estoque: 'Estoque', balcao: 'Balcão', vendedor: 'Vendedor',
};
