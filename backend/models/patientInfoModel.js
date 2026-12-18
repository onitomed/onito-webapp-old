const mongoose = require('mongoose')

const patientInfoSchema = mongoose.Schema({
    patientId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Patient',
        required: true,
        index: true,
    },
    category: {
        type: String,
        enum: ['allergy', 'reaction', 'medical'],
        required: true,
    },
    name: {
        type: String,
        required: true,
        trim: true,
        maxlength: 1000,
    },
    addedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
    },
}, {
    timestamps: true,
})

module.exports = mongoose.model('PatientInfo', patientInfoSchema)
