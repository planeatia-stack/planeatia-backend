# 🥗 PLANEATIA Backend — Guía de despliegue en Railway

## Arquitectura

```
Usuario (app/web)
      │
      │  HTTPS — solo JWT, sin API keys
      ▼
PLANEATIA Backend (Railway)
      │
      │  API key de Anthropic — solo en el servidor
      ▼
Anthropic Claude API
```

La API key de Anthropic **nunca llega al cliente**. El usuario se autentica
con Google o Apple, recibe un JWT, y ese JWT es lo único que viaja entre
la app y el servidor.

---

## Paso 1 — Crear proyecto en Railway

1. Ve a **railway.app** e inicia sesión con GitHub.
2. Haz clic en **New Project → Deploy from GitHub repo**.
3. Sube este código a un repositorio de GitHub (público o privado).
4. Railway detectará automáticamente Node.js y desplegará.

> La URL de tu servidor será algo como:
> `https://planeatia-backend-production.up.railway.app`

---

## Paso 2 — Configurar variables de entorno en Railway

En el dashboard de Railway → tu proyecto → **Variables**, añade:

| Variable | Valor | Dónde obtenerla |
|---|---|---|
| `ANTHROPIC_API_KEY` | `sk-ant-api03-...` | console.anthropic.com → API Keys |
| `JWT_SECRET` | Cadena aleatoria larga | Genera en: [randomkeygen.com](https://randomkeygen.com) |
| `GOOGLE_CLIENT_ID` | `XXXXXXX.apps.googleusercontent.com` | Ver Paso 3 |
| `APPLE_CLIENT_ID` | `com.tudominio.planeatia` | Ver Paso 4 |
| `APPLE_TEAM_ID` | `XXXXXXXXXX` | developer.apple.com |
| `APPLE_KEY_ID` | `XXXXXXXXXX` | developer.apple.com |
| `APPLE_PRIVATE_KEY` | Contenido del .p8 | developer.apple.com |
| `APP_URL` | `https://planeatia.tudominio.com` | Tu dominio de la app |
| `NODE_ENV` | `production` | — |

---

## Paso 3 — Configurar Google OAuth

1. Ve a **console.cloud.google.com**
2. Crea un proyecto nuevo → **APIs y Servicios → Credenciales**
3. Haz clic en **Crear credenciales → ID de cliente OAuth**
4. Tipo de aplicación: **Aplicación web**
5. En **Orígenes autorizados** añade:
   - `https://planeatia.tudominio.com`
   - `http://localhost:3000` (para desarrollo)
6. Copia el **ID de cliente** → pégalo en:
   - Variable `GOOGLE_CLIENT_ID` en Railway
   - Constante `GOOGLE_CLIENT_ID` en el fichero `planeatia-v1.html` (línea ~932)

---

## Paso 4 — Configurar Apple Sign In

> Solo necesario si quieres publicar en App Store o si tus usuarios usan Safari/iOS.

1. Ve a **developer.apple.com → Certificates, IDs & Profiles**
2. En **Identifiers** crea un nuevo App ID:
   - Bundle ID: `com.tudominio.planeatia`
   - Activa la capability **Sign In with Apple**
3. En **Keys** crea una nueva key:
   - Activa **Sign In with Apple**
   - Descarga el archivo `.p8` (solo se puede descargar una vez)
4. Apunta los valores:
   - **Team ID**: en la esquina superior derecha de tu cuenta
   - **Key ID**: en el detalle de la key creada
   - **Private Key**: contenido del archivo `.p8`
5. Añade todos estos valores en las variables de Railway.

---

## Paso 5 — Actualizar la app con la URL del backend

Abre `planeatia-v1.html` y busca la línea ~932:

```javascript
const API_URL = 'https://planeatia-backend.up.railway.app';
const GOOGLE_CLIENT_ID = 'TU_GOOGLE_CLIENT_ID.apps.googleusercontent.com';
```

Sustituye por tus valores reales y guarda.

---

## Paso 6 — Publicar la app web

La app (`planeatia-v1.html`) es un archivo HTML autónomo. Puedes:

**Opción A — Servir desde Railway** (más simple):
Añade este código al inicio de `src/index.js`:
```javascript
const path = require('path');
app.use(express.static(path.join(__dirname, '../public')));
```
Y pon `planeatia-v1.html` en la carpeta `public/` como `index.html`.

**Opción B — Netlify/Vercel** (más rápido):
- Arrastra el fichero HTML a **netlify.com/drop**
- O crea un repo con el HTML y conéctalo a Vercel.
- Tiempo de despliegue: < 1 minuto.

**Opción C — GitHub Pages** (gratis):
```bash
git init
git add planeatia-v1.html
git mv planeatia-v1.html index.html
git commit -m "PLANEATIA v1"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/planeatia.git
git push -u origin main
```
Activa GitHub Pages en Settings → Pages.

---

## Paso 7 — Convertir en PWA instalable (opcional pero recomendado)

Crea un archivo `manifest.json` junto al HTML:

```json
{
  "name": "PLANEATIA",
  "short_name": "PLANEATIA",
  "description": "Nutrición que te cuida",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#f4f1eb",
  "theme_color": "#2d5a27",
  "orientation": "portrait",
  "icons": [
    { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]
}
```

Y añade en el `<head>` del HTML:
```html
<link rel="manifest" href="/manifest.json">
```

Con esto los usuarios pueden instalar PLANEATIA en su móvil desde el navegador
como si fuera una app nativa, sin pasar por App Store ni Google Play.

---

## Costes estimados

| Servicio | Coste mensual |
|---|---|
| Railway (servidor Node.js) | ~5–10€/mes (plan Hobby) |
| Anthropic API (por menú generado) | ~0,03–0,05€ por menú |
| Con 100 usuarios activos/semana | ~3–5€/mes en API |
| **Total con 100 usuarios** | **~10–15€/mes** |

El margen con 100 usuarios pagando 3,99€/mes Basic = 399€ ingresos vs ~15€ costes.

---

## Estructura del proyecto

```
planeatia-backend/
├── src/
│   └── index.js          ← Servidor Express completo
├── package.json
├── railway.json          ← Configuración Railway
├── .env.example          ← Variables de entorno de ejemplo
├── .gitignore
└── README.md

planeatia-v1.html         ← App web/PWA (archivo único)
```

---

## Comandos de desarrollo local

```bash
cd planeatia-backend
npm install
cp .env.example .env      # Rellena con tus valores
npm run dev               # Arranca con nodemon en http://localhost:3000
```

---

## Soporte

Para integración con pasarela de pago (Stripe), base de datos de usuarios
(PostgreSQL en Railway), o publicación en App Store/Google Play con Capacitor,
consulta con tu equipo de desarrollo.
