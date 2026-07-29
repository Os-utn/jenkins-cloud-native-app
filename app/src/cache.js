// Redis: en el clúster es el ElastiCache que crea infrastructure/terraform.
//
// Dos decisiones que vienen de un fallo medido en la práctica anterior:
//
//  1. disableOfflineQueue — sin esto, con Redis caído los comandos se encolan en
//     memoria en vez de fallar, y el health check se cuelga esperando el ping.
//  2. reconnectStrategy SIEMPRE devuelve un retardo, nunca un Error. Devolver un
//     Error hace que node-redis cierre el cliente de forma permanente: el servicio
//     ya no vuelve a conectarse aunque Redis regrese, y solo se recupera
//     reiniciando el proceso. Con un retardo acotado, la reconexión es automática.
const redis = require('redis');
const { config } = require('./config');
const { cacheOperations } = require('./metrics');

const client = redis.createClient({
    url: `redis://${config.redis.host}:${config.redis.port}`,
    disableOfflineQueue: true,
    socket: {
        reconnectStrategy: (retries) => Math.min(retries * 100, 3000)
    }
});

client.on('error', (error) => {
    // Se registra sin ruido de stack: con Redis caído esto se repite en cada reintento
    console.error('Redis no disponible:', error.message);
});

async function connect() {
    await client.connect();
}

/** El caché es un acelerador, no una dependencia dura: si falla, se sigue sin él. */
async function get(key) {
    try {
        const value = await client.get(key);
        cacheOperations.inc({ result: value ? 'hit' : 'miss' });
        return value ? JSON.parse(value) : null;
    } catch (error) {
        cacheOperations.inc({ result: 'error' });
        return null;
    }
}

async function set(key, value, ttlSeconds = config.redis.ttlSeconds) {
    try {
        await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
        return true;
    } catch (error) {
        cacheOperations.inc({ result: 'error' });
        return false;
    }
}

/** Comprobación de disponibilidad usada por /ready */
async function isReachable() {
    try {
        await client.ping();
        return true;
    } catch (error) {
        return false;
    }
}

module.exports = { client, connect, get, set, isReachable };
