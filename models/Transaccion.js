const mongoose = require('mongoose');

const transaccionSchema = new mongoose.Schema({
  usuarioId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Usuario',
    required: true
  },
  tipo: {
    type: String,
    enum: ['ingreso', 'gasto'],
    required: [true, 'El tipo es obligatorio']
  },
  categoria: {
    type: String,
    required: [true, 'La categoría es obligatoria'],
    trim: true,
    maxlength: [60, 'La categoría no puede exceder 60 caracteres']
  },
  monto: {
    type: Number,
    required: [true, 'El monto es obligatorio'],
    min: [0, 'El monto no puede ser negativo'],
    max: [999999999999, 'El monto excede el límite permitido']
  },
  descripcion: {
    type: String,
    trim: true,
    maxlength: [200, 'La descripción no puede exceder 200 caracteres'],
    default: ''
  },
  mes: {
    type: String,
    required: [true, 'El mes es obligatorio'],
    match: [/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes debe tener formato válido YYYY-MM (01 a 12)']
  },
  fecha: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

// Índice compuesto para consultas rápidas por usuario, mes y fecha
transaccionSchema.index({ usuarioId: 1, mes: 1, fecha: -1 });

module.exports = mongoose.model('Transaccion', transaccionSchema);
