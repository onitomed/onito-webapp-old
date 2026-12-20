const mongoose = require('mongoose')

const medicineRequestSchema = mongoose.Schema({
    // set when the request was sent while signed in
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    patientName: { type: String, required: true },
    medicine: { type: String, required: true },
    diagnosis: { type: String, required: true },
    country: { type: String, required: true },
    email: { type: String, required: true },
    phone: String,
    // when the two agreements on the form were given
    agreedToTerms: { type: Date, required: true },
    agreedToSelfPay: { type: Date, required: true },
    status: {
        type: String,
        enum: ['new', 'sourcing', 'quoted', 'fulfilled', 'closed'],
        default: 'new'
    },
    // for ONITO admins
    notes: String
}, {
    timestamps: true
})

module.exports = mongoose.model('MedicineRequest', medicineRequestSchema)
