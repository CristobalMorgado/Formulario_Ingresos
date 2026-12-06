const mongoose = require('mongoose');

const categoriaSchema = new mongoose.Schema({
  usuarioId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Usuario',
    required: true
  },
  nombre: {
    type: String,
    required: [true, 'El nombre es obligatorio'],
    trim: true,
    minlength: [1, 'El nombre no puede estar vacío'],
    maxlength: [60, 'El nombre no puede exceder 60 caracteres']
  },
  tipo: {
    type: String,
    enum: ['ingreso', 'gasto'],
    required: [true, 'El tipo es obligatorio']
  }
}, {
  timestamps: true
});

// Evitar categorías duplicadas por usuario y tipo
categoriaSchema.index({ usuarioId: 1, tipo: 1, nombre: 1 }, { unique: true });

module.exports = mongoose.model('Categoria', categoriaSchema);
