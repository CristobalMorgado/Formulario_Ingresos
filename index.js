if (!process.env.RENDER) {
  try {
    const dns = require('dns');
    dns.setDefaultResultOrder('ipv4first');
    dns.setServers(['8.8.8.8', '8.8.4.4']);
  } catch (e) {}
}
const express   = require('express');
const mongoose  = require('mongoose');
const cors      = require('cors');
const helmet    = require('helmet');
const path      = require('path');
const crypto    = require('crypto');
const jwt       = require('jsonwebtoken');
const bcrypt    = require('bcryptjs');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const Transaccion  = require('./models/Transaccion');
const Categoria    = require('./models/Categoria');
const SaldoInicial = require('./models/SaldoInicial');
const Usuario      = require('./models/Usuario');
const { NOMBRE_REGEX, EMAIL_REGEX, FOTO_PERFIL_REGEX, FOTO_PERFIL_MAX_CHARS } = require('./models/Usuario');
const { auth, JWT_SECRET } = require('./middleware/auth');
const { enviarCodigoRecuperacion } = require('./utils/mailer');

// Hash dummy de costo 12 para igualar tiempos de respuesta cuando el correo no existe en login
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('__billetera_timing_guard__', 12);

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ? process.env.ADMIN_EMAIL.toLowerCase().trim() : null;

function tieneRolAdmin(usuario) {
  return Boolean(usuario && (usuario.rol === 'admin' || (ADMIN_EMAIL && usuario.email === ADMIN_EMAIL)));
}

const app = express();

// Confiar en el primer proxy inverso (necesario en Render para detectar la IP real de cada visitante)
app.set('trust proxy', 1);

// Cabeceras de seguridad HTTP (CSP, anti-clickjacking, anti-sniffing, HSTS)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'", "https://mindicador.cl"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: process.env.RENDER ? [] : null
    }
  },
  frameguard: { action: 'deny' }
}));

// Restringir CORS: deshabilitado para dominios externos por defecto (mismo origen permitido nativamente)
const corsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : false;
app.use(cors({ origin: corsOrigins }));

// Límite estricto de 10 KB por defecto; únicamente PUT /api/auth/mi-perfil admite hasta 250 KB para foto comprimida
const jsonLimitDefault = express.json({ limit: '10kb' });
const jsonLimitPerfil  = express.json({ limit: '250kb' });
app.use((req, res, next) => {
  if (req.path === '/api/auth/mi-perfil' && req.method === 'PUT') {
    return jsonLimitPerfil(req, res, next);
  }
  return jsonLimitDefault(req, res, next);
});

// Manejo limpio de JSON malformado o que supere el límite permitido
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    const limite = (req.path === '/api/auth/mi-perfil' && req.method === 'PUT') ? '250 KB' : '10 KB';
    return res.status(413).json({ error: `El cuerpo de la solicitud excede el límite permitido (${limite}).` });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Formato JSON inválido en la solicitud.' });
  }
  next(err);
});

// Limitadores de peticiones (Rate Limiting) contra fuerza bruta y saturación
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes al servidor. Espera unos minutos e intenta nuevamente.' }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 10,
  skipSuccessfulRequests: true, // Solo descuentan intentos los logins fallidos
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos fallidos de inicio de sesión. Intenta nuevamente en 15 minutos.' }
});

const registroLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de registro desde esta conexión. Intenta más tarde.' }
});

const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de cambio de contraseña. Intenta nuevamente en 15 minutos.' }
});

const recoveryRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes de recuperación. Espera 15 minutos e intenta nuevamente.' }
});

const recoveryVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de verificación. Espera 15 minutos e intenta nuevamente.' }
});

app.use('/api', apiLimiter);

// Protección contra inyección de operadores NoSQL ($gt, $ne, etc.) y prototype pollution
function contieneClavesPeligrosas(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj)) {
    if (
      key.startsWith('$') ||
      key.includes('.') ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      return true;
    }
    if (typeof obj[key] === 'object' && obj[key] !== null && contieneClavesPeligrosas(obj[key])) {
      return true;
    }
  }
  return false;
}

app.use((req, res, next) => {
  if (contieneClavesPeligrosas(req.body) || contieneClavesPeligrosas(req.query)) {
    return res.status(400).json({ error: 'Solicitud inválida: formato o caracteres no permitidos.' });
  }
  next();
});

// Helpers de validación estricta de tipos
const MES_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const TIPOS_VALIDOS = ['ingreso', 'gasto'];
const VALID_TEXT_REGEX = /^[a-zA-Z0-9\s.,\-ñÑáéíóúÁÉÍÓÚüÜ]+$/;
const MONTO_MAXIMO = 999999999999;
const DEFAULT_CATEGORIES = {
  ingreso: ['Sueldo', 'Otros'],
  gasto: ['Servicios Básicos', 'Varios']
};

