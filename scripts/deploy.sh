#!/usr/bin/env bash
# Despliegue manual con kustomize.
# Uso: ./scripts/deploy.sh <dev|staging> [tag-de-imagen]
#
# El camino normal en dev y staging es GitOps: el pipeline publica la versión en
# kubernetes/overlays/<ambiente>/kustomization.yaml y ArgoCD la sincroniza. Este
# script es la vía manual (sin ArgoCD instalado, o para una recuperación puntual);
# nótese que, con autosync activo, ArgoCD revertirá lo que se aplique por aquí si
# no está también en el repositorio.
#
# Producción NO se despliega con este script: usa Blue/Green desde el pipeline, que
# crea <app>-blue/<app>-green y mueve el selector del Service. Un 'apply -k' aquí
# crearía un Deployment sin color que ningún Service selecciona.
set -euo pipefail

readonly ENVIRONMENT="${1:-dev}"
readonly IMAGE_TAG="${2:-latest}"
readonly APP_NAME="jenkins-cloud-native-app"
readonly ECR_REGISTRY="${ECR_REGISTRY:-123456789012.dkr.ecr.us-east-1.amazonaws.com}"

if [[ "${ENVIRONMENT}" == "production" ]]; then
    echo "❌ Producción se despliega con Blue/Green desde el pipeline, no con este script." >&2
    echo "   Para revertir producción: ./scripts/rollback.sh production" >&2
    exit 1
fi

echo "🚀 Desplegando ${APP_NAME}:${IMAGE_TAG} en ${ENVIRONMENT}..."

kubectl create namespace "${ENVIRONMENT}" --dry-run=client -o yaml | kubectl apply -f -

cd "$(dirname "$0")/../kubernetes/overlays/${ENVIRONMENT}"

# La sintaxis es <imagen-original>=<imagen-nueva>:<tag>. La versión anterior pasaba
# un solo argumento y silenciaba el error con '|| true', así que fallaba en silencio
# y se desplegaba siempre el tag que ya estuviera escrito en el kustomization.
kustomize edit set image "${ECR_REGISTRY}/${APP_NAME}=${ECR_REGISTRY}/${APP_NAME}:${IMAGE_TAG}"

kubectl apply -k .

kubectl rollout status "deployment/${APP_NAME}" -n "${ENVIRONMENT}" --timeout=300s

echo "✅ Despliegue completado en ${ENVIRONMENT}"
echo "ℹ️  Si ArgoCD gestiona este ambiente, publica también el cambio en Git para que no lo revierta."
