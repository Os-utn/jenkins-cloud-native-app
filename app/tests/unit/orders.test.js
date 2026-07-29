const request = require('supertest');

jest.mock('../../src/db');
jest.mock('../../src/cache');

const db = require('../../src/db');
const cache = require('../../src/cache');
const { app } = require('../../src/app');

beforeEach(() => {
    jest.resetAllMocks();
    db.pool = { query: jest.fn() };
    cache.get.mockResolvedValue(null);
    cache.set.mockResolvedValue(true);
});

describe('POST /orders — validación de entrada', () => {
    test.each([
        ['sin customer', { amount: 10 }],
        ['customer vacío', { customer: '', amount: 10 }],
        ['customer no es texto', { customer: 42, amount: 10 }],
        ['sin amount', { customer: 'Osmar' }],
        ['amount negativo', { customer: 'Osmar', amount: -1 }],
        ['amount no numérico', { customer: 'Osmar', amount: 'diez' }]
    ])('rechaza con 400: %s', async (_caso, body) => {
        const res = await request(app).post('/orders').send(body);

        expect(res.status).toBe(400);
        expect(db.pool.query).not.toHaveBeenCalled();
    });

    test('acepta amount igual a cero', async () => {
        db.pool.query.mockResolvedValue({ rows: [{ id: 1, customer: 'Osmar', amount: '0.00' }] });

        const res = await request(app).post('/orders').send({ customer: 'Osmar', amount: 0 });

        expect(res.status).toBe(201);
    });

    test('devuelve 500 sin filtrar el detalle del error de base de datos', async () => {
        db.pool.query.mockRejectedValue(new Error('connection to server at "10.0.1.5" failed'));

        const res = await request(app).post('/orders').send({ customer: 'Osmar', amount: 10 });

        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('10.0.1.5');
    });
});

describe('GET /orders/:id — caché', () => {
    test('la primera lectura viene de la base y se guarda en caché', async () => {
        const order = { id: 7, customer: 'Osmar', amount: '99.90' };
        db.pool.query.mockResolvedValue({ rows: [order] });

        const res = await request(app).get('/orders/7');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ source: 'database', data: order });
        expect(cache.set).toHaveBeenCalledWith('order:7', order);
    });

    test('la segunda lectura viene del caché y no toca la base', async () => {
        const order = { id: 7, customer: 'Osmar', amount: '99.90' };
        cache.get.mockResolvedValue(order);

        const res = await request(app).get('/orders/7');

        expect(res.body).toEqual({ source: 'cache', data: order });
        expect(db.pool.query).not.toHaveBeenCalled();
    });

    test('una orden inexistente responde 404', async () => {
        db.pool.query.mockResolvedValue({ rows: [] });

        const res = await request(app).get('/orders/999999');

        expect(res.status).toBe(404);
    });
});

describe('GET /orders — listado', () => {
    test('acota el límite a 200 aunque se pida más', async () => {
        db.pool.query.mockResolvedValue({ rows: [] });

        await request(app).get('/orders?limit=10000');

        expect(db.pool.query).toHaveBeenCalledWith(expect.any(String), [200]);
    });
});