function esTextoNoVacio(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function esFechaValida(val) {
  if (val === undefined) return true;
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const d = new Date(val);
  return !Number.isNaN(d.getTime());
}

/**
 * Siembra categorías por defecto de forma atómica (upsert) cuando un usuario
 * no tiene ninguna categoría de ingresos o gastos, evitando duplicados por race condition.
 */
async function asegurarCategoriasPorDefecto(usuarioId) {
  for (const tipo of TIPOS_VALIDOS) {
    const count = await Categoria.countDocuments({ usuarioId, tipo });
    if (count === 0) {
      await Promise.all(
        DEFAULT_CATEGORIES[tipo].map((nombre) =>
          Categoria.updateOne(
            { usuarioId, tipo, nombre },
            { $setOnInsert: { usuarioId, tipo, nombre } },
            { upsert: true }
          )
        )
      );
    }
  }
}

function esObjectIdValido(id) {
  return typeof id === 'string' && mongoose.Types.ObjectId.isValid(id);
}

function validarPasswordPolitica(password) {
  if (typeof password !== 'string') {
    return 'Formato de contraseña inválido.';
  }
  if (password.length < 8) {
    return 'La contraseña debe tener al menos 8 caracteres.';
  }
  if (password.length > 72 || Buffer.byteLength(password, 'utf8') > 72) {
    return 'La contraseña no puede exceder los 72 caracteres.';
  }
  return null;
}

function serializarUsuarioPublico(usuario) {
  return {
    id: usuario._id,
    nombre: usuario.nombre,
    email: usuario.email,
    rol: tieneRolAdmin(usuario) ? 'admin' : 'user',
    activo: usuario.activo !== false,
    debeCambiarPassword: Boolean(usuario.debeCambiarPassword),
    fotoPerfil: usuario.fotoPerfil || '',
    createdAt: usuario.createdAt || null
  };
}

// Helpers para devolver errores seguros al cliente sin filtrar detalles internos de BD/servidor
function manejarErrorServidor(res, error, contexto) {
  console.error(`[Error ${contexto}]`, error.message);
  return res.status(500).json({ error: 'Error interno del servidor. Intenta nuevamente más tarde.' });
}

function manejarErrorSolicitud(res, error, contexto) {
  if (error && error.name === 'ValidationError' && error.errors) {
    const mensajes = Object.values(error.errors).map(e => e.message).join('. ');
    return res.status(400).json({ error: mensajes || 'Datos inválidos.' });
  }
  if (error && error.code === 11000) {
    return res.status(400).json({ error: 'El registro ya existe.' });
  }
  console.error(`[Error ${contexto}]`, error.message);
  return res.status(400).json({ error: 'No se pudo procesar la solicitud.' });
}

// Servir únicamente el frontend estático desde /public (sin exponer archivos del backend)
app.use(express.static(path.join(__dirname, 'public')));

// Endurecimiento global de filtros en Mongoose contra NoSQL Injection
mongoose.set('sanitizeFilter', true);
mongoose.set('strictQuery', true);

// Conexión a MongoDB Atlas
mongoose.connect(process.env.MONGO_URI)
  .then(async () => {
    console.log('✅ Conectado exitosamente a MongoDB Atlas');
    try {
      // Obtener todos los IDs de usuarios registrados válidos
      const usuariosValidos = await Usuario.find().select('_id');
      const idsValidos = usuariosValidos.map(u => u._id);

      // Eliminar registros huérfanos (sin usuarioId o cuyo usuario ya no existe)
      const filtroHuerfanos = { usuarioId: mongoose.trusted({ $nin: idsValidos }) };
      const txDel  = await Transaccion.deleteMany(filtroHuerfanos);
      const catDel = await Categoria.deleteMany(filtroHuerfanos);
      const salDel = await SaldoInicial.deleteMany(filtroHuerfanos);
      const total  = txDel.deletedCount + catDel.deletedCount + salDel.deletedCount;
      if (total > 0) {
        console.log(`🧹 Limpieza automática: ${total} registro(s) huérfano(s) eliminados de MongoDB`);
      }

      // Asegurar que el usuario admin tenga rol 'admin' (si ADMIN_EMAIL está configurado)
      if (ADMIN_EMAIL) {
        const adminUser = await Usuario.findOne({ email: ADMIN_EMAIL });
        if (adminUser && adminUser.rol !== 'admin') {
          adminUser.rol = 'admin';
          await adminUser.save({ validateModifiedOnly: true });
          console.log('👑 Rol Admin sincronizado desde variable de entorno');
        }
      }

      // Deduplicación segura previa a los índices compuestos únicos (idempotente)
      const dupCats = await Categoria.aggregate([
        { $sort: { updatedAt: -1, _id: -1 } },
        { $group: { _id: { u: '$usuarioId', t: '$tipo', n: '$nombre' }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } }
      ]);
      for (const grp of dupCats) {
        await Categoria.deleteMany({ _id: mongoose.trusted({ $in: grp.ids.slice(1) }) });
      }

      const dupSaldos = await SaldoInicial.aggregate([
        { $sort: { updatedAt: -1, _id: -1 } },
        { $group: { _id: { u: '$usuarioId', m: '$mes' }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } }
      ]);
      for (const grp of dupSaldos) {
        await SaldoInicial.deleteMany({ _id: mongoose.trusted({ $in: grp.ids.slice(1) }) });
      }

      await Promise.all([
        Categoria.createIndexes(),
        SaldoInicial.createIndexes(),
        Transaccion.createIndexes()
      ]);
    } catch (e) {
      console.warn('⚠️ Error en inicialización DB:', e.message);
    }
  })
  .catch((error) => console.error('❌ Error de conexión a MongoDB:', error));

// Generar token JWT con versión de token (tv) y scope
function generarToken(usuario, opciones = {}) {
  const esAdmin = tieneRolAdmin(usuario);
  const scope = opciones.scope === 'force_password_change' ? 'force_password_change' : 'full';
  const expiresIn = scope === 'force_password_change' ? '15m' : '7d';
  const tv = typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0;
  return jwt.sign(
    {
      id: usuario._id.toString(),
      email: usuario.email,
      nombre: usuario.nombre,
      rol: esAdmin ? 'admin' : 'user',
      tv,
      scope
    },
    JWT_SECRET,
    { expiresIn }
  );
}

// Middleware para verificar rol de Administrador
async function esAdmin(req, res, next) {
  try {
    const usuario = req.usuario || await Usuario.findById(req.usuarioId).select('-password');
    if (!usuario) return res.status(404).json({ error: 'Usuario no encontrado' });
    if (tieneRolAdmin(usuario)) {
      req.usuario = usuario;
      return next();
    }
    return res.status(403).json({ error: 'Acceso denegado. Se requieren permisos de administrador.' });
  } catch (err) {
    return manejarErrorServidor(res, err, 'esAdmin');
  }
}

// ============================================================
// AUTENTICACIÓN
// ============================================================

// POST /api/auth/registro — crear cuenta
app.post('/api/auth/registro', registroLimiter, async (req, res) => {
  try {
    const { nombre, email, password } = req.body || {};

    if (typeof nombre !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Formato de datos inválido' });
    }

    const nombreClean = nombre.trim();
    const emailClean  = email.toLowerCase().trim();

    if (!nombreClean || !emailClean || !password) {
      return res.status(400).json({ error: 'Todos los campos son obligatorios' });
    }

    if (nombreClean.length < 2 || nombreClean.length > 50 || !NOMBRE_REGEX.test(nombreClean)) {
      return res.status(400).json({ error: 'El nombre debe tener entre 2 y 50 caracteres válidos' });
    }

    if (emailClean.length > 254 || !EMAIL_REGEX.test(emailClean)) {
      return res.status(400).json({ error: 'Ingresa un correo electrónico válido' });
    }

    const errorPassword = validarPasswordPolitica(password);
    if (errorPassword) {
      return res.status(400).json({ error: errorPassword });
    }

    const existe = await Usuario.findOne({ email: emailClean });
    if (existe) {
      return res.status(400).json({ error: 'Este email ya está registrado' });
    }

    const rol = ADMIN_EMAIL && emailClean === ADMIN_EMAIL ? 'admin' : 'user';
    const usuario = new Usuario({
      nombre: nombreClean,
      email: emailClean,
      password,
      rol,
      activo: true,
      tokenVersion: 0,
      debeCambiarPassword: false
    });
    await usuario.save();
    await asegurarCategoriasPorDefecto(usuario._id);

    const token = generarToken(usuario, { scope: 'full' });
    res.status(201).json({
      mensaje: 'Cuenta creada exitosamente',
      token,
      usuario: serializarUsuarioPublico(usuario)
    });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'POST /api/auth/registro');
  }
});

