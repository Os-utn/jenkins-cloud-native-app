# Práctica 2: Pipeline con IaC, Monitoreo y Auto-Scaling

**Nivel:** Experto — UTN, División de Informática y Computación

## Objetivo

Implementar un pipeline completo que incluya **Infraestructura como Código (IaC)** con
Terraform, **monitoreo avanzado** con Prometheus/Grafana, **auto-scaling** basado en
métricas y **recovery automático** de servicios.

## Estructura del proyecto

```text
jenkins-cloud-native-app/
├── app/                           # el servicio que despliega el pipeline
│   ├── src/                       # app.js (rutas), config, metrics, db, cache
│   └── tests/{unit,integration}/
├── Dockerfile                     # imagen multi-stage que construye el pipeline
├── docker/docker-compose.dev.yml  # Postgres + Redis locales para ejecutarlo sin AWS
├── infrastructure/terraform/
│   ├── main.tf                    # VPC + EKS + RDS + ElastiCache (módulos)
│   ├── variables.tf / outputs.tf
│   ├── modules/
│   │   ├── vpc/                   # VPC, subredes públicas/privadas, IGW, NAT
│   │   ├── eks/                   # Clúster + node groups (general y performance)
│   │   ├── rds/                   # PostgreSQL con SG restringido al clúster
│   │   └── redis/                 # ElastiCache (requerido por main.tf; el PDF lo omitía)
│   └── environments/{dev,staging,production}/   # root modules por ambiente (backend S3)
├── kubernetes/
│   ├── base/                      # deployment, service, ingress + kustomization
│   └── overlays/{dev,staging,production}/       # réplicas por ambiente + plantilla Blue/Green
├── monitoring/
│   ├── prometheus/prometheus.yml  # service discovery de pods + cAdvisor
│   ├── alertmanager/rules.yml     # PrometheusRule: errores, latencia, CPU, crashloops
│   └── grafana/dashboards/
├── chaos/
│   ├── experiments/               # definición de los experimentos (Litmus)
│   ├── engines/                   # ChaosEngine: lo que realmente los ejecuta
│   └── rbac.yaml                  # ServiceAccount litmus-admin + Role/RoleBinding
├── scripts/                       # deploy.sh, monitor.sh, rollback.sh
├── tests/performance/scenario.js  # K6: smoke / load / stress / spike
├── Jenkinsfile.expert
└── README.md
```

## La aplicación

Servicio de órdenes en Node.js/Express que escucha en **8080** —el puerto que ya
esperaban los manifiestos— con PostgreSQL (RDS) y Redis (ElastiCache) como dependencias.

| Endpoint | Para qué |
| --- | --- |
| `GET /health` | **Liveness y startup.** Solo responde si el proceso vive; no consulta dependencias |
| `GET /ready` | **Readiness.** 503 si PostgreSQL no responde; el caché caído no lo hace fallar |
| `GET /metrics` | Formato de exposición de Prometheus: `app_http_requests_total`, `app_response_time_seconds`, `app_cache_operations_total` y las métricas del proceso |
| `POST /orders` | Crea una orden (valida entrada, 400 si es inválida) |
| `GET /orders/:id` | Lee con caché en Redis (`source: cache` o `database`) |
| `GET /orders` | Lista las últimas órdenes (límite acotado a 200) |

Dos decisiones que conviene no deshacer sin pensarlo:

- **`/health` no toca la base de datos a propósito.** Si el liveness dependiera de RDS,
  una caída de la base haría fallar el liveness de todas las réplicas y Kubernetes las
  reiniciaría en cascada, empeorando el incidente. Esa comprobación va en `/ready`, que
  saca el pod del Service sin reiniciarlo.
- **El `reconnectStrategy` de Redis nunca devuelve un `Error`.** En la práctica anterior
  devolverlo hacía que node-redis cerrara el cliente de forma permanente: tras un corte
  largo el servicio ya no volvía a conectarse aunque Redis regresara. Verificado aquí con
  un corte de 80s: se reconecta solo en menos de 10s.

