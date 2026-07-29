#!/bin/bash
# Despliega la aplicación en un ambiente con kustomize.
# Uso: ./scripts/deploy.sh <dev|staging|production> [tag-de-imagen]
set -e

ENVIRONMENT=${1:-dev}
IMAGE_TAG=${2:-latest}
APP_NAME="jenkins-cloud-native-app"
ECR_REGISTRY=${ECR_REGISTRY:-123456789012.dkr.ecr.us-east-1.amazonaws.com}

echo "🚀 Desplegando ${APP_NAME}:${IMAGE_TAG} en ${ENVIRONMENT}..."

# Crear namespace si no existe
kubectl create namespace "${ENVIRONMENT}" --dry-run=client -o yaml | kubectl apply -f -

# Aplicar overlay del ambiente con la imagen indicada
cd "$(dirname "$0")/../kubernetes/overlays/${ENVIRONMENT}"
kustomize edit set image "${ECR_REGISTRY}/${APP_NAME}:${IMAGE_TAG}" 2>/dev/null || true
kubectl apply -k .

# Esperar rollout
kubectl rollout status deployment/${APP_NAME} -n "${ENVIRONMENT}" --timeout=300s

echo "✅ Despliegue completado en ${ENVIRONMENT}"
