// Configuración por variables de entorno (12-factor): en el clúster la inyectan el
// Deployment y los Secrets, y en local docker-compose.dev.yml.
// Un PORT definido pero inválido debe fallar al arrancar, no caer al default en
// silencio: arrancar en 8080 cuando el manifiesto pedía otro puerto deja el pod
// fuera del Service sin ninguna señal de por qué.
const rawPort = process.env.PORT;

const config = {
    port: rawPort === undefined || rawPort === '' ? 8080 : Number(rawPort),
    environment: process.env.ENVIRONMENT || process.env.NODE_ENV || 'development',
    serviceName: process.env.SERVICE_NAME || 'jenkins-cloud-native-app',

    database: {
        host: process.env.DB_HOST || 'postgres',
        port: Number(process.env.DB_PORT) || 5432,
        database: process.env.DB_NAME || 'appdb',
        user: process.env.DB_USER || 'appuser',
        password: process.env.DB_PASSWORD || '',
        max: Number(process.env.DB_POOL_MAX) || 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 3000
    },

    redis: {
        host: process.env.REDIS_HOST || 'redis',
        port: Number(process.env.REDIS_PORT) || 6379,
        ttlSeconds: Number(process.env.CACHE_TTL_SECONDS) || 300
    }
};

/**
 * Falla al arrancar si falta un secreto obligatorio, en lugar de descubrirlo en la
 * primera petición: un pod que arranca sin credenciales nunca pasa readiness y el
 * despliegue se queda a medias sin una causa visible.
 * Fuera de producción se permite la contraseña vacía para el compose local.
 */
function validate({ exitOnError = true } = {}) {
    const errors = [];

    if (config.environment === 'production' && !config.database.password) {
        errors.push('DB_PASSWORD es obligatorio en producción (viene del Secret, nunca del manifiesto)');
    }

    if (!Number.isInteger(config.port) || config.port <= 0) {
        errors.push(`PORT inválido: ${process.env.PORT}`);
    }

    if (errors.length > 0 && exitOnError) {
        errors.forEach((error) => console.error(`❌ Configuración inválida: ${error}`));
        process.exit(1);
    }

    return errors;
}

module.exports = { config, validate };
