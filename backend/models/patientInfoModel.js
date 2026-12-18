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
    title: {
        type: String,
        required: true,
        trim: true,
        maxlength: 120,
    },
    details: {
        type: String,
        trim: true,
        maxlength: 2000,
    },
    addedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
    },
}, {
    timestamps: true,
})

module.exports = mongoose.model('PatientInfo', patientInfoSchema)
