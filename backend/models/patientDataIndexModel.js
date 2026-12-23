const mongoose = require('mongoose')
// schema for each page range in reports
// docSchema classifies each document (fileName)
// pages between [startIndex, endIndex) are labeled with strings [classifiers]

const docSchema = mongoose.Schema({
    fileName: String,
    startIndex: Number,
    endIndex: Number,
    classifiers: [String],
    date: Date,
    lab: String
})
const patientDataIndexSchema = mongoose.Schema({
    patient: {
        type: mongoose.Schema.Types.ObjectId,
        required: [true, 'Please add a patient ID'],
        ref: 'Patient',
        unique: true
    },
    // page number of the PATIENT RECORD start page in the merged PDF
    cover: Number,
    // summary pages, right after the cover; new reports are added below them
    summary: {
        startIndex: Number,
        endIndex: Number
    },
    index: [docSchema]
}, {
    timestamps: true
})

module.exports = mongoose.model('PatientDataIndex', patientDataIndexSchema)