```bash
# Ejecutar en local (sustituye RDS y ElastiCache por contenedores)
docker compose -f docker/docker-compose.dev.yml up -d --build
curl http://localhost:8080/ready
curl -X POST http://localhost:8080/orders -H 'Content-Type: application/json' \
     -d '{"customer":"Osmar","amount":149.5}'
curl http://localhost:8080/orders/1     # 1a vez: database
curl http://localhost:8080/orders/1     # 2a vez: cache

# Pruebas
cd app && npm ci && npm run test:unit          # 21 tests, sin dependencias
npm run test:integration                       # 11 tests contra el stack levantado

# Con Prometheus scrapeando el servicio
docker compose -f docker/docker-compose.dev.yml --profile monitoring up -d
open http://localhost:9090/targets
```

La imagen es multi-stage: la final no lleva dependencias de desarrollo, corre como
usuario `node` (no root), trae `HEALTHCHECK` y usa `tini` como PID 1 para que el
`SIGTERM` de un rollout llegue al proceso y el cierre ordenado se ejecute.

## GitOps con ArgoCD

El repositorio es la fuente de verdad: el pipeline **no aplica** el despliegue en el
clúster, escribe la versión en `kubernetes/overlays/<ambiente>/kustomization.yaml`
(`kustomize edit set image` + commit con `[skip ci]`) y ArgoCD lleva el clúster a ese
commit. Un `argocd app sync` disparado desde el pipeline sería un despliegue
imperativo con otro nombre.

```text
gitops/
├── appproject.yaml            # acota repos, namespaces y tipos de recurso permitidos
└── applications/{dev,staging,production}.yaml
```

| Ambiente | Sincronización | Por qué |
| --- | --- | --- |
| dev, staging | `automated` con `prune` y `selfHeal` | ArgoCD es el único que escribe: puede revertir cambios manuales sin pisar a nadie |
| production | manual, sin `selfHeal` | El despliegue es Blue/Green y lo conduce el pipeline |

**La excepción de producción es deliberada, no un olvido.** Con `selfHeal` activo,
ArgoCD vería el selector del Service —que el Blue/Green mueve de color— como una
desviación y lo devolvería al valor del repositorio a mitad del switch, enviando
tráfico a la versión que se estaba retirando; y `prune` borraría los Deployments de
color, que no existen en el overlay. La Application se conserva porque lo que sí
aporta es compatible: detección de desviaciones, historial y sync manual. Ese campo
del Service está en `ignoreDifferences` para que producción no aparezca
permanentemente OutOfSync por un cambio esperado.

```bash
kubectl apply -f gitops/appproject.yaml
kubectl apply -f gitops/applications/
argocd app list
```

## Secret Management con Vault

Ningún valor sensible vive en el repositorio ni en los manifiestos: solo la **ruta**
del secreto. Vault entra por dos caminos distintos, según quién necesite el dato.

**En el clúster — External Secrets Operator.** `ExternalSecret` declara qué leer de
Vault y el operador materializa el Secret de Kubernetes; el Deployment lo consume con
`secretKeyRef`. La autenticación es por ServiceAccount, así que no hay ningún token de
Vault almacenado en el clúster. El `AppProject` **prohíbe** que ArgoCD gestione
recursos de tipo `Secret`, para que ningún valor pase por el diff de sincronización.

```text
kubernetes/vault/cluster-secret-store.yaml      # conexión con Vault (recurso de plataforma)
kubernetes/overlays/*/externalsecret.yaml       # qué leer, por ambiente
```

**En el pipeline — `withVault`.** La contraseña que Terraform necesita se lee de Vault
y existe solo como variable de entorno durante `plan` y `apply`; nunca en un `tfvars`.
La aprobación manual de producción queda **fuera** del bloque de Vault: una espera
humana puede durar horas y no hay razón para mantener la credencial en el entorno del
agente mientras tanto.

Rutas en Vault (motor KV v2), siguiendo `<proyecto>/<ambiente>/<recurso>`:

```text
secret/jenkins-cloud-native-app/<ambiente>/database   → host, name, user, password
secret/jenkins-cloud-native-app/<ambiente>/redis      → host
```

## Etapas del pipeline (`Jenkinsfile.expert`)

