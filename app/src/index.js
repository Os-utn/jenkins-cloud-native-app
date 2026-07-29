// Arranque del servicio. Separado de app.js para que los tests importen la
// aplicación sin abrir el puerto ni conectar a las dependencias.
const { app } = require('./app');
const { config, validate } = require('./config');
const db = require('./db');
const cache = require('./cache');

async function start() {
    validate();

    // El caché y el esquema no deben impedir el arranque: si fallan, el pod queda
    // vivo y /ready se encarga de mantenerlo fuera del Service hasta que se recupere.
    try {
        await cache.connect();
    } catch (error) {
        console.error('No se pudo conectar a Redis al arrancar:', error.message);
    }

    try {
        await db.migrate();
        console.log('✅ Esquema verificado');
    } catch (error) {
        console.error('No se pudo aplicar el esquema al arrancar:', error.message);
    }

    const server = app.listen(config.port, () => {
        console.log(`🚀 ${config.serviceName} escuchando en ${config.port} (${config.environment})`);
    });

    // Kubernetes envía SIGTERM antes de matar el pod: cerrar ordenadamente evita
    // cortar peticiones en vuelo durante un rollout o un escalado hacia abajo.
    const shutdown = async (signal) => {
        console.log(`${signal} recibido, cerrando...`);
        server.close(async () => {
            await db.pool.end().catch(() => {});
            await cache.client.quit().catch(() => {});
            process.exit(0);
        });

        setTimeout(() => process.exit(1), 10000).unref();
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

start();
