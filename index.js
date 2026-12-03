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
const jwt       = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const Transaccion  = require('./models/Transaccion');
const Categoria    = require('./models/Categoria');
const SaldoInicial = require('./models/SaldoInicial');
const Usuario      = require('./models/Usuario');
const { auth, JWT_SECRET } = require('./middleware/auth');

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
app.use(express.json({ limit: '10kb' }));

// Manejo limpio de JSON malformado o que supere el límite de 10 KB
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'El cuerpo de la solicitud excede el límite permitido (10 KB).' });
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
const MES_REGEX = /^\d{4}-\d{2}$/;
const TIPOS_VALIDOS = ['ingreso', 'gasto'];

function esTextoNoVacio(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function esObjectIdValido(id) {
  return typeof id === 'string' && mongoose.Types.ObjectId.isValid(id);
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
          await adminUser.save();
          console.log('👑 Rol Admin sincronizado desde variable de entorno');
        }
      }
    } catch (e) {
      console.warn('⚠️ Error en inicialización DB:', e.message);
    }
  })
  .catch((error) => console.error('❌ Error de conexión a MongoDB:', error));

// Generar token JWT
function generarToken(usuario) {
  const esAdmin = tieneRolAdmin(usuario);
  return jwt.sign(
    { id: usuario._id, email: usuario.email, nombre: usuario.nombre, rol: esAdmin ? 'admin' : 'user' },
    JWT_SECRET,
    { expiresIn: '7d' }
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

    if (password.length < 8 || password.length > 72 || Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(400).json({ error: 'La contraseña debe tener entre 8 y 72 caracteres' });
    }

    const existe = await Usuario.findOne({ email: emailClean });
    if (existe) {
      return res.status(400).json({ error: 'Este email ya está registrado' });
    }

    const rol = ADMIN_EMAIL && emailClean === ADMIN_EMAIL ? 'admin' : 'user';
    const usuario = new Usuario({ nombre: nombreClean, email: emailClean, password, rol });
    await usuario.save();

    const token = generarToken(usuario);
    res.status(201).json({
      mensaje: 'Cuenta creada exitosamente',
      token,
      usuario: { id: usuario._id, nombre: usuario.nombre, email: usuario.email, rol: usuario.rol }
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

    if (Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    const usuario = await Usuario.findOne({ email: emailClean });
    if (!usuario) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    const passwordValida = await usuario.compararPassword(password);
    if (!passwordValida) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    // Si es el admin y su rol aún no es admin en la BD, actualizarlo
    if (ADMIN_EMAIL && emailClean === ADMIN_EMAIL && usuario.rol !== 'admin') {
      usuario.rol = 'admin';
      await usuario.save();
    }

    const token = generarToken(usuario);
    res.json({
      mensaje: 'Inicio de sesión exitoso',
      token,
      usuario: { id: usuario._id, nombre: usuario.nombre, email: usuario.email, rol: tieneRolAdmin(usuario) ? 'admin' : 'user' }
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
      rol: tieneRolAdmin(usuario) ? 'admin' : 'user'
    });
  } catch (error) {
    manejarErrorServidor(res, error, 'GET /api/auth/me');
  }
});

// ============================================================
// PANEL DE ADMINISTRACIÓN (Solo Admin)
// ============================================================

// GET /api/admin/usuarios — listar todos los usuarios con conteo de datos
app.get('/api/admin/usuarios', auth, esAdmin, async (req, res) => {
  try {
    const usuarios = await Usuario.find().select('-password').sort({ createdAt: -1 });

    // Para cada usuario, contar sus transacciones
    const listaConEstadisticas = await Promise.all(
      usuarios.map(async (u) => {
        const txCount  = await Transaccion.countDocuments({ usuarioId: u._id });
        const catCount = await Categoria.countDocuments({ usuarioId: u._id });
        return {
          _id: u._id,
          nombre: u.nombre,
          email: u.email,
          rol: tieneRolAdmin(u) ? 'admin' : 'user',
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
      typeof monto !== 'number' || !Number.isFinite(monto) || monto < 0 ||
      (descripcion !== undefined && typeof descripcion !== 'string') ||
      typeof mes !== 'string' || !MES_REGEX.test(mes) ||
      (fecha !== undefined && typeof fecha !== 'string' && typeof fecha !== 'number')
    ) {
      return res.status(400).json({ error: 'Datos de transacción inválidos' });
    }

    const nueva = new Transaccion({
      usuarioId: req.usuarioId,
      tipo,
      categoria: categoria.trim(),
      monto,
      descripcion: descripcion ? descripcion.trim() : '',
      mes,
      fecha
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
    const nueva = new Categoria({ usuarioId: req.usuarioId, nombre: nombre.trim(), tipo });
    await nueva.save();
    res.status(201).json({ mensaje: 'Categoría agregada', categoria: nueva });
  } catch (error) {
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
    const updated = await Categoria.findOneAndUpdate(
      { _id: req.params.id, usuarioId: req.usuarioId },
      { $set: { nombre: nombre.trim() } },
      { returnDocument: 'after', runValidators: true }
    );
    if (!updated) return res.status(404).json({ error: 'Categoría no encontrada' });
    res.json({ mensaje: 'Categoría actualizada', categoria: updated });
  } catch (error) {
    manejarErrorSolicitud(res, error, 'PUT /api/categorias/:id');
  }
});

app.delete('/api/categorias/:id', auth, async (req, res) => {
  try {
    if (!esObjectIdValido(req.params.id)) {
      return res.status(400).json({ error: 'ID de categoría inválido' });
    }
    const result = await Categoria.findOneAndDelete({ _id: req.params.id, usuarioId: req.usuarioId });
    if (!result) return res.status(404).json({ error: 'Categoría no encontrada' });
    res.json({ mensaje: 'Categoría eliminada' });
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
      return res.status(400).json({ error: 'El formato del mes debe ser YYYY-MM' });
    }
    const { monto } = req.body || {};
    if (typeof monto !== 'number' || !Number.isFinite(monto) || monto < 0) {
      return res.status(400).json({ error: 'El monto debe ser un número válido mayor o igual a 0' });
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