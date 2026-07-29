// Métricas en formato de exposición de Prometheus.
// Los nombres NO son libres: monitoring/alertmanager/rules.yml y el dashboard de
// Grafana ya consultan app_http_requests_total y app_response_time_seconds.
const client = require('prom-client');
const { config } = require('./config');

const register = new client.Registry();
register.setDefaultLabels({ service: config.serviceName, environment: config.environment });

// CPU, memoria, event loop y GC del proceso
client.collectDefaultMetrics({ register });

const httpRequestsTotal = new client.Counter({
    name: 'app_http_requests_total',
    help: 'Total de peticiones HTTP atendidas',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register]
});

const responseTimeSeconds = new client.Histogram({
    name: 'app_response_time_seconds',
    help: 'Duración de las peticiones HTTP en segundos',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.3, 0.5, 1, 3, 5],
    registers: [register]
});

const cacheOperations = new client.Counter({
    name: 'app_cache_operations_total',
    help: 'Operaciones de caché por resultado (hit, miss, error)',
    labelNames: ['result'],
    registers: [register]
});

/** Patrón de ruta (/orders/:id), no la URL concreta: usar la URL dispara la cardinalidad. */
function routeLabel(req) {
    if (!req.route) {
        return 'unmatched';
    }
    return Array.isArray(req.route.path) ? req.route.path.join('|') : req.route.path;
}

const metricsMiddleware = (req, res, next) => {
    const stopTimer = responseTimeSeconds.startTimer();

    res.on('finish', () => {
        const labels = { method: req.method, route: routeLabel(req), status_code: res.statusCode };
        stopTimer(labels);
        httpRequestsTotal.inc(labels);
    });

    next();
};

const metricsHandler = async (req, res) => {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
};

module.exports = { register, metricsMiddleware, metricsHandler, cacheOperations };
