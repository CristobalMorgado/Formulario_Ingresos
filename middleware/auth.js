const jwt = require('jsonwebtoken');
const Usuario = require('../models/Usuario');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('Falta la variable de entorno JWT_SECRET');
}

const RUTAS_PERMITIDAS_CAMBIO_FORZADO = new Set([
  '/api/auth/mi-password',
  '/api/auth/me'
]);

/**
 * Middleware de autenticación.
 * Verifica el token JWT enviado en la cabecera Authorization y confirma:
 * 1. Que la cuenta siga existiendo en MongoDB.
 * 2. Que la cuenta se encuentre activa (activo !== false).
 * 3. Que la versión del token (tv) coincida con tokenVersion del usuario
 *    (invalida sesiones antiguas al cambiar contraseña o desactivar cuenta).
 * 4. Que un token con scope restringido ('force_password_change') solo acceda
 *    a las rutas permitidas para completar el cambio de contraseña.
 */
async function auth(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Acceso denegado. No se proporcionó token de autenticación.' });
  }

  const token = header.split(' ')[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded || typeof decoded.id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(decoded.id)) {
      return res.status(401).json({ error: 'Token inválido. Inicia sesión nuevamente.' });
    }

    const usuario = await Usuario.findById(decoded.id).select('-password');
    if (!usuario) {
      return res.status(401).json({
        error: 'Sesión inválida: la cuenta ya no existe.',
        code: 'ACCOUNT_NOT_FOUND'
      });
    }

    if (usuario.activo === false) {
      return res.status(401).json({
        error: 'Esta cuenta ha sido desactivada. Contacta al administrador.',
        code: 'ACCOUNT_DISABLED'
      });
    }

    const usuarioTv = typeof usuario.tokenVersion === 'number' ? usuario.tokenVersion : 0;
    const tokenTv   = typeof decoded.tv === 'number' ? decoded.tv : 0;
    if (tokenTv !== usuarioTv) {
      return res.status(401).json({
        error: 'Sesión invalidada por cambios de seguridad. Inicia sesión nuevamente.',
        code: 'TOKEN_REVOKED'
      });
    }

    if (decoded.scope && decoded.scope !== 'full' && decoded.scope !== 'force_password_change') {
      return res.status(401).json({
        error: 'Token no autorizado para acceder a esta ruta.',
        code: 'INVALID_SCOPE'
      });
    }

    const rutaActual = (req.baseUrl || '') + (req.path || '');
    const esCambioForzado = decoded.scope === 'force_password_change';
    if (esCambioForzado && !RUTAS_PERMITIDAS_CAMBIO_FORZADO.has(rutaActual)) {
      return res.status(403).json({
        error: 'Debes cambiar tu contraseña antes de acceder al sistema.',
        code: 'PASSWORD_CHANGE_REQUIRED'
      });
    }

    req.usuarioId = usuario._id.toString();
    req.usuario = usuario;
    req.tokenScope = esCambioForzado ? 'force_password_change' : 'full';
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token inválido o expirado. Inicia sesión nuevamente.' });
  }
}

module.exports = { auth, JWT_SECRET };
