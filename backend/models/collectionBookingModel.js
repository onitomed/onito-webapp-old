const mongoose = require('mongoose')

const collectionBookingSchema = mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
        ref: 'User'
    },
    patient: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
        ref: 'Patient'
    },
    name: { type: String, required: true },
    email: { type: String, required: true },
    phone: String,
    address: {
        line1: { type: String, required: true },
        line2: String,
        city: { type: String, required: true },
        postcode: { type: String, required: true },
        country: { type: String, required: true }
    },
    method: {
        type: String,
        enum: ['pickup', 'post'],
        required: true
    },
    returnService: {
        type: Boolean,
        default: false
    },
    region: {
        type: String,
        enum: ['delhi', 'india', 'international'],
        required: true
    },
    // price in rupees, set by the server
    price: {
        type: Number,
        required: true
    },
    status: {
        type: String,
        enum: ['booked', 'in_transit', 'digitizing', 'completed'],
        default: 'booked'
    }
}, {
    timestamps: true
})

module.exports = mongoose.model('CollectionBooking', collectionBookingSchema)
