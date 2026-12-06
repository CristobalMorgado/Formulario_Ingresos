const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');

const NOMBRE_REGEX = /^[a-zA-Z0-9\s.\-ñÑáéíóúÁÉÍÓÚüÜ]+$/;
const EMAIL_REGEX  = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FOTO_PERFIL_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const FOTO_PERFIL_MAX_CHARS = 200000;

const usuarioSchema = new mongoose.Schema({
  nombre: {
    type: String,
    required: [true, 'El nombre es obligatorio'],
    trim: true,
    minlength: [2, 'El nombre debe tener al menos 2 caracteres'],
    maxlength: [50, 'El nombre no puede exceder 50 caracteres'],
    match: [NOMBRE_REGEX, 'El nombre contiene caracteres no permitidos']
  },
  email: {
    type: String,
    required: [true, 'El email es obligatorio'],
    unique: true,
    trim: true,
    lowercase: true,
    maxlength: [254, 'El email no puede exceder 254 caracteres'],
    match: [EMAIL_REGEX, 'Ingresa un email válido']
  },
  password: {
    type: String,
    required: [true, 'La contraseña es obligatoria'],
    minlength: [8, 'La contraseña debe tener al menos 8 caracteres'],
    maxlength: [72, 'La contraseña no puede exceder 72 caracteres']
  },
  rol: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user'
  },
  activo: {
    type: Boolean,
    default: true
  },
  tokenVersion: {
    type: Number,
    default: 0,
    min: 0
  },
  debeCambiarPassword: {
    type: Boolean,
    default: false
  },
  fotoPerfil: {
    type: String,
    default: '',
    maxlength: [FOTO_PERFIL_MAX_CHARS, 'La foto de perfil excede el tamaño permitido']
  },
  resetCodeHash: {
    type: String,
    default: null
  },
  resetCodeExpires: {
    type: Date,
    default: null
  },
  resetCodeAttempts: {
    type: Number,
    default: 0,
    min: 0
  },
  ultimaRecuperacionAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true,
  toJSON: {
    transform: function (_doc, ret) {
      delete ret.password;
      delete ret.resetCodeHash;
      delete ret.resetCodeExpires;
      delete ret.resetCodeAttempts;
      delete ret.ultimaRecuperacionAt;
      delete ret.__v;
      return ret;
    }
  },
  toObject: {
    transform: function (_doc, ret) {
      delete ret.password;
      delete ret.resetCodeHash;
      delete ret.resetCodeExpires;
      delete ret.resetCodeAttempts;
      delete ret.ultimaRecuperacionAt;
      delete ret.__v;
      return ret;
    }
  }
});

// Encriptar contraseña antes de guardar (costo 12 recomendado por OWASP)
usuarioSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
});

// Método para comparar contraseñas
usuarioSchema.methods.compararPassword = async function (candidata) {
  return bcrypt.compare(candidata, this.password);
};

module.exports = mongoose.model('Usuario', usuarioSchema);
module.exports.NOMBRE_REGEX = NOMBRE_REGEX;
module.exports.EMAIL_REGEX = EMAIL_REGEX;
module.exports.FOTO_PERFIL_REGEX = FOTO_PERFIL_REGEX;
module.exports.FOTO_PERFIL_MAX_CHARS = FOTO_PERFIL_MAX_CHARS;
