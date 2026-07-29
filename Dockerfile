# Imagen del servicio. El pipeline la construye desde la raíz del repositorio:
#   docker buildx build --platform linux/amd64,linux/arm64 -t $ECR/$APP:$VERSION --push .
#
# Multi-stage para que la imagen final no lleve las dependencias de desarrollo ni el
# toolchain de instalación.
FROM node:20-alpine AS deps

WORKDIR /app

# Copiar solo el manifiesto antes del código: mientras las dependencias no cambien,
# esta capa se reutiliza y la instalación no se repite en cada build.
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---------------------------------------------------------------------------

FROM node:20-alpine AS runtime

# curl para el HEALTHCHECK; tini para que el PID 1 propague SIGTERM al proceso Node
# (sin él, el cierre ordenado del rollout no llegaría a ejecutarse)
RUN apk add --no-cache curl tini

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY app/package.json ./
COPY app/src ./src

# El usuario 'node' ya existe en la imagen oficial: el contenedor no corre como root
USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD curl -fsS http://localhost:8080/health || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/index.js"]
