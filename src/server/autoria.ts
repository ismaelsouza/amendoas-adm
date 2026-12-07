import type { PoolConnection } from 'mariadb';

export const motivoUnicoAdministrador = 'Aprovação pelo único Administrador ativo';

// Chamado depois de bloquear a gestão de acessos e a operação que será autorizada.
export async function decidirAprovacao(
  db: PoolConnection, autorId: number, operadorId: number,
): Promise<{ permitida: false } | { permitida: true; motivo: string | null }> {
  const perfis = await db.query<{ id: number; codigo: string }[]>(`SELECT u.id, up.perfil_codigo AS codigo
    FROM usuarios u JOIN usuarios_perfis up ON up.usuario_id = u.id AND up.ativo
    JOIN perfis p ON p.codigo = up.perfil_codigo AND p.ativo
    WHERE u.ativo AND (p.codigo = 'administrador' OR (p.codigo = 'gerente' AND u.id = ?))`, [operadorId]);
  const administradores = new Set(perfis.filter(({ codigo }) => codigo === 'administrador').map(({ id }) => id));
  const operadorAdmin = administradores.has(operadorId);
  const operadorGerente = perfis.some(({ id, codigo }) => id === operadorId && codigo === 'gerente');
  if (!operadorAdmin && !operadorGerente) return { permitida: false };

  if (autorId === operadorId) {
    return operadorAdmin && administradores.size === 1
      ? { permitida: true, motivo: motivoUnicoAdministrador } : { permitida: false };
  }
  if (administradores.has(autorId) && administradores.size > 1 && !operadorAdmin) return { permitida: false };
  return { permitida: true, motivo: null };
}
