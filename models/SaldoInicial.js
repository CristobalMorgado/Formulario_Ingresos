const mongoose = require('mongoose');

const saldoInicialSchema = new mongoose.Schema({
  usuarioId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Usuario',
    required: true
  },
  mes: {
    type: String,
    required: [true, 'El mes es obligatorio'],
    match: [/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes debe tener formato válido YYYY-MM (01 a 12)']
  },
  monto: {
    type: Number,
    required: [true, 'El monto es obligatorio'],
    min: [0, 'El monto no puede ser negativo'],
    max: [999999999999, 'El monto excede el límite permitido'],
    default: 0
  }
}, {
  timestamps: true
});

// Un solo saldo inicial por usuario y mes
saldoInicialSchema.index({ usuarioId: 1, mes: 1 }, { unique: true });

module.exports = mongoose.model('SaldoInicial', saldoInicialSchema);
