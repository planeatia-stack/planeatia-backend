// ─────────────────────────────────────────────────────────────────
// PLANEATIA Backend — src/index.js
// Express + Google/Apple OAuth + JWT + Anthropic proxy
// Rate limit: 2 menús/semana por usuario | Perfil inmutable
// Despliegue: Railway (railway.app)
// ─────────────────────────────────────────────────────────────────

require('dotenv').config();
const express     = require('express');
const cors        = require('cors');
const jwt         = require('jsonwebtoken');
const rateLimit   = require('express-rate-limit');
const Anthropic   = require('@anthropic-ai/sdk');
const { OAuth2Client } = require('google-auth-library');
const appleSignin = require('apple-signin-auth');

const app       = express();
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// ── ALMACÉN EN MEMORIA ────────────────────────────────────────────
// Estructura: userId → { count, weekKey, profileLocked }
// En producción sustituir por PostgreSQL en Railway.
const userStore = new Map();

function getWeekKey() {
  const now = new Date();
  const startOfYear = new Date(now.getFullYear(), 0, 1);
  const week = Math.ceil(((now - startOfYear) / 86400000 + startOfYear.getDay() + 1) / 7);
  return `${now.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

function getUserData(userId) {
  if (!userStore.has(userId)) {
    userStore.set(userId, { count: 0, weekKey: getWeekKey(), profileLocked: false });
  }
  const data = userStore.get(userId);
  const currentWeek = getWeekKey();
  if (data.weekKey !== currentWeek) {
    data.count = 0;
    data.weekKey = currentWeek;
    userStore.set(userId, data);
  }
  return data;
}

// ── MIDDLEWARE ────────────────────────────────────────────────────
app.use(express.json({ limit: '50kb' }));
// CORS: permitir el dominio propio y desarrollo local
const ALLOWED_ORIGINS = [
  'https://planeatia.com',
  'https://www.planeatia.com',
  process.env.APP_URL,
  'http://localhost:3000',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
].filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Permitir peticiones sin origin (apps móviles, Postman, etc.)
    if (!origin) return callback(null, true);
    if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    console.warn(`[PLANEATIA] Origen bloqueado por CORS: ${origin}`);
    callback(new Error(`Origen no permitido: ${origin}`));
  },
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

// Rate limiting global: 30 peticiones / IP / 15 min
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX) || 30,
  message: { error: 'Demasiadas peticiones. Intenta en unos minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', globalLimiter);

const WEEKLY_MENU_LIMIT = parseInt(process.env.WEEKLY_MENU_LIMIT) || 2;

// ── HELPERS AUTH ──────────────────────────────────────────────────
function generateToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, plan: user.plan || 'trial' },
    process.env.JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function verifyToken(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No autenticado' });
  }
  try {
    req.user = jwt.verify(auth.slice(7), process.env.JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Sesión expirada. Inicia sesión de nuevo.' });
  }
}

function checkPlan(requiredPlan) {
  const order = { trial: 0, basic: 1, pro: 2 };
  return (req, res, next) => {
    const userPlan = req.user?.plan || 'trial';
    if (order[userPlan] >= order[requiredPlan]) return next();
    if (userPlan === 'trial') {
      const registeredAt = req.user?.registeredAt || Date.now();
      if ((Date.now() - registeredAt) / 86400000 <= 14) return next();
    }
    return res.status(403).json({
      error: 'plan_required',
      required: requiredPlan,
      message: `Esta función requiere el plan ${requiredPlan}.`,
    });
  };
}

// Límite 2 menús/semana por usuario
function weeklyMenuLimit(req, res, next) {
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ error: 'No autenticado' });
  const data = getUserData(userId);
  if (data.count >= WEEKLY_MENU_LIMIT) {
    const daysUntilMonday = (8 - new Date().getDay()) % 7 || 7;
    return res.status(429).json({
      error: 'weekly_limit_reached',
      message: `Límite de ${WEEKLY_MENU_LIMIT} menús esta semana alcanzado. Se reinicia el lunes.`,
      limit: WEEKLY_MENU_LIMIT,
      used: data.count,
      resetsInDays: daysUntilMonday,
    });
  }
  next();
}

// ── RUTAS DE AUTENTICACIÓN ────────────────────────────────────────

// POST /api/auth/google
app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ error: 'Token requerido' });
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    const userId = `google_${payload.sub}`;
    const userData = getUserData(userId);
    const user = {
      id: userId, email: payload.email, name: payload.name,
      avatar: payload.picture, provider: 'google',
      plan: 'trial', registeredAt: Date.now(),
    };
    const token = generateToken(user);
    res.json({
      token,
      user: {
        id: user.id, email: user.email, name: user.name,
        avatar: user.avatar, plan: user.plan,
        menusThisWeek: userData.count,
        weeklyLimit: WEEKLY_MENU_LIMIT,
        profileLocked: userData.profileLocked,
      },
    });
  } catch (e) {
    console.error('Google auth error:', e.message);
    res.status(401).json({ error: 'Token de Google no válido' });
  }
});

// POST /api/auth/apple
app.post('/api/auth/apple', async (req, res) => {
  try {
    const { identityToken, fullName } = req.body;
    if (!identityToken) return res.status(400).json({ error: 'Token requerido' });
    const appleUser = await appleSignin.verifyIdToken(identityToken, {
      audience: process.env.APPLE_CLIENT_ID,
      ignoreExpiration: false,
    });
    const name = fullName
      ? `${fullName.givenName || ''} ${fullName.familyName || ''}`.trim()
      : appleUser.email?.split('@')[0] || 'Usuario';
    const userId = `apple_${appleUser.sub}`;
    const userData = getUserData(userId);
    const user = {
      id: userId, email: appleUser.email, name,
      avatar: null, provider: 'apple', plan: 'trial', registeredAt: Date.now(),
    };
    const token = generateToken(user);
    res.json({
      token,
      user: {
        id: user.id, email: user.email, name: user.name,
        plan: user.plan, menusThisWeek: userData.count,
        weeklyLimit: WEEKLY_MENU_LIMIT,
        profileLocked: userData.profileLocked,
      },
    });
  } catch (e) {
    console.error('Apple auth error:', e.message);
    res.status(401).json({ error: 'Token de Apple no válido' });
  }
});

// GET /api/auth/me — verificar sesión y devolver estado actualizado
app.get('/api/auth/me', verifyToken, (req, res) => {
  const userData = getUserData(req.user.sub);
  res.json({
    user: {
      id: req.user.sub, email: req.user.email,
      name: req.user.name, plan: req.user.plan,
      menusThisWeek: userData.count,
      weeklyLimit: WEEKLY_MENU_LIMIT,
      profileLocked: userData.profileLocked,
    },
  });
});

// ── PERFIL: bloquear tras primer guardado ─────────────────────────

// POST /api/profile/lock — se llama una sola vez al guardar el perfil
app.post('/api/profile/lock', verifyToken, (req, res) => {
  const userId = req.user.sub;
  const data = getUserData(userId);
  if (data.profileLocked) {
    return res.status(400).json({ error: 'El perfil ya está bloqueado y no puede modificarse.' });
  }
  data.profileLocked = true;
  userStore.set(userId, data);
  console.log(`[PLANEATIA] Perfil bloqueado: ${userId}`);
  res.json({ locked: true, message: 'Perfil guardado y bloqueado.' });
});

// GET /api/profile/status
app.get('/api/profile/status', verifyToken, (req, res) => {
  const data = getUserData(req.user.sub);
  res.json({
    profileLocked: data.profileLocked,
    menusThisWeek: data.count,
    weeklyLimit: WEEKLY_MENU_LIMIT,
    menusRemaining: Math.max(0, WEEKLY_MENU_LIMIT - data.count),
  });
});

// ── GENERACIÓN DE MENÚ ────────────────────────────────────────────

app.post('/api/menu/generate', verifyToken, checkPlan('trial'), weeklyMenuLimit, async (req, res) => {
  const { profile } = req.body;
  if (!profile || !profile.nombre) {
    return res.status(400).json({ error: 'Perfil incompleto' });
  }
  try {
    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4000,
      messages: [{ role: 'user', content: buildMenuPrompt(profile) }],
    });
    const clean = message.content[0].text.replace(/```json|```/g, '').trim();
    const menu = JSON.parse(clean);
    const data = getUserData(req.user.sub);
    data.count += 1;
    userStore.set(req.user.sub, data);
    res.json({
      menu,
      generatedAt: new Date().toISOString(),
      menusThisWeek: data.count,
      weeklyLimit: WEEKLY_MENU_LIMIT,
      menusRemaining: Math.max(0, WEEKLY_MENU_LIMIT - data.count),
    });
  } catch (e) {
    console.error('Menu error:', e.message);
    if (e instanceof SyntaxError) return res.status(502).json({ error: 'Error al procesar respuesta IA.' });
    res.status(500).json({ error: 'Error al generar el menú.' });
  }
});

// ── GENERACIÓN DE LISTA DE LA COMPRA (Plan Pro) ───────────────────

app.post('/api/shopping/generate', verifyToken, checkPlan('pro'), async (req, res) => {
  const { menu, personas } = req.body;
  if (!menu) return res.status(400).json({ error: 'Menú requerido' });
  try {
    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2000,
      messages: [{ role: 'user', content: buildShoppingPrompt(menu, personas || 2) }],
    });
    const clean = message.content[0].text.replace(/```json|```/g, '').trim();
    res.json({ shopping: JSON.parse(clean) });
  } catch (e) {
    console.error('Shopping error:', e.message);
    res.status(500).json({ error: 'Error al generar la lista.' });
  }
});

// GET /api/health
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', app: 'PLANEATIA', version: '1.0.0', env: process.env.NODE_ENV, domain: 'api.planeatia.com' });
});

// ── PROMPTS ───────────────────────────────────────────────────────
function buildMenuPrompt(p) {
  return `Eres nutricionista clínico español especializado en enfermedades autoinmunes y dieta mediterránea.
Genera un menú semanal completo (lunes a domingo).
PACIENTE: ${p.nombre}, ${p.edad}a, ${p.sexo||'N/E'}, ${p.peso}kg/${p.altura}cm
CONDICIONES: ${(p.condiciones||[]).join(', ')||'ninguna'} | MEDICACIÓN: ${p.medicacion||'ninguna'}
NOTAS: ${p.notas||'ninguna'} | DIETA: ${p.estilo||'Omnívoro'} | INTOLERANTE: ${p.noTolera||'nada'}
ACTIVIDAD: ${p.actividad||'Moderado'} | OBJETIVO: ${p.objetivo||'Reducir inflamación'}
TIEMPO: ${p.tiempo||'20-40 min'} | PRESUPUESTO: ${p.presupuesto||'Medio'} | PERSONAS: ${p.personas||2}
CULTURA: Cocina española y mediterránea. Productos de Mercadona/Carrefour/Lidl.
DESAYUNOS: tostadas con AOVE y tomate, huevos, yogur con fruta y nueces. Sin porridges ni mantequillas de frutos secos.
SIN GLUTEN: especificar siempre el cereal: "pan de trigo sarraceno","macarrones de lentejas rojas","espaguetis de arroz","fideos de maíz","harina de garbanzo". Nunca solo "sin gluten".
REGLAS: Celiaquía→CERO gluten; Hashimoto→sin bociógenos crudos,pescado azul 3x/sem,sin soja; Inflamación→AOVE,pescado azul,cúrcuma,nueces,sin ultraprocesados; Lupus/Artritis→sin solanáceas,boniato en lugar de patata; Colon irritable→verduras cocinadas,legumbres máx 2x/sem; Diabetes→sin refinados.
PROHIBIDO: miso,tofu,tempeh,tahini,kimchi,açaí,spirulina,chía,mantequilla de cacahuete/almendras.
Responde SOLO JSON válido:
{"semana":"Semana del [fecha]","nota_nutricional":"nota 1-2 frases","dias":[{"dia":"Lunes","desayuno":{"plato":"","ingredientes":[],"nota":""},"almuerzo":{"plato":"","ingredientes":[],"nota":""},"merienda":{"plato":"","ingredientes":[],"nota":""},"cena":{"plato":"","ingredientes":[],"nota":""}}]}
7 días completos. Platos variados, sin repetir. AOVE como grasa principal.`;
}

function buildShoppingPrompt(menu, personas) {
  return `Lista de la compra para ${personas} personas.
MENÚ: ${JSON.stringify(menu.dias)}
Responde SOLO JSON: {"categorias":[{"nombre":"Frutas y verduras","items":[{"nombre":"Tomates","cantidad":"1 kg"}]}]}
Categorías: Frutas y verduras, Carnes y aves, Pescados y mariscos, Huevos y lácteos, Legumbres arroz y pasta, Pan y cereales, Aceites conservas y condimentos, Otros.
Nombres en español de supermercado. Cantidades en g/kg/l/uds. Agrupa y suma cantidades para ${personas} personas.`;
}

// ── ARRANQUE ──────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🥗 PLANEATIA API en puerto ${PORT}`);
  console.log(`   Entorno:        ${process.env.NODE_ENV || 'development'}`);
  console.log(`   Anthropic key:  ${process.env.ANTHROPIC_API_KEY ? '✓' : '✗ FALTA'}`);
  console.log(`   Dominio:        api.planeatia.com`);
  console.log(`   CORS permitido: planeatia.com + www.planeatia.com`);
  console.log(`   Google ID:      ${process.env.GOOGLE_CLIENT_ID ? '✓' : '✗ FALTA'}`);
  console.log(`   Límite semanal: ${WEEKLY_MENU_LIMIT} menús/usuario/semana`);
});
