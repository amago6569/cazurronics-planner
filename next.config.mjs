// Sitios que usa la web: teselas del mapa (OpenStreetMap), iconos de Leaflet (cdnjs), fotos de Google/Wikimedia/Unsplash,
// Street View (google.com) y el envío de negocios a Google Apps Script.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://cdnjs.cloudflare.com https://*.googleusercontent.com https://upload.wikimedia.org https://images.unsplash.com https://maps.googleapis.com https://*.gstatic.com https://*.google.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://nominatim.openstreetmap.org https://script.google.com https://script.googleusercontent.com",
  "frame-src https://www.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  // Cada aviso llega a /api/csp y se cuenta en /panel/mas (lib/csp.js): así se sabe cuándo se puede activar de verdad
  "report-uri /api/csp",
  "report-to csp",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Solo para el servidor propio (Docker, ver DESPLIEGUE-PROPIO.md): empaqueta la web con lo justo para arrancar con node.
  // En Vercel esta variable no existe y todo sigue como siempre.
  ...(process.env.SALIDA_PROPIA === "1" ? { output: "standalone" } : {}),
  reactStrictMode: false, // Apagamos el renderizado doble que marea al mapa
  poweredByHeader: false, // No anunciamos con qué está hecha la web

  // Cabeceras de seguridad básicas en todas las páginas. No cambian nada de lo que se ve:
  //  · nosniff: el navegador no "adivina" tipos de archivo (evita ataques con archivos disfrazados)
  //  · SAMEORIGIN: otra web no puede meter Cazurronics dentro de un iframe para engañar a la gente
  //  · Referrer-Policy: a las webs externas (bares, entradas...) solo les llega el dominio, no la URL del plan
  //  · Permissions-Policy: la web no usa cámara ni micro, así que se bloquean; la ubicación solo la pide la propia web ("Usar mi ubicación")
  // La cara nueva (portada con la rosa, Planner y Despensa) son páginas estáticas en public/inicio/ que usan las mismas
  // APIs de siempre. Para volver a la de antes basta con quitar estas tres líneas: src/app/page.js y despensa/page.js siguen ahí.
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/", destination: "/inicio/index.html" },
        { source: "/planner", destination: "/inicio/planner.html" },
        { source: "/despensa", destination: "/inicio/despensa.html" },
        { source: "/liga", destination: "/liga/index.html" }, // Liga Cazurra (de momento sin enlace desde la web)
      ],
    };
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
          // HSTS: el navegador entra siempre por https, aunque alguien escriba http://
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // Lista de sitios de los que la web puede cargar cosas. De momento en modo "solo avisar": no bloquea nada,
          // y cada aviso se cuenta en /panel/mas. Cuando pase una semana sin avisos de sitios que la web usa, se activa de verdad.
          { key: "Content-Security-Policy-Report-Only", value: CSP },
          { key: "Reporting-Endpoints", value: 'csp="/api/csp"' },
        ],
      },
      {
        // Fotos, vídeos, letra y librerías de la cara nueva y de la Liga: el navegador las guarda un día y, durante una
        // semana más, enseña la copia mientras comprueba si hay otra nueva. La segunda visita no vuelve a bajar nada.
        source: "/:carpeta(inicio|liga)/:ruta*.:ext(webp|jpg|png|mp4|woff2)",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/:carpeta(inicio|liga)/vendor/:ruta*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        // El panel de gasto no se guarda en buscadores ni en cachés, aunque alguien lo enlace
        source: "/admin/:ruta*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Cache-Control", value: "no-store" }],
      },
      {
        // La copia de la web en cazurronics-planner.vercel.app (y las de prueba de Vercel) no debe salir en Google:
        // solo cuenta cazurronics.es. Sigue funcionando igual, simplemente los buscadores no la guardan.
        source: "/:path*",
        has: [{ type: "host", value: "(?<sub>.*)\\.vercel\\.app" }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
