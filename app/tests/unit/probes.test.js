const request = require('supertest');

jest.mock('../../src/db');
jest.mock('../../src/cache');

const db = require('../../src/db');
const cache = require('../../src/cache');
const { app } = require('../../src/app');

beforeEach(() => {
    jest.resetAllMocks();
});

describe('GET /health (liveness)', () => {
    test('responde 200 aunque las dependencias estén caídas', async () => {
        // Es deliberado: si el liveness dependiera de la base, una caída de RDS
        // reiniciaría en cascada todas las réplicas y agravaría el incidente.
        db.isReachable.mockResolvedValue(false);
        cache.isReachable.mockResolvedValue(false);

        const res = await request(app).get('/health');

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('healthy');
        expect(typeof res.body.uptime).toBe('number');
    });
});

describe('GET /ready (readiness)', () => {
    test('responde 200 cuando la base de datos responde', async () => {
        db.isReachable.mockResolvedValue(true);
        cache.isReachable.mockResolvedValue(true);

        const res = await request(app).get('/ready');

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ready');
        expect(res.body.dependencies).toEqual({ database: 'connected', cache: 'connected' });
    });

    test('responde 503 cuando la base de datos no responde', async () => {
        db.isReachable.mockResolvedValue(false);
        cache.isReachable.mockResolvedValue(true);

        const res = await request(app).get('/ready');

        expect(res.status).toBe(503);
        expect(res.body.status).toBe('not-ready');
        expect(res.body.dependencies.database).toBe('disconnected');
    });

    test('sigue listo con el caché caído: es un acelerador, no una dependencia dura', async () => {
        db.isReachable.mockResolvedValue(true);
        cache.isReachable.mockResolvedValue(false);

        const res = await request(app).get('/ready');

        expect(res.status).toBe(200);
        expect(res.body.dependencies.cache).toBe('disconnected');
    });
});

describe('GET /metrics', () => {
    test('responde en formato de exposición de Prometheus con las métricas que consultan las alertas', async () => {
        db.isReachable.mockResolvedValue(true);
        cache.isReachable.mockResolvedValue(true);

        await request(app).get('/health');
        const res = await request(app).get('/metrics');

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/plain/);
        // Nombres exactos que usan monitoring/alertmanager/rules.yml y el dashboard
        expect(res.text).toContain('# TYPE app_http_requests_total counter');
        expect(res.text).toContain('# TYPE app_response_time_seconds histogram');
        expect(res.text).toMatch(/app_http_requests_total\{[^}]*route="\/health"[^}]*\}\s+\d+/);
    });
});
