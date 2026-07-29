// Se ejecuta contra el servicio ya corriendo, con Postgres y Redis reales:
//   docker compose -f docker/docker-compose.dev.yml up -d --build
//   cd app && npm run test:integration
//
// A diferencia de los unit tests, aquí no hay mocks: la imagen que se prueba es la
// misma que construye el pipeline.
const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';

jest.setTimeout(30000);

async function api(path, options = {}) {
    const response = await fetch(`${BASE_URL}${path}`, {
        headers: { 'Content-Type': 'application/json' },
        ...options
    });

    const text = await response.text();
    const isJson = (response.headers.get('content-type') || '').includes('application/json');

    return { status: response.status, body: isJson ? JSON.parse(text) : text, headers: response.headers };
}

describe('Probes contra el servicio real', () => {
    test('GET /health responde 200', async () => {
        const res = await api('/health');

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('healthy');
    });

    test('GET /ready reporta la base y el caché conectados', async () => {
        const res = await api('/ready');

        expect(res.status).toBe(200);
        expect(res.body.dependencies).toEqual({ database: 'connected', cache: 'connected' });
    });

    test('GET /metrics expone las métricas que consultan las alertas', async () => {
        const res = await api('/metrics');

        expect(res.status).toBe(200);
        expect(res.body).toContain('app_http_requests_total');
        expect(res.body).toContain('app_response_time_seconds_bucket');
        expect(res.body).toContain('process_cpu_seconds_total');
    });
});

describe('Órdenes contra Postgres y Redis reales', () => {
    let orderId;

    test('el esquema se creó solo al arrancar: se puede listar sin migración manual', async () => {
        const res = await api('/orders');

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
    });

    test('POST /orders crea la orden', async () => {
        const res = await api('/orders', {
            method: 'POST',
            body: JSON.stringify({ customer: `Cliente ${Date.now()}`, amount: 149.5 })
        });

        expect(res.status).toBe(201);
        expect(res.body.id).toBeDefined();
        expect(res.body.status).toBe('pending');
        orderId = res.body.id;
    });

    test('la primera lectura viene de la base de datos', async () => {
        const res = await api(`/orders/${orderId}`);

        expect(res.status).toBe(200);
        expect(res.body.source).toBe('database');
    });

    test('la segunda lectura viene del caché', async () => {
        const res = await api(`/orders/${orderId}`);

        expect(res.status).toBe(200);
        expect(res.body.source).toBe('cache');
    });

    test('una orden inexistente responde 404', async () => {
        const res = await api('/orders/99999999');

        expect(res.status).toBe(404);
    });

    test('una orden inválida responde 400 y no se persiste', async () => {
        const antes = await api('/orders');
        const res = await api('/orders', {
            method: 'POST',
            body: JSON.stringify({ customer: 'Sin monto' })
        });
        const despues = await api('/orders');

        expect(res.status).toBe(400);
        expect(despues.body.count).toBe(antes.body.count);
    });
});

describe('Contabilidad de métricas', () => {
    test('las peticiones atendidas se reflejan en app_http_requests_total', async () => {
        await api('/health');
        const res = await api('/metrics');

        expect(res.body).toMatch(/app_http_requests_total\{[^}]*route="\/health"[^}]*status_code="200"[^}]*\}\s+\d+/);
    });

    test('las etiquetas incluyen el patrón de ruta, no el id concreto', async () => {
        await api(`/orders/${Date.now() % 100000}`);
        const res = await api('/metrics');

        // Si la etiqueta llevara el id real, la cardinalidad de la métrica crecería sin límite
        expect(res.body).toContain('route="/orders/:id"');
    });
});