// POST /api/auth/login — iniciar sesión
app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Formato de credenciales inválido' });
    }

    const emailClean = email.toLowerCase().trim();
    if (!emailClean || !password) {
      return res.status(400).json({ error: 'Email y contraseña son obligatorios' });
    }

    if (emailClean.length > 254 || Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    const usuario = await Usuario.findOne({ email: emailClean });
    if (!usuario) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    const passwordValida = await usuario.compararPassword(password);
    if (!passwordValida) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    // Verificar cuenta activa solo después de validar credenciales (evita enumeración)
    if (usuario.activo === false) {
      return res.status(403).json({
        error: 'Esta cuenta se encuentra desactivada. Contacta al administrador.',
        code: 'ACCOUNT_DISABLED'
      });
    }

    // Si es el admin y su rol aún no es admin en la BD, actualizarlo
    if (ADMIN_EMAIL && emailClean === ADMIN_EMAIL && usuario.rol !== 'admin') {
      usuario.rol = 'admin';
      await usuario.save({ validateModifiedOnly: true });
    }

    const scope = usuario.debeCambiarPassword ? 'force_password_change' : 'full';
    const token = generarToken(usuario, { scope });
    res.json({
      mensaje: 'Inicio de sesión exitoso',
      token,
      usuario: serializarUsuarioPublico(usuario)
    });
  } catch (error) {
    manejarErrorServidor(res, error, 'POST /api/auth/login');
  }
});

// GET /api/auth/me — obtener datos del usuario actual
app.get('/api/auth/me', auth, async (req, res) => {
  try {
    const usuario = req.usuario || await Usuario.findById(req.usuarioId).select('-password');
    if (!usuario) return res.status(404).json({ error: 'Usuario no encontrado' });
    res.json({
      ...usuario.toObject(),
      rol: tieneRolAdmin(usuario) ? 'admin' : 'user',
      activo: usuario.activo !== false,
      debeCambiarPassword: Boolean(usuario.debeCambiarPassword),
      fotoPerfil: usuario.fotoPerfil || ''
    });
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/auth/me');
  }
});

// PUT /api/auth/mi-password — cambiar la contraseña propia (invalida sesiones anteriores)
app.put('/api/auth/mi-password', auth, passwordChangeLimiter, async (req, res) => {
  try {
    const { passwordActual, nuevaPassword } = req.body || {};

    if (typeof passwordActual !== 'string' || typeof nuevaPassword !== 'string') {
      return res.status(400).json({ error: 'Formato de datos inválido.' });
    }

    if (!passwordActual || Buffer.byteLength(passwordActual, 'utf8') > 72) {
      return res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
    }

    const errorNueva = validarPasswordPolitica(nuevaPassword);
    if (errorNueva) {
      return res.status(400).json({ error: errorNueva });
    }

    const usuario = await Usuario.findById(req.usuarioId);
    if (!usuario) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    if (usuario.activo === false) {
      return res.status(401).json({ error: 'Esta cuenta ha sido desactivada.', code: 'ACCOUNT_DISABLED' });
    }

    const actualValida = await usuario.compararPassword(passwordActual);
    if (!actualValida) {
      return res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
    }

    if (nuevaPassword === passwordActual) {
      return res.status(400).json({ error: 'La nueva contraseña debe ser distinta a la contraseña actual.' });
    }

    usuario.password = nuevaPassword;
    usuario.debeCambiarPassword = false;
    usuario.tokenVersion = (typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0) + 1;
    await usuario.save({ validateModifiedOnly: true });

    const token = generarToken(usuario, { scope: 'full' });
    res.json({
      mensaje: 'Contraseña actualizada correctamente.',
      token,
      usuario: serializarUsuarioPublico(usuario)
    });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/auth/mi-password');
  }
});

