# Práctica 2: Pipeline con IaC, Monitoreo y Auto-Scaling

**Nivel:** Experto — UTN, División de Informática y Computación

## Objetivo

Implementar un pipeline completo que incluya **Infraestructura como Código (IaC)** con
Terraform, **monitoreo avanzado** con Prometheus/Grafana, **auto-scaling** basado en
métricas y **recovery automático** de servicios.

## Estructura del proyecto

```text
jenkins-cloud-native-app/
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

## Etapas del pipeline (`Jenkinsfile.expert`)

| Etapa | Qué hace | Condición |
| --- | --- | --- |
| Validación de Código y Seguridad | SonarQube + Trivy (fs e imagen) + git-secrets/trufflehog (paralelo) | siempre |
| Infraestructura como Código | `terraform init/plan/apply` por ambiente; **aprobación manual en producción** | `DEPLOY_INFRASTRUCTURE` |
| Build y Push de Imágenes | `docker buildx` multi-arch (amd64+arm64) → ECR | siempre |
| Rendimiento y Escalabilidad | K6 con 4 escenarios: smoke(10), load(100), stress(500), spike(1000) | siempre |
| Service Mesh con Istio | VirtualService (canary 90/10, mirror, retries, fault injection) + DestinationRule (circuit breaking) | producción |
| Chaos Engineering | Litmus: pod-failure y network-latency, espera del veredicto `Pass` | `RUN_CHAOS_EXPERIMENTS` y NO producción |
| Blue/Green Deployment | Detecta color activo, despliega el otro con la imagen del build, smoke test, switch de selector; el color anterior queda a 0 réplicas para rollback | producción |
| Auto-Scaling | KEDA `ScaledObject` (CPU 70%, memoria 80%, RPS vía Prometheus, cola SQS) sobre el color recién activado | producción + IaC |
| Monitoreo y Alertas | Aplica PrometheusRule + dashboards de Grafana, verifica métricas | siempre |
| GitOps Sync con ArgoCD | `argocd app sync` + `wait --health` | producción |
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
  *HTML Publisher*, *Slack Notification*, *SonarQube Scanner*.
- Servicios de plataforma que el pipeline asume ya instalados: **SonarQube**, **ArgoCD**,
  **Istio**, **KEDA**, **Litmus** y el stack **kube-prometheus** (Prometheus/Alertmanager/Grafana).
- El password de la base **nunca va en tfvars**: exporta `TF_VAR_db_password` (desde Vault
  o el secret manager) antes de `terraform plan/apply`.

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
- **No hay aplicación ni Dockerfile en el repo**: la etapa `docker buildx build ... .` no puede
  completar, y todo lo que la sigue (K6, HPA/KEDA, Blue/Green, probes) describe un servicio que este
  repositorio no contiene.
- **GitOps y Vault son declarativos solo de nombre**: no hay `Application` de ArgoCD ni repo de
  manifiestos declarado, y `VAULT_ADDR` se define sin que nada lo use (la higiene real del secreto la
  da `TF_VAR_db_password`, no Vault).
- **Terraform, antes de un `apply` real**: el backend S3 no declara tabla de locking, no se crea el
  OIDC provider que KEDA-SQS y el ALB Controller necesitan (IRSA), y `engine_version = "15.3"` ya no
  está disponible en RDS.

## Checklist de la práctica

- [x] Infraestructura como Código con Terraform — `fmt -check` y `validate` limpios en root y ambientes
- [~] Kubernetes con auto-scaling — KEDA apunta al Deployment correcto; falta IRSA para el trigger SQS
- [~] Service Mesh con Istio — manifiestos válidos, pero Istio no se instala y los hosts canary/mirror no existen
- [x] Chaos Engineering — `ChaosExperiment` + `ChaosEngine` + RBAC, con el veredicto leído del engine
- [x] Blue/Green deployments — imagen versionada, primer despliegue soportado y rollback por color
- [~] Monitoreo con Prometheus/Grafana — scrape, reglas y dashboard correctos, sin app que emita las métricas
- [ ] GitOps con ArgoCD — solo `argocd app sync`; sin `Application` ni repo de manifiestos
- [x] Recovery automático — PDB + verificación de las tres probes sobre el Deployment activo
- [ ] Secret Management con Vault — `VAULT_ADDR` declarado y sin uso; el secreto viaja por `TF_VAR_db_password`
- [~] Pruebas de rendimiento automatizadas — 4 escenarios K6 listos; el pipeline llama a `k6` sin instalarlo

Leyenda: `[x]` cumple · `[~]` parcial · `[ ]` no cumple. El bloqueo transversal de los parciales es
que el repositorio no contiene la aplicación ni su Dockerfile.
