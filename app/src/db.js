// PostgreSQL: en el clúster es la instancia RDS que crea infrastructure/terraform.
const { Pool } = require('pg');
const { config } = require('./config');

const pool = new Pool(config.database);

// Un error en una conexión inactiva del pool no debe tumbar el proceso
pool.on('error', (error) => {
    console.error('Error en el pool de PostgreSQL:', error.message);
});

/** Comprobación de disponibilidad usada por /ready */
async function isReachable() {
    try {
        await pool.query('SELECT 1');
        return true;
    } catch (error) {
        console.error('PostgreSQL no disponible:', error.message);
        return false;
    }
}

/**
 * Crea el esquema si no existe. Se ejecuta al arrancar para que un ambiente nuevo
 * (o el compose local) quede utilizable sin un paso manual de migración.
 */
async function migrate() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS orders (
            id SERIAL PRIMARY KEY,
            customer VARCHAR(255) NOT NULL,
            amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
            status VARCHAR(32) NOT NULL DEFAULT 'pending',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders (customer)');
}

module.exports = { pool, isReachable, migrate };