| Etapa | Qué hace | Condición |
| --- | --- | --- |
| Validación de Código y Seguridad | SonarQube + Trivy (fs) + git-secrets/trufflehog + pruebas unitarias del servicio (paralelo) | siempre |
| Infraestructura como Código | `terraform init/plan/apply` por ambiente con credenciales leídas de Vault; **aprobación manual en producción** | `DEPLOY_INFRASTRUCTURE` |
| Build y Push de Imágenes | `docker buildx` multi-arch (amd64+arm64) → ECR + escaneo Trivy de la imagen ya construida | siempre |
| Rendimiento y Escalabilidad | K6 con 4 escenarios: smoke(10), load(100), stress(500), spike(1000) | siempre |
| Service Mesh con Istio | VirtualService (canary 90/10, mirror, retries, fault injection) + DestinationRule (circuit breaking) | producción |
| Chaos Engineering | Litmus: pod-failure y network-latency, espera del veredicto `Pass` | `RUN_CHAOS_EXPERIMENTS` y NO producción |
| Blue/Green Deployment | Detecta color activo, despliega el otro con la imagen del build, smoke test, switch de selector; el color anterior queda a 0 réplicas para rollback | producción |
| Auto-Scaling | KEDA `ScaledObject` (CPU 70%, memoria 80%, RPS vía Prometheus, cola SQS) sobre el color recién activado | producción + IaC |
| Monitoreo y Alertas | Aplica PrometheusRule + dashboards de Grafana, verifica métricas | siempre |
| GitOps | Publica la versión en el overlay (`kustomize edit set image` + commit) y espera a que ArgoCD sincronice | siempre |
| Recovery Automático | PodDisruptionBudget + verificación de que el Deployment activo declara las tres probes | producción |
| `post` | Notificación a Slack; en fallo de producción: `rollback.sh` + `kubectl rollout undo` | siempre |

## Requisitos para ejecutar

### En tu máquina (validación sin nube)

| Herramienta | Versión | Para qué | Verificar |
| --- | --- | --- | --- |
| Terraform | >= 1.5 | `fmt` / `validate` / `plan` de toda la IaC | `terraform version` |
| kubectl | 1.27+ | Renderizar manifiestos con `kubectl kustomize` | `kubectl version --client` |
| Docker | con Compose v2 | Correr K6 como contenedor (`grafana/k6`) sin instalarlo | `docker compose version` |
| k6 (opcional) | 0.50+ | Correr los escenarios directo en tu máquina | `k6 version` |
| jq (opcional) | 1.6+ | `scripts/monitor.sh` parsea respuestas de Prometheus | `jq --version` |

### Para desplegar de verdad (infraestructura)

Esta práctica **no es ejecutable 100% local**; el despliegue real necesita:

- **Cuenta AWS** con permisos para EKS, RDS, ElastiCache, ECR, VPC e IAM, más un
  **bucket S3** (`jenkins-tf-state`) para el estado de Terraform.
- **AWS CLI v2** configurado (`aws configure` o credenciales de Jenkins) — lo usan el
  login a ECR y los providers de Terraform.
- **Jenkins** con agentes `docker` y credenciales AWS; plugins *Docker Pipeline*, *JUnit*,
  *HTML Publisher*, *Slack Notification*, *SonarQube Scanner* y *HashiCorp Vault*.
- **Credenciales de Jenkins** que el pipeline referencia por id:
  - `vault-approle` — AppRole de Vault, usado por `withVault` en la etapa de Terraform.
  - `github-credentials` — usuario y token con permiso de push, para publicar la versión
    desplegada en el repositorio (write-back de GitOps).
- Servicios de plataforma que el pipeline asume ya instalados: **SonarQube**, **ArgoCD**,
  **External Secrets Operator**, **Vault**, **Istio**, **KEDA**, **Litmus** y el stack
  **kube-prometheus** (Prometheus/Alertmanager/Grafana).
- El password de la base **nunca va en tfvars**: lo lee `withVault` desde
  `secret/jenkins-cloud-native-app/<ambiente>/database` y solo existe como variable de
  entorno durante `terraform plan/apply`. Para ejecutarlo a mano sin Jenkins, exporta
  `TF_VAR_db_password` desde tu propio Vault.

