# Cazurronics Planner en servidor propio (ver DESPLIEGUE-PROPIO.md). No lo usa Vercel.
FROM node:24-alpine AS dependencias
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-alpine AS compilar
WORKDIR /app
COPY --from=dependencias /app/node_modules ./node_modules
COPY . .
# Las NEXT_PUBLIC_* quedan dentro de la web al compilar: hay que darlas aquí (no son secretas)
ARG NEXT_PUBLIC_SITE_URL=https://www.cazurronics.es
ARG NEXT_PUBLIC_GAS_BUSINESS_URL=
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_GAS_BUSINESS_URL=$NEXT_PUBLIC_GAS_BUSINESS_URL
ENV SALIDA_PROPIA=1 NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=compilar --chown=node:node /app/.next/standalone ./
COPY --from=compilar --chown=node:node /app/.next/static ./.next/static
COPY --from=compilar --chown=node:node /app/public ./public
COPY --from=compilar --chown=node:node /app/vercel.json /app/scripts/cron-propio.mjs ./cron/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3000/robots.txt >/dev/null || exit 1
CMD ["node", "server.js"]