// PUT /api/auth/mi-perfil — actualizar nombre y/o foto de perfil propia
app.put('/api/auth/mi-perfil', auth, async (req, res) => {
  try {
    const { nombre, fotoPerfil } = req.body || {};

    if (nombre === undefined && fotoPerfil === undefined) {
      return res.status(400).json({ error: 'Debes indicar al menos un campo a actualizar (nombre o foto).' });
    }

    const usuario = await Usuario.findById(req.usuarioId);
    if (!usuario) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    if (nombre !== undefined) {
      if (typeof nombre !== 'string') {
        return res.status(400).json({ error: 'Formato de nombre inválido.' });
      }
      const nombreClean = nombre.trim();
      if (nombreClean.length < 2 || nombreClean.length > 50 || !NOMBRE_REGEX.test(nombreClean)) {
        return res.status(400).json({ error: 'El nombre debe tener entre 2 y 50 caracteres válidos.' });
      }
      usuario.nombre = nombreClean;
    }

    if (fotoPerfil !== undefined) {
      if (typeof fotoPerfil !== 'string') {
        return res.status(400).json({ error: 'Formato de foto de perfil inválido.' });
      }
      if (fotoPerfil !== '') {
        if (fotoPerfil.length > FOTO_PERFIL_MAX_CHARS) {
          return res.status(400).json({ error: 'La imagen es demasiado pesada. Intenta con otra fotografía.' });
        }
        if (!FOTO_PERFIL_REGEX.test(fotoPerfil)) {
          return res.status(400).json({ error: 'Solo se permiten imágenes JPG, PNG o WebP válidas.' });
        }
      }
      usuario.fotoPerfil = fotoPerfil;
    }

    await usuario.save({ validateModifiedOnly: true });

    res.json({
      mensaje: 'Perfil actualizado correctamente.',
      usuario: serializarUsuarioPublico(usuario)
    });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/auth/mi-perfil');
  }
});

// POST /api/auth/cerrar-otras-sesiones — revoca tokens anteriores y emite uno nuevo para este dispositivo
app.post('/api/auth/cerrar-otras-sesiones', auth, passwordChangeLimiter, async (req, res) => {
  try {
    const usuario = await Usuario.findById(req.usuarioId);
    if (!usuario) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    usuario.tokenVersion = (typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0) + 1;
    await usuario.save({ validateModifiedOnly: true });

    const token = generarToken(usuario, { scope: 'full' });
    res.json({
      mensaje: 'Todas las demás sesiones activas han sido cerradas.',
      token,
      usuario: serializarUsuarioPublico(usuario)
    });
  } catch (error) {
    manejarErrorServidor(res, error, 'POST /api/auth/cerrar-otras-sesiones');
  }
});

// ============================================================
// RECUPERACIÓN DE CONTRASEÑA EN 3 PASOS (Código OTP de 6 dígitos vía Brevo)
// ============================================================

const CODIGO_OTP_REGEX  = /^\d{6}$/;
const RESET_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutos
const RESET_COOLDOWN_MS = 60 * 1000;      // 60 segundos entre envíos por correo
const RESET_MAX_ATTEMPTS = 5;

const MENSAJE_SOLICITUD_NEUTRO =
  'Si el correo está registrado y activo, te enviamos un código de 6 dígitos. Revisa tu bandeja de entrada o carpeta de spam.';

// Paso 1: POST /api/auth/recuperar-password/solicitar — envía código OTP de 6 dígitos por correo
app.post('/api/auth/recuperar-password/solicitar', recoveryRequestLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string') {
      return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
    }

    const emailClean = email.toLowerCase().trim();
    if (!emailClean || emailClean.length > 254 || !EMAIL_REGEX.test(emailClean)) {
      return res.status(400).json({ error: 'Por favor escribe un correo electrónico completo y válido.' });
    }

    const usuario = await Usuario.findOne({ email: emailClean });

    // Respuesta neutra para cuentas inexistentes o desactivadas (evita enumeración de usuarios)
    if (!usuario || usuario.activo === false) {
      await bcrypt.compare('000000', DUMMY_PASSWORD_HASH);
      return res.json({ mensaje: MENSAJE_SOLICITUD_NEUTRO });
    }

    // Respetar cooldown de 60 segundos por correo para evitar spam
    if (usuario.ultimaRecuperacionAt && (Date.now() - usuario.ultimaRecuperacionAt.getTime()) < RESET_COOLDOWN_MS) {
      return res.json({ mensaje: MENSAJE_SOLICITUD_NEUTRO });
    }

    const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codigoHash = await bcrypt.hash(codigo, 10);

    usuario.resetCodeHash = codigoHash;
    usuario.resetCodeExpires = new Date(Date.now() + RESET_CODE_TTL_MS);
    usuario.resetCodeAttempts = 0;
    usuario.ultimaRecuperacionAt = new Date();
    await usuario.save({ validateModifiedOnly: true });

    try {
      await enviarCodigoRecuperacion({
        toEmail: usuario.email,
        toName: usuario.nombre,
        codigo
      });
    } catch (mailErr) {
      console.error('[Mailer Error]', mailErr.message);
      usuario.resetCodeHash = null;
      usuario.resetCodeExpires = null;
      usuario.ultimaRecuperacionAt = null;
      await usuario.save({ validateModifiedOnly: true });
      return res.status(503).json({
        error: 'No se pudo enviar el correo en este momento. Intenta nuevamente más tarde.'
      });
    }

    return res.json({ mensaje: MENSAJE_SOLICITUD_NEUTRO });
  } catch (error) {
    return manejarErrorServidor(res, error, 'POST /api/auth/recuperar-password/solicitar');
  }
});