Lo que sí se puede validar sin infraestructura:

```bash
# Formato y validación de Terraform (sin backend ni credenciales)
cd infrastructure/terraform
terraform fmt -check -recursive
terraform init -backend=false && terraform validate

# Render de los manifiestos de Kubernetes
kubectl kustomize kubernetes/overlays/dev

# Plantilla Blue/Green (lo que hace la etapa del pipeline)
sed "s/COLOR_PLACEHOLDER/green/g" kubernetes/overlays/production/deployment.yaml

# Escenarios K6 contra cualquier URL
k6 run -e SCENARIO=smoke -e USERS=10 -e DURATION=30s \
   -e BASE_URL=http://localhost:3000 tests/performance/scenario.js
```

Para aplicar la infraestructura real:

```bash
cd infrastructure/terraform/environments/dev
export TF_VAR_db_password='<password desde Vault o el secret manager>'   # nunca en tfvars
terraform init -backend-config="bucket=jenkins-tf-state" \
               -backend-config="key=jenkins-cloud-native-app/dev/terraform.tfstate" \
               -backend-config="region=us-east-1"
terraform plan -out=tfplan && terraform apply tfplan
```

## Correcciones aplicadas sobre el documento original

1. **Módulo `redis` faltante** — `main.tf` del PDF invoca `module "redis"` pero la estructura
   solo lista `vpc/`, `eks/` y `rds/`. Se creó `modules/redis/` (ElastiCache).
2. **`input` dentro de `sh`** — el PDF pone el paso `input message:` de Jenkins *dentro* de un
   script de shell (`if [ "$ENVIRONMENT" == "production" ]; then input message: ... fi`), lo cual
   no es shell válido. Se movió a Groovy antes del `terraform apply`.
3. **Outputs en `outputs.tf`** — el PDF los define en `main.tf` pero la estructura declara
   `outputs.tf`; se separaron para cumplir la estructura.
4. **`BUILD_TIMESTAMP` indefinido** — el Jenkinsfile lo usa al taggear imágenes sin definirlo;
   se definió a partir de `BUILD_NUMBER` (con `agent none` no se puede usar `sh()` en `environment`).
5. **`kubectl create ns chaos-testing`** — falla si el namespace ya existe; se volvió idempotente
   con `--dry-run=client -o yaml | kubectl apply -f -`.
6. **Experimento `cpu-hog`** — el Jenkinsfile del PDF lo ejecuta pero solo existen los manifiestos
   de `pod-failure` y `network-latency` en la estructura; se dejó fuera del loop (agregar
   `chaos/experiments/cpu-hog.yaml` si se desea).
7. **Smoke test Blue/Green** — `kubectl run --rm -it` no funciona en un pipeline sin TTY; se usa `-i`.
8. **Nombre del Deployment bajo Blue/Green** — el despliegue crea `<app>-blue`/`<app>-green`, pero el
   autoscaler, el patch de probes y el rollback apuntaban a `<app>` a secas, que en producción no
   existe: el rollback automático habría fallado justo cuando se necesita. Se agregó el helper
   `activeDeployment()`, que resuelve el color activo leyendo el selector del Service, y todos esos
   recursos lo usan.
9. **El autoscaler corría antes del switch** — la etapa Auto-Scaling se movió después de Blue/Green;
   si no, apuntaba al color que estaba por retirarse. Además KEDA quedó como único autoscaler
   (absorbe CPU/memoria y cubre RPS con su scaler de Prometheus): el HPA manual del PDF competía
   con el HPA que KEDA genera por debajo.
10. **Blue/Green desplegaba `:latest`** — el `sed` solo sustituía el color, así que la versión
    construida en el build nunca llegaba al clúster. Los overlays usan `IMAGE_PLACEHOLDER` y el
    pipeline inyecta `${DOCKER_REGISTRY}/${APP_NAME}:${APP_VERSION}`.
11. **Primer despliegue en producción** — `kubectl get service` sin `|| true` lanzaba excepción
    cuando el Service aún no existía y abortaba el pipeline. Ahora el primer run arranca en `blue`,
    crea el Service y un Service de preview por color para la prueba de humo.
