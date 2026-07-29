import http from 'k6/http';
import { check, sleep } from 'k6';

// Escenarios que el Jenkinsfile ejecuta: smoke (10), load (100), stress (500), spike (1000)
const SCENARIO = __ENV.SCENARIO || 'smoke';
const USERS = Number(__ENV.USERS) || 10;
const DURATION = __ENV.DURATION || '60s';

const PROFILES = {
    smoke: {
        executor: 'constant-vus',
        vus: USERS,
        duration: DURATION,
    },
    load: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [
            { duration: '20s', target: USERS },
            { duration: DURATION, target: USERS },
            { duration: '10s', target: 0 },
        ],
    },
    stress: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [
            { duration: '30s', target: USERS },
            { duration: DURATION, target: USERS },
            { duration: '20s', target: 0 },
        ],
    },
    spike: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [
            { duration: '10s', target: USERS },
            { duration: '30s', target: USERS },
            { duration: '10s', target: 0 },
        ],
    },
};

export const options = {
    scenarios: {
        [SCENARIO]: PROFILES[SCENARIO] || PROFILES.smoke,
    },
    thresholds: {
        // PERFORMANCE_THRESHOLD del pipeline: p95 < 500ms
        http_req_duration: ['p(95)<500'],
        http_req_failed: ['rate<0.05'],
    },
};

const BASE_URL = __ENV.BASE_URL || 'http://jenkins-cloud-native-app.dev.svc.cluster.local:8080';

export default function () {
    const health = http.get(`${BASE_URL}/health`);
    check(health, {
        'health status 200': (r) => r.status === 200,
    });

    sleep(1);
}