// Paso 2: POST /api/auth/recuperar-password/verificar — valida los 6 dígitos y entrega resetToken de un solo uso
app.post('/api/auth/recuperar-password/verificar', recoveryVerifyLimiter, async (req, res) => {
  try {
    const { email, codigo } = req.body || {};
    if (typeof email !== 'string' || typeof codigo !== 'string') {
      return res.status(400).json({ error: 'Formato de datos inválido.' });
    }

    const emailClean  = email.toLowerCase().trim();
    const codigoClean = codigo.trim();

    if (!emailClean || emailClean.length > 254 || !EMAIL_REGEX.test(emailClean)) {
      return res.status(400).json({ error: 'Correo electrónico inválido.' });
    }

    if (!CODIGO_OTP_REGEX.test(codigoClean)) {
      return res.status(400).json({ error: 'El código debe contener exactamente 6 dígitos numéricos.' });
    }

    const usuario = await Usuario.findOne({ email: emailClean });

    const sinCodigoValido =
      !usuario ||
      usuario.activo === false ||
      !usuario.resetCodeHash ||
      !usuario.resetCodeExpires ||
      usuario.resetCodeExpires.getTime() <= Date.now() ||
      (usuario.resetCodeAttempts || 0) >= RESET_MAX_ATTEMPTS;

    if (sinCodigoValido) {
      await bcrypt.compare(codigoClean, DUMMY_PASSWORD_HASH);
      return res.status(400).json({
        error: 'Código inválido o expirado. Verifica los 6 dígitos o solicita uno nuevo.'
      });
    }

    const coincide = await bcrypt.compare(codigoClean, usuario.resetCodeHash);
    if (!coincide) {
      usuario.resetCodeAttempts = (usuario.resetCodeAttempts || 0) + 1;
      const agotado = usuario.resetCodeAttempts >= RESET_MAX_ATTEMPTS;
      if (agotado) {
        usuario.resetCodeHash = null;
        usuario.resetCodeExpires = null;
      }
      await usuario.save({ validateModifiedOnly: true });
      return res.status(400).json({
        error: agotado
          ? 'Superaste el máximo de intentos. Solicita un nuevo código de verificación.'
          : 'Código incorrecto. Verifica los 6 dígitos enviados a tu correo.'
      });
    }

    // Código validado: invalidarlo de inmediato (un solo uso) y emitir token temporal exclusivo de restablecimiento
    usuario.resetCodeHash = null;
    usuario.resetCodeExpires = null;
    usuario.resetCodeAttempts = 0;
    await usuario.save({ validateModifiedOnly: true });

    const tv = typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0;
    const resetToken = jwt.sign(
      {
        id: usuario._id.toString(),
        tv,
        scope: 'password_reset_verified',
        purpose: 'password_reset'
      },
      JWT_SECRET,
      { expiresIn: '10m' }
    );

    return res.json({
      mensaje: 'Código verificado correctamente.',
      resetToken
    });
  } catch (error) {
    return manejarErrorServidor(res, error, 'POST /api/auth/recuperar-password/verificar');
  }
});

// Paso 3: POST /api/auth/recuperar-password/restablecer — guarda la nueva contraseña e invalida sesiones previas
app.post('/api/auth/recuperar-password/restablecer', recoveryVerifyLimiter, async (req, res) => {
  try {
    const { resetToken, nuevaPassword } = req.body || {};
    if (typeof resetToken !== 'string' || !resetToken.trim()) {
      return res.status(400).json({ error: 'Token de recuperación faltante o inválido.' });
    }

    const errorPassword = validarPasswordPolitica(nuevaPassword);
    if (errorPassword) {
      return res.status(400).json({ error: errorPassword });
    }

    let decoded;
    try {
      decoded = jwt.verify(resetToken, JWT_SECRET);
    } catch (err) {
      return res.status(401).json({
        error: 'El tiempo para cambiar la contraseña expiró. Solicita un nuevo código.'
      });
    }

    if (
      !decoded ||
      decoded.scope !== 'password_reset_verified' ||
      decoded.purpose !== 'password_reset' ||
      typeof decoded.id !== 'string' ||
      !esObjectIdValido(decoded.id)
    ) {
      return res.status(401).json({ error: 'Token de recuperación inválido.' });
    }

    const usuario = await Usuario.findById(decoded.id);
    if (!usuario || usuario.activo === false) {
      return res.status(401).json({ error: 'La cuenta no está disponible para restablecer la contraseña.' });
    }

    const usuarioTv = typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0;
    if (typeof decoded.tv !== 'number' || decoded.tv !== usuarioTv) {
      return res.status(401).json({ error: 'Este enlace de recuperación ya fue utilizado. Inicia sesión o solicita uno nuevo.' });
    }

    usuario.password = nuevaPassword;
    usuario.debeCambiarPassword = false;
    usuario.resetCodeHash = null;
    usuario.resetCodeExpires = null;
    usuario.resetCodeAttempts = 0;
    usuario.tokenVersion = usuarioTv + 1;
    await usuario.save({ validateModifiedOnly: true });

    return res.json({
      mensaje: 'Contraseña cambiada con éxito, vuelva a iniciar sesión.'
    });
  } catch (error) {
    return manejarErrorSolicitud(res, error, 'POST /api/auth/recuperar-password/restablecer');
  }
});

// ============================================================
// PANEL DE ADMINISTRACIÓN (Solo Admin)
// ============================================================

// GET /api/admin/usuarios — listar todos los usuarios con estado y conteo de datos
app.get('/api/admin/usuarios', auth, esAdmin, async (req, res) => {
  try {
    const usuarios = await Usuario.find().select('-password').sort({ createdAt: -1 });

    // Para cada usuario, contar sus transacciones y categorías
    const listaConEstadisticas = await Promise.all(
      usuarios.map(async (u) => {
        const txCount  = await Transaccion.countDocuments({ usuarioId: u._id });
        const catCount = await Categoria.countDocuments({ usuarioId: u._id });
        return {
          _id: u._id,
          nombre: u.nombre,
          email: u.email,
          rol: tieneRolAdmin(u) ? 'admin' : 'user',
          activo: u.activo !== false,
          debeCambiarPassword: Boolean(u.debeCambiarPassword),
          fotoPerfil: u.fotoPerfil || '',
          createdAt: u.createdAt,
          txCount,
          catCount
        };
      })
    );

    res.json(listaConEstadisticas);
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/admin/usuarios');
  }
});

