const jwt = require('jsonwebtoken');
const Usuario = require('../models/Usuario');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('Falta la variable de entorno JWT_SECRET');
}

/**
 * Middleware de autenticación.
 * Verifica el token JWT enviado en la cabecera Authorization y confirma
 * que la cuenta siga existiendo en MongoDB (invalida al instante usuarios eliminados).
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
      return res.status(401).json({ error: 'Sesión inválida: la cuenta ya no existe.' });
    }

    req.usuarioId = usuario._id.toString();
    req.usuario = usuario;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token inválido o expirado. Inicia sesión nuevamente.' });
  }
}

module.exports = { auth, JWT_SECRET };
