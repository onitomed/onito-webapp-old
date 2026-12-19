const asyncHandler = require('express-async-handler')
const mongoose = require('mongoose')
const Patient = require('../models/patientModel')
const PatientInfo = require('../models/patientInfoModel')
const { ageText, queueCoverUpdate } = require('../services/coverService')

const SEXES = ['female', 'male', 'other']
const CATEGORIES = ['allergy', 'reaction', 'medical']
const MAX_LENGTH = { allergy: 140, reaction: 140, medical: 1000 }

const requirePatient = (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient not found')
    }
}

const infoFor = async (patient) => ({
    dateOfBirth: patient.dateOfBirth ?? null,
    sex: patient.sex ?? null,
    items: await PatientInfo.find({ patientId: patient._id }).sort({ createdAt: 1 }),
})

// Returns a Date for a YYYY-MM-DD string between 1900 and today, null to clear, or undefined if invalid.
const parseDateOfBirth = (value) => {
    if (value === null || value === '') return null
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
    const date = new Date(value + 'T00:00:00Z')
    if (isNaN(date) || date.toISOString().slice(0, 10) !== value) return undefined
    if (date.getUTCFullYear() < 1900 || date > new Date()) return undefined
    return date
}

const parseItem = (body, res) => {
    const { category, name } = body
    if (!CATEGORIES.includes(category)) {
        res.status(400)
        throw new Error('Please choose a category')
    }
    const max = MAX_LENGTH[category]
    if (typeof name !== 'string' || !name.trim() || name.trim().length > max) {
        res.status(400)
        throw new Error(`Please add up to ${max} characters`)
    }
    return { category, name: name.trim() }
}

const findItem = async (req, res) => {
    const id = req.params.id
    const item = mongoose.isValidObjectId(id) && await PatientInfo.findOne({ _id: id, patientId: req.patient._id })
    if (!item) {
        res.status(404)
        throw new Error('Patient information not found')
    }
    return item
}

//  @desc    Get date of birth, sex and information items for the patient
//  @route   GET /api/patientinfo
//  @access  Private
const getPatientInfo = asyncHandler(async (req, res) => {
    requirePatient(req, res)
    res.status(200).json(await infoFor(req.patient))
})

//  @desc    Update date of birth and sex
//  @route   PUT /api/patientinfo
//  @access  Private
const updatePatientBasics = asyncHandler(async (req, res) => {
    requirePatient(req, res)
    const update = {}
    if ('dateOfBirth' in req.body) {
        const date = parseDateOfBirth(req.body.dateOfBirth)
        if (date === undefined) {
            res.status(400)
            throw new Error('Please add a valid date of birth')
        }
        update.dateOfBirth = date
    }
    if ('sex' in req.body) {
        const sex = req.body.sex || null
        if (sex !== null && !SEXES.includes(sex)) {
            res.status(400)
            throw new Error('Please choose a valid sex')
        }
        update.sex = sex
    }

    const before = { age: ageText(req.patient.dateOfBirth), sex: req.patient.sex ?? null }
    const changes = {}
    for (const [key, value] of Object.entries(update)) {
        const op = value === null ? '$unset' : '$set'
        changes[op] = { ...changes[op], [key]: value ?? '' }
    }
    const patient = Object.keys(changes).length
        ? await Patient.findByIdAndUpdate(req.patient._id, changes, { new: true, runValidators: true })
        : req.patient
    if (ageText(patient.dateOfBirth) != before.age || (patient.sex ?? null) != before.sex) {
        queueCoverUpdate(patient)
    }
    res.status(200).json(await infoFor(patient))
})

//  @desc    Add an information item
//  @route   POST /api/patientinfo/items
//  @access  Private
const addPatientInfoItem = asyncHandler(async (req, res) => {
    requirePatient(req, res)
    const item = await PatientInfo.create({ ...parseItem(req.body, res), patientId: req.patient._id, addedBy: req.user._id })
    res.status(201).json(item)
})

//  @desc    Update an information item
//  @route   PUT /api/patientinfo/items/:id
//  @access  Private
const updatePatientInfoItem = asyncHandler(async (req, res) => {
    requirePatient(req, res)
    const fields = parseItem(req.body, res)
    const item = await findItem(req, res)
    Object.assign(item, fields)
    await item.save()
    res.status(200).json(item)
})

//  @desc    Delete an information item
//  @route   DELETE /api/patientinfo/items/:id
//  @access  Private
const deletePatientInfoItem = asyncHandler(async (req, res) => {
    requirePatient(req, res)
    const item = await findItem(req, res)
    await PatientInfo.deleteOne({ _id: item._id })
    res.status(200).json({ id: item.id })
})

module.exports = { getPatientInfo, updatePatientBasics, addPatientInfoItem, updatePatientInfoItem, deletePatientInfoItem }