// PUT /api/admin/usuarios/:id — editar correo y/o nombre de un usuario
app.put('/api/admin/usuarios/:id', auth, esAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!esObjectIdValido(targetId)) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    const { nombre, email } = req.body || {};
    if (nombre === undefined && email === undefined) {
      return res.status(400).json({ error: 'Debes indicar al menos un campo a actualizar (nombre o email).' });
    }

    const usuarioTarget = await Usuario.findById(targetId);
    if (!usuarioTarget) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const esMismoUsuario = usuarioTarget._id.toString() === req.usuarioId;
    if (!esMismoUsuario && tieneRolAdmin(usuarioTarget)) {
      return res.status(403).json({ error: 'No puedes modificar la cuenta de otro administrador.' });
    }

    if (nombre !== undefined) {
      if (typeof nombre !== 'string') {
        return res.status(400).json({ error: 'Formato de nombre inválido.' });
      }
      const nombreClean = nombre.trim();
      if (nombreClean.length < 2 || nombreClean.length > 50 || !NOMBRE_REGEX.test(nombreClean)) {
        return res.status(400).json({ error: 'El nombre debe tener entre 2 y 50 caracteres válidos.' });
      }
      usuarioTarget.nombre = nombreClean;
    }

    let emailCambio = false;
    if (email !== undefined) {
      if (typeof email !== 'string') {
        return res.status(400).json({ error: 'Formato de correo inválido.' });
      }
      const emailClean = email.toLowerCase().trim();
      if (!emailClean || emailClean.length > 254 || !EMAIL_REGEX.test(emailClean)) {
        return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
      }
      if (ADMIN_EMAIL && emailClean === ADMIN_EMAIL && !esMismoUsuario) {
        return res.status(400).json({ error: 'Ese correo está reservado para la administración del sistema.' });
      }
      const duplicado = await Usuario.findOne({
        email: emailClean,
        _id: mongoose.trusted({ $ne: usuarioTarget._id })
      });
      if (duplicado) {
        return res.status(400).json({ error: 'Este correo electrónico ya está registrado por otra cuenta.' });
      }
      if (emailClean !== usuarioTarget.email) {
        usuarioTarget.email = emailClean;
        emailCambio = true;
      }
    }

    if (emailCambio) {
      usuarioTarget.tokenVersion = (typeof usuarioTarget.tokenVersion === 'number' ? usuarioTarget.tokenVersion : 0) + 1;
    }

    await usuarioTarget.save({ validateModifiedOnly: true });

    const respuesta = {
      mensaje: 'Datos del usuario actualizados correctamente.',
      usuario: {
        _id: usuarioTarget._id,
        nombre: usuarioTarget.nombre,
        email: usuarioTarget.email,
        rol: tieneRolAdmin(usuarioTarget) ? 'admin' : 'user',
        activo: usuarioTarget.activo !== false,
        debeCambiarPassword: Boolean(usuarioTarget.debeCambiarPassword)
      }
    };
    if (esMismoUsuario) {
      respuesta.token = generarToken(usuarioTarget, { scope: 'full' });
    }

    res.json(respuesta);
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/admin/usuarios/:id');
  }
});

// PUT /api/admin/usuarios/:id/password — cambiar contraseña de un usuario (o propia verificando la actual)
app.put('/api/admin/usuarios/:id/password', auth, esAdmin, passwordChangeLimiter, async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!esObjectIdValido(targetId)) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    const { nuevaPassword, forzarCambio, passwordActual } = req.body || {};

    const errorNueva = validarPasswordPolitica(nuevaPassword);
    if (errorNueva) {
      return res.status(400).json({ error: errorNueva });
    }

    if (forzarCambio !== undefined && typeof forzarCambio !== 'boolean') {
      return res.status(400).json({ error: 'El parámetro forzarCambio debe ser booleano.' });
    }

    const usuarioTarget = await Usuario.findById(targetId);
    if (!usuarioTarget) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const esMismoUsuario = usuarioTarget._id.toString() === req.usuarioId;
    if (!esMismoUsuario && tieneRolAdmin(usuarioTarget)) {
      return res.status(403).json({ error: 'No puedes cambiar la contraseña de otro administrador.' });
    }

    if (esMismoUsuario) {
      if (typeof passwordActual !== 'string' || !passwordActual || Buffer.byteLength(passwordActual, 'utf8') > 72) {
        return res.status(401).json({ error: 'Debes ingresar tu contraseña actual correctamente.' });
      }
      const actualValida = await usuarioTarget.compararPassword(passwordActual);
      if (!actualValida) {
        return res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
      }
      if (nuevaPassword === passwordActual) {
        return res.status(400).json({ error: 'La nueva contraseña debe ser distinta a la actual.' });
      }
    }

    usuarioTarget.password = nuevaPassword;
    usuarioTarget.debeCambiarPassword = esMismoUsuario ? false : Boolean(forzarCambio);
    usuarioTarget.tokenVersion = (typeof usuarioTarget.tokenVersion === 'number' ? usuarioTarget.tokenVersion : 0) + 1;
    await usuarioTarget.save({ validateModifiedOnly: true });

    const respuesta = {
      mensaje: esMismoUsuario
        ? 'Tu contraseña ha sido actualizada correctamente.'
        : `Contraseña actualizada para ${usuarioTarget.email}. Sus sesiones anteriores fueron cerradas.`,
      usuario: {
        _id: usuarioTarget._id,
        email: usuarioTarget.email,
        debeCambiarPassword: Boolean(usuarioTarget.debeCambiarPassword)
      }
    };
    if (esMismoUsuario) {
      respuesta.token = generarToken(usuarioTarget, { scope: 'full' });
    }

    res.json(respuesta);
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/admin/usuarios/:id/password');
  }
});

