describe('validate — configuración de arranque', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        process.env = { ...originalEnv };
        jest.resetModules();
    });

    function loadConfig(env) {
        process.env = { ...originalEnv, ...env };
        jest.resetModules();
        return require('../../src/config');
    }

    test('exige DB_PASSWORD en producción', () => {
        const { validate } = loadConfig({ ENVIRONMENT: 'production', DB_PASSWORD: '' });

        expect(validate({ exitOnError: false })).toEqual([
            expect.stringContaining('DB_PASSWORD es obligatorio')
        ]);
    });

    test('no la exige en desarrollo, donde el compose local usa credenciales desechables', () => {
        const { validate } = loadConfig({ ENVIRONMENT: 'development', DB_PASSWORD: '' });

        expect(validate({ exitOnError: false })).toEqual([]);
    });

    test('rechaza un PORT inválido', () => {
        const { validate } = loadConfig({ ENVIRONMENT: 'development', PORT: 'ocho mil' });

        expect(validate({ exitOnError: false })).toEqual([
            expect.stringContaining('PORT inválido')
        ]);
    });

    test('usa 8080 por defecto, que es el puerto que esperan los manifiestos', () => {
        const { config } = loadConfig({ PORT: '' });

        expect(config.port).toBe(8080);
    });
});