12. **`sleep 300` bloqueando el agente** — la ventana de rollback ya no es una espera fija: el color
    anterior queda a 0 réplicas, así que `rollback.sh` lo reescala y repunta el Service en segundos,
    y la ventana dura hasta el siguiente despliegue.
13. **Chaos sin `ChaosEngine`** — `chaos/experiments/` solo define los `ChaosExperiment`; en Litmus el
    CR que ejecuta un experimento (y el que produce el veredicto) es el `ChaosEngine`, que el PDF
    nunca crea: la etapa esperaba un `ChaosResult` que jamás aparecía y moría a los 300s. Se agregó
    `chaos/engines/`, la `ServiceAccount` con RBAC que Litmus exige (`chaos/rbac.yaml`), y el
    pipeline ahora lee el veredicto del propio engine. Además `pod-failure` ejecutaba
    `-name pod-failure`, que no existe en el binario de go-runner: el experimento real es
    `pod-delete`.

**Caveats conocidos (fieles al PDF):**

- Con `agent none`, los `sh`/`cleanWs()` de los bloques `post` requieren un nodo; si el controlador
  lo rechaza, envolver en `node('docker') { ... }`.
- La consulta de "métrica" `container_cpu_usage` / `container_memory_usage` no existe con esos
  nombres exactos en cAdvisor (`container_cpu_usage_seconds_total`, `container_memory_usage_bytes`);
  la etapa solo imprime la respuesta de Prometheus, no falla.
- El `ScaledObject` de KEDA declara un trigger sobre la cola SQS `<app>-queue`, pero el servicio no
  consume esa cola: hoy escala por CPU, memoria y RPS. Para que el trigger tenga efecto real falta
  un consumidor (y la cola en Terraform).
- **La `Application` de producción no autosincroniza** (ver la sección de GitOps): con Blue/Green
  activo es la única configuración correcta, pero significa que producción no se autorrepara sola.
- **Terraform, antes de un `apply` real**: el backend S3 no declara tabla de locking, no se crea el
  OIDC provider que KEDA-SQS y el ALB Controller necesitan (IRSA), y `engine_version = "15.3"` ya no
  está disponible en RDS.

## Checklist de la práctica

- [x] Infraestructura como Código con Terraform — `fmt -check` y `validate` limpios en root y ambientes
- [~] Kubernetes con auto-scaling — KEDA escala por CPU/memoria/RPS; el trigger SQS necesita IRSA y un consumidor
- [~] Service Mesh con Istio — manifiestos válidos, pero Istio no se instala y los hosts canary/mirror no existen
- [x] Chaos Engineering — `ChaosExperiment` + `ChaosEngine` + RBAC, con el veredicto leído del engine
- [x] Blue/Green deployments — imagen versionada, primer despliegue soportado y rollback por color
- [x] Monitoreo con Prometheus/Grafana — el servicio emite las métricas que consultan alertas y dashboard, verificado con Prometheus real
- [x] GitOps con ArgoCD — `AppProject` + `Application` por ambiente y el pipeline publicando la versión en Git
- [x] Recovery automático — PDB + verificación de las tres probes sobre el Deployment activo
- [x] Secret Management con Vault — `ExternalSecret` en el clúster y `withVault` para Terraform; ningún valor en el repositorio
- [x] Pruebas de rendimiento automatizadas — 4 escenarios K6 contra un servicio que ahora existe y responde `/health`

Leyenda: `[x]` cumple · `[~]` parcial · `[ ]` no cumple.

**Hasta dónde llega la verificación.** Lo que corre en esta máquina está probado
ejecutándolo: la aplicación, su imagen, las probes, las métricas contra un Prometheus
real, K6, Terraform (`validate`) y el render de todos los manifiestos. Lo que necesita
un clúster —ArgoCD, Vault, Istio, KEDA, Litmus— está verificado **estructuralmente**:
los manifiestos se validan contra el esquema real de cada CRD (kubeconform con el
catálogo de CRDs), pero no se han desplegado. Es una diferencia real de confianza y
conviene tenerla presente al leer los `[x]` de esas filas.