// PATCH /api/admin/usuarios/:id/estado — activar o desactivar cuenta de usuario
app.patch('/api/admin/usuarios/:id/estado', auth, esAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!esObjectIdValido(targetId)) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    const { activo } = req.body || {};
    if (typeof activo !== 'boolean') {
      return res.status(400).json({ error: 'El campo activo debe ser booleano (true o false).' });
    }

    if (targetId === req.usuarioId.toString()) {
      return res.status(400).json({ error: 'No puedes desactivar tu propia cuenta de administrador.' });
    }

    const usuarioTarget = await Usuario.findById(targetId);
    if (!usuarioTarget) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    if (tieneRolAdmin(usuarioTarget)) {
      return res.status(400).json({ error: 'No se puede desactivar una cuenta de administrador.' });
    }

    usuarioTarget.activo = activo;
    if (!activo) {
      usuarioTarget.tokenVersion = (typeof usuarioTarget.tokenVersion === 'number' ? usuarioTarget.tokenVersion : 0) + 1;
    }
    await usuarioTarget.save({ validateModifiedOnly: true });

    res.json({
      mensaje: activo
        ? `Cuenta de ${usuarioTarget.email} activada correctamente.`
        : `Cuenta de ${usuarioTarget.email} desactivada. Su acceso fue revocado de inmediato.`,
      usuario: {
        _id: usuarioTarget._id,
        nombre: usuarioTarget.nombre,
        email: usuarioTarget.email,
        activo: usuarioTarget.activo
      }
    });
  } catch (error) {
    manejarErrorServidor(res, error, 'PATCH /api/admin/usuarios/:id/estado');
  }
});

// DELETE /api/admin/usuarios/:id — eliminar usuario y todos sus datos asociados
app.delete('/api/admin/usuarios/:id', auth, esAdmin, async (req, res) => {
  try {
    const userIdToDelete = req.params.id;
    if (!esObjectIdValido(userIdToDelete)) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    // Prevenir que el admin se elimine a sí mismo
    if (userIdToDelete === req.usuarioId.toString()) {
      return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta de administrador.' });
    }

    const usuarioTarget = await Usuario.findById(userIdToDelete);
    if (!usuarioTarget) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    if (tieneRolAdmin(usuarioTarget)) {
      return res.status(400).json({ error: 'No se puede eliminar una cuenta de administrador.' });
    }

    // Eliminar usuario y todo su contenido asociado en cascada
    await Transaccion.deleteMany({ usuarioId: userIdToDelete });
    await Categoria.deleteMany({ usuarioId: userIdToDelete });
    await SaldoInicial.deleteMany({ usuarioId: userIdToDelete });
    await Usuario.findByIdAndDelete(userIdToDelete);

    res.json({ mensaje: `Usuario ${usuarioTarget.email} y todos sus datos fueron eliminados correctamente.` });
  } catch (error) {
    manejarErrorServidor(res, error, 'DELETE /api/admin/usuarios/:id');
  }
});

// Ruta de prueba de la API
app.get('/api', (req, res) => {
  res.json({ status: 'ok', mensaje: 'API de Billetera Personal — funcionando correctamente' });
});

// ============================================================
// TRANSACCIONES (protegidas)
// ============================================================

app.get('/api/transacciones', auth, async (req, res) => {
  try {
    const transacciones = await Transaccion.find({ usuarioId: req.usuarioId }).sort({ fecha: -1 });
    res.json(transacciones);
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/transacciones');
  }
});

app.post('/api/transacciones', auth, async (req, res) => {
  try {
    const { tipo, categoria, monto, descripcion, mes, fecha } = req.body || {};

    if (
      typeof tipo !== 'string' || !TIPOS_VALIDOS.includes(tipo) ||
      !esTextoNoVacio(categoria) ||
      typeof monto !== 'number' || !Number.isFinite(monto) || monto <= 0 || monto > MONTO_MAXIMO ||
      (descripcion !== undefined && typeof descripcion !== 'string') ||
      typeof mes !== 'string' || !MES_REGEX.test(mes) ||
      !esFechaValida(fecha)
    ) {
      return res.status(400).json({ error: 'Datos de transacción inválidos' });
    }

    const categoriaClean = categoria.trim();
    const descripcionClean = descripcion ? descripcion.trim() : '';

    if (categoriaClean.length > 60 || !VALID_TEXT_REGEX.test(categoriaClean)) {
      return res.status(400).json({ error: 'La categoría contiene caracteres no permitidos o excede el límite.' });
    }

    if (descripcionClean.length > 200 || (descripcionClean && !VALID_TEXT_REGEX.test(descripcionClean))) {
      return res.status(400).json({ error: 'La descripción contiene caracteres no permitidos o excede el límite.' });
    }

    const nueva = new Transaccion({
      usuarioId: req.usuarioId,
      tipo,
      categoria: categoriaClean,
      monto,
      descripcion: descripcionClean,
      mes,
      fecha: fecha !== undefined ? new Date(fecha) : undefined
    });
    await nueva.save();
    res.status(201).json({ mensaje: 'Transacción guardada', transaccion: nueva });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'POST /api/transacciones');
  }
});

app.delete('/api/transacciones/mes/:mes/tipo/:tipo', auth, async (req, res) => {
  try {
    const { mes, tipo } = req.params;
    if (!MES_REGEX.test(mes) || !TIPOS_VALIDOS.includes(tipo)) {
      return res.status(400).json({ error: 'Parámetros de mes o tipo inválidos' });
    }
    const result = await Transaccion.deleteMany({
      usuarioId: req.usuarioId,
      mes,
      tipo
    });
    res.json({ mensaje: result.deletedCount + ' transacción(es) eliminada(s)' });
  } catch (error) {
    manejarErrorServidor(res, error, 'DELETE /api/transacciones/mes');
  }
});

app.delete('/api/transacciones/:id', auth, async (req, res) => {
  try {
    if (!esObjectIdValido(req.params.id)) {
      return res.status(400).json({ error: 'ID de transacción inválido' });
    }
    const result = await Transaccion.findOneAndDelete({ _id: req.params.id, usuarioId: req.usuarioId });
    if (!result) return res.status(404).json({ error: 'Transacción no encontrada' });
    res.json({ mensaje: 'Transacción eliminada' });
  } catch (error) {
    manejarErrorServidor(res, error, 'DELETE /api/transacciones/:id');
  }
});

// ============================================================
// CATEGORÍAS (protegidas)
// ============================================================

