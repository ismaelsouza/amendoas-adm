import type { Pool } from 'mariadb';

export async function migrarRotas(db: Pool): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS rotas_frota (
    numero INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    planejamento_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    assinatura_criacao CHAR(64) CHARACTER SET ascii NOT NULL,
    pedido_numero INT UNSIGNED NOT NULL REFERENCES pedidos(numero),
    entregador_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    destino VARCHAR(120) NOT NULL,
    versao INT UNSIGNED NOT NULL DEFAULT 1,
    atribuida_por INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    atribuida_em CHAR(24) CHARACTER SET ascii NOT NULL,
    remessa_numero INT UNSIGNED NULL REFERENCES saidas_estoque(numero),
    UNIQUE KEY rota_por_remessa (remessa_numero),
    KEY rota_por_entregador (entregador_id, numero),
    KEY rota_por_pedido (pedido_numero, remessa_numero, numero)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query('ALTER TABLE rotas_frota ADD COLUMN IF NOT EXISTS endereco_entrega JSON NULL');
}
