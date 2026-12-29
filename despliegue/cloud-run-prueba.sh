#!/usr/bin/env bash
# Despliegue de PRUEBA de Cazurronics en Google Cloud Run. No toca el dominio, ni Vercel, ni los datos de producción.
# Se lanza desde Cloud Shell (la terminal del navegador de Google Cloud) o desde cualquier sitio con gcloud y sesión iniciada:
#   PROYECTO=id-del-proyecto bash despliegue/cloud-run-prueba.sh            → despliega
#   PROYECTO=id-del-proyecto bash despliegue/cloud-run-prueba.sh probar     → comprueba que responde
#   PROYECTO=id-del-proyecto bash despliegue/cloud-run-prueba.sh borrar     → lo quita todo (servicio e imágenes)
#
# Frenos de gasto que pone este script (una alerta de presupuesto avisa, pero no corta; esto sí acota):
#   · --no-allow-unauthenticated: solo entra quien tenga permiso en el proyecto. Lo que rechaza Google no llega al
#     contenedor y no se cobra. Nadie de fuera puede generar gasto.
#   · --min-instances 0: sin visitas no hay nada encendido ni se cobra nada.
#   · --max-instances 1: como mucho un contenedor de 1 vCPU y 512 MB, pase lo que pase.
#   · --cpu-throttling: solo se cobra mientras se atiende una petición.
#   · Sin tarea programada, sin claves y sin datos reales: la web guarda en memoria y no puede llamar a la IA ni a Google Maps.
set -euo pipefail

: "${PROYECTO:?Falta PROYECTO=id-del-proyecto}"
REGION="${REGION:-europe-west1}"   # Bélgica: precio de nivel 1, el mismo sobre el que se calcula lo gratis
SERVICIO="${SERVICIO:-cazurronics-prueba}"
gc() { gcloud --project "$PROYECTO" "$@"; }
direccion() { gc run services describe "$SERVICIO" --region "$REGION" --format 'value(status.url)'; }
# La cabecera X-Serverless-Authorization es la de Google; así Authorization queda libre para la clave de los crons
pedir() { curl -s -o /dev/null -w "%{http_code} $1\n" -H "X-Serverless-Authorization: Bearer $(gcloud auth print-identity-token)" "$(direccion)$1"; }

case "${1:-desplegar}" in
  desplegar)
    echo "Cuenta de facturación del proyecto (si sale vacío, NO sigas: no se activa facturación nueva):"
    gcloud billing projects describe "$PROYECTO" --format 'value(billingAccountName,billingEnabled)'
    read -r -p "¿Desplegar $SERVICIO en $PROYECTO ($REGION)? [s/N] " ok; [ "$ok" = "s" ] || exit 0
    gc services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
    gc run deploy "$SERVICIO" --source . --region "$REGION" \
      --no-allow-unauthenticated --min-instances 0 --max-instances 1 \
      --cpu 1 --memory 512Mi --concurrency 40 --timeout 120 --cpu-throttling \
      --set-env-vars "NEXT_PUBLIC_SITE_URL=https://www.cazurronics.es"
    echo "Desplegado en: $(direccion)  (pide permiso de Google: no se abre desde un navegador sin sesión)"
    ;;
  probar)
    for ruta in /robots.txt / /planner /despensa /agenda-leon /finde /sitemap.xml /panel /api/finde; do pedir "$ruta"; done
    echo "Sin permiso de Google tiene que dar 403:"; curl -s -o /dev/null -w "%{http_code} /\n" "$(direccion)/"
    ;;
  borrar)
    gc run services delete "$SERVICIO" --region "$REGION" --quiet || true
    gc artifacts repositories delete cloud-run-source-deploy --location "$REGION" --quiet || true
    echo "Quitado. Queda el cubo de Cloud Storage con el código subido para compilar (…_cloudbuild): bórralo desde la consola si no se va a seguir."
    ;;
  *) echo "Uso: desplegar | probar | borrar"; exit 1 ;;
esac
