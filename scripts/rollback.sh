#!/usr/bin/env bash
# Rollback de la aplicación en un ambiente.
# Uso: ./scripts/rollback.sh <dev|staging|production>
#
# En producción el despliegue es Blue/Green: los Deployments se llaman <app>-blue y
# <app>-green, y el color activo vive en el selector del Service. Revertir ahí NO es
# un 'rollout undo' sobre <app> — ese Deployment no existe —, sino devolver el tráfico
# al color anterior, que el pipeline dejó escalado a 0 réplicas.
# En dev/staging el Deployment conserva el nombre base y sí aplica 'rollout undo'.
set -euo pipefail

readonly ENVIRONMENT="${1:-dev}"
readonly APP_NAME="jenkins-cloud-native-app"
readonly REPLICAS="${REPLICAS:-3}"

echo "⏪ Iniciando rollback de ${APP_NAME} en ${ENVIRONMENT}..."

rollback_plain_deployment() {
    echo "Revirtiendo a la revisión anterior de deployment/${APP_NAME}..."
    kubectl rollout history "deployment/${APP_NAME}" -n "${ENVIRONMENT}" || true
    kubectl rollout undo "deployment/${APP_NAME}" -n "${ENVIRONMENT}"
    kubectl rollout status "deployment/${APP_NAME}" -n "${ENVIRONMENT}" --timeout=300s
}

rollback_blue_green() {
    local active_color previous_color

    active_color=$(kubectl get service "${APP_NAME}" -n "${ENVIRONMENT}" \
        -o jsonpath='{.spec.selector.color}' 2>/dev/null || true)

    if [[ -z "${active_color}" ]]; then
        echo "⚠️  No hay Service con color activo en ${ENVIRONMENT}: no hay despliegue que revertir." >&2
        return 0
    fi

    if [[ "${active_color}" == "blue" ]]; then
        previous_color="green"
    else
        previous_color="blue"
    fi

    echo "Color activo: ${active_color} → se intenta volver a ${previous_color}"

    if ! kubectl get deployment "${APP_NAME}-${previous_color}" -n "${ENVIRONMENT}" > /dev/null 2>&1; then
        echo "⚠️  No existe ${APP_NAME}-${previous_color} (probablemente el primer despliegue)." >&2
        echo "    Se revierte la revisión anterior de ${APP_NAME}-${active_color}." >&2
        kubectl rollout undo "deployment/${APP_NAME}-${active_color}" -n "${ENVIRONMENT}"
        kubectl rollout status "deployment/${APP_NAME}-${active_color}" -n "${ENVIRONMENT}" --timeout=300s
        return 0
    fi

    # Levantar el color anterior ANTES de mandarle tráfico
    kubectl scale "deployment/${APP_NAME}-${previous_color}" -n "${ENVIRONMENT}" --replicas="${REPLICAS}"
    kubectl rollout status "deployment/${APP_NAME}-${previous_color}" -n "${ENVIRONMENT}" --timeout=300s

    # Devolver el tráfico
    kubectl patch service "${APP_NAME}" -n "${ENVIRONMENT}" \
        -p "{\"spec\":{\"selector\":{\"app\":\"${APP_NAME}\",\"color\":\"${previous_color}\"}}}"
    kubectl label service "${APP_NAME}" -n "${ENVIRONMENT}" "color=${previous_color}" --overwrite

    # Retirar el color que falló, conservándolo a 0 réplicas para diagnóstico
    kubectl scale "deployment/${APP_NAME}-${active_color}" -n "${ENVIRONMENT}" --replicas=0

    echo "🔵🔴 Tráfico devuelto a ${previous_color}; ${active_color} queda a 0 réplicas para diagnóstico."
}

if [[ "${ENVIRONMENT}" == "production" ]]; then
    rollback_blue_green
else
    rollback_plain_deployment
fi

# Verificar salud tras el rollback
kubectl get pods -n "${ENVIRONMENT}" -l "app=${APP_NAME}"

echo "✅ Rollback completado en ${ENVIRONMENT}"
