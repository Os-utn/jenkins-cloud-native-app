const express = require('express');

const { config } = require('./config');
const { metricsMiddleware, metricsHandler } = require('./metrics');
const db = require('./db');
const cache = require('./cache');

const app = express();

app.use(express.json());
app.use(metricsMiddleware);

// ---------------------------------------------------------------------------
// Probes
//
// La distinción entre las dos importa: si /health consultara la base de datos,
// una caída de RDS haría fallar el liveness de TODAS las réplicas y Kubernetes
// las reiniciaría en cascada, empeorando justo lo que ya estaba mal.
//   /health → ¿el proceso está vivo?        (liveness y startup)
//   /ready  → ¿puede atender tráfico útil?  (readiness: saca el pod del Service)
// ---------------------------------------------------------------------------

app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        service: config.serviceName,
        environment: config.environment,
        uptime: process.uptime()
    });
});

app.get('/ready', async (req, res) => {
    const [database, redis] = await Promise.all([db.isReachable(), cache.isReachable()]);

    // El caché es opcional: sin él se sirve más lento, pero se sirve. Sin base de
    // datos no hay nada que responder, así que solo esa decide la readiness.
    const ready = database;

    res.status(ready ? 200 : 503).json({
        status: ready ? 'ready' : 'not-ready',
        dependencies: {
            database: database ? 'connected' : 'disconnected',
            cache: redis ? 'connected' : 'disconnected'
        }
    });
});

app.get('/metrics', metricsHandler);

// ---------------------------------------------------------------------------
// Órdenes
// ---------------------------------------------------------------------------

app.post('/orders', async (req, res) => {
    const { customer, amount } = req.body ?? {};

    if (!customer || typeof customer !== 'string') {
        return res.status(400).json({ error: 'customer es obligatorio' });
    }
    if (typeof amount !== 'number' || Number.isNaN(amount) || amount < 0) {
        return res.status(400).json({ error: 'amount debe ser un número mayor o igual a cero' });
    }

    try {
        const result = await db.pool.query(
            'INSERT INTO orders (customer, amount) VALUES ($1, $2) RETURNING *',
            [customer, amount]
        );
        res.status(201).json(result.rows[0]);
    } catch (error) {
        console.error('Error creando la orden:', error.message);
        res.status(500).json({ error: 'No se pudo crear la orden' });
    }
});

app.get('/orders/:id', async (req, res) => {
    const cacheKey = `order:${req.params.id}`;

    const cached = await cache.get(cacheKey);
    if (cached) {
        return res.json({ source: 'cache', data: cached });
    }

    try {
        const result = await db.pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Orden no encontrada' });
        }

        await cache.set(cacheKey, result.rows[0]);
        res.json({ source: 'database', data: result.rows[0] });
    } catch (error) {
        console.error('Error consultando la orden:', error.message);
        res.status(500).json({ error: 'No se pudo consultar la orden' });
    }
});

app.get('/orders', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);

    try {
        const result = await db.pool.query('SELECT * FROM orders ORDER BY id DESC LIMIT $1', [limit]);
        res.json({ count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error listando órdenes:', error.message);
        res.status(500).json({ error: 'No se pudieron listar las órdenes' });
    }
});

module.exports = { app };