app.get('/api/categorias', auth, async (req, res) => {
  try {
    await asegurarCategoriasPorDefecto(req.usuarioId);
    const categorias = await Categoria.find({ usuarioId: req.usuarioId }).sort({ tipo: 1, nombre: 1 });
    res.json(categorias);
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/categorias');
  }
});

app.post('/api/categorias', auth, async (req, res) => {
  try {
    const { nombre, tipo } = req.body || {};
    if (!esTextoNoVacio(nombre) || typeof tipo !== 'string' || !TIPOS_VALIDOS.includes(tipo)) {
      return res.status(400).json({ error: 'Nombre y tipo válido son obligatorios' });
    }
    const nombreClean = nombre.trim();
    if (nombreClean.length > 60 || !VALID_TEXT_REGEX.test(nombreClean)) {
      return res.status(400).json({ error: 'El nombre de la categoría contiene caracteres no permitidos.' });
    }
    const existe = await Categoria.findOne({ usuarioId: req.usuarioId, tipo, nombre: nombreClean });
    if (existe) {
      return res.status(400).json({ error: 'Esa categoría ya existe.' });
    }
    const nueva = new Categoria({ usuarioId: req.usuarioId, nombre: nombreClean, tipo });
    await nueva.save();
    res.status(201).json({ mensaje: 'Categoría agregada', categoria: nueva });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(400).json({ error: 'Esa categoría ya existe.' });
    }
    manejarErrorSolicitud(res, error, 'POST /api/categorias');
  }
});

app.put('/api/categorias/:id', auth, async (req, res) => {
  try {
    if (!esObjectIdValido(req.params.id)) {
      return res.status(400).json({ error: 'ID de categoría inválido' });
    }
    const { nombre } = req.body || {};
    if (!esTextoNoVacio(nombre)) {
      return res.status(400).json({ error: 'El nombre de la categoría debe ser un texto válido' });
    }
    const nombreClean = nombre.trim();
    if (nombreClean.length > 60 || !VALID_TEXT_REGEX.test(nombreClean)) {
      return res.status(400).json({ error: 'El nombre de la categoría contiene caracteres no permitidos.' });
    }

    const actual = await Categoria.findOne({ _id: req.params.id, usuarioId: req.usuarioId });
    if (!actual) return res.status(404).json({ error: 'Categoría no encontrada' });

    const nombreAnterior = actual.nombre;
    if (nombreAnterior !== nombreClean) {
      const duplicada = await Categoria.findOne({
        usuarioId: req.usuarioId,
        tipo: actual.tipo,
        nombre: nombreClean,
        _id: mongoose.trusted({ $ne: actual._id })
      });
      if (duplicada) {
        return res.status(400).json({ error: 'Ya existe otra categoría con ese nombre.' });
      }
      actual.nombre = nombreClean;
      await actual.save();

      // Propagar el nuevo nombre a todas las transacciones existentes en MongoDB
      await Transaccion.updateMany(
        { usuarioId: req.usuarioId, tipo: actual.tipo, categoria: nombreAnterior },
        { $set: { categoria: nombreClean } }
      );
    }

    res.json({ mensaje: 'Categoría actualizada', categoria: actual });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(400).json({ error: 'Ya existe otra categoría con ese nombre.' });
    }
    manejarErrorSolicitud(res, error, 'PUT /api/categorias/:id');
  }
});

app.delete('/api/categorias/:id', auth, async (req, res) => {
  try {
    if (!esObjectIdValido(req.params.id)) {
      return res.status(400).json({ error: 'ID de categoría inválido' });
    }
    const target = await Categoria.findOne({ _id: req.params.id, usuarioId: req.usuarioId });
    if (!target) return res.status(404).json({ error: 'Categoría no encontrada' });

    const restantes = await Categoria.find({
      usuarioId: req.usuarioId,
      tipo: target.tipo,
      _id: mongoose.trusted({ $ne: target._id })
    }).sort({ nombre: 1 });

    if (restantes.length === 0) {
      return res.status(400).json({ error: 'Debe existir al menos una categoría de este tipo.' });
    }

    const categoriaFallback = restantes[0].nombre;

    // Reasignar en MongoDB todas las transacciones que usaban la categoría eliminada
    await Transaccion.updateMany(
      { usuarioId: req.usuarioId, tipo: target.tipo, categoria: target.nombre },
      { $set: { categoria: categoriaFallback } }
    );

    await Categoria.deleteOne({ _id: target._id, usuarioId: req.usuarioId });
    res.json({ mensaje: 'Categoría eliminada', categoriaFallback });
  } catch (error) {
    manejarErrorServidor(res, error, 'DELETE /api/categorias/:id');
  }
});

// ============================================================
// SALDOS INICIALES (protegidos)
// ============================================================

app.get('/api/saldos', auth, async (req, res) => {
  try {
    const saldos = await SaldoInicial.find({ usuarioId: req.usuarioId });
    res.json(saldos);
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/saldos');
  }
});

app.put('/api/saldos/:mes', auth, async (req, res) => {
  try {
    if (!MES_REGEX.test(req.params.mes)) {
      return res.status(400).json({ error: 'El formato del mes debe ser YYYY-MM válido (01 a 12)' });
    }
    const { monto } = req.body || {};
    if (typeof monto !== 'number' || !Number.isFinite(monto) || monto < 0 || monto > MONTO_MAXIMO) {
      return res.status(400).json({ error: 'El monto debe ser un número válido entre 0 y el límite permitido' });
    }
    const saldo = await SaldoInicial.findOneAndUpdate(
      { mes: req.params.mes, usuarioId: req.usuarioId },
      { $set: { monto } },
      { returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    res.json({ mensaje: 'Saldo inicial guardado', saldo });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/saldos/:mes');
  }
});

// Manejador global para cualquier error no controlado (evita exponer stack traces)
app.use((err, req, res, next) => {
  console.error('[Error no controlado]', err.message);
  res.status(500).json({ error: 'Error interno del servidor.' });
});

// Arrancar el servidor
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor ejecutándose en http://localhost:${PORT}`);
});