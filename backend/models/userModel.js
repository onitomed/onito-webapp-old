const mongoose = require('mongoose')

const userSchema = mongoose.Schema({
    name: {
        type: String,
        required: [true, 'Please add a name']
    },

    email: {
        type: String,
        required: [true, 'Please add an email'],
        unique: true
    },
    password: {
        type: String,
    },
    roles: {
        type: [String],
        required: [true, 'Please add a role'],
        default: ['patient']
    },
    // sha256 of the emailed reset token; the token itself is never stored
    resetPasswordHash: String,
    resetPasswordExpires: Date,
    passwordChangedAt: Date,
    resetPasswordCount: Number,
    resetPasswordCountResetAt: Date,
}, {
    timestamps: true
})

module.exports = mongoose.model('User', userSchema)