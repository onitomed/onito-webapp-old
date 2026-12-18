const asyncHandler = require('express-async-handler')
const mongoose = require('mongoose')
const jwt = require('jsonwebtoken')
const Patient = require('../models/patientModel')
const PatientData = require('../models/patientDataModel')
const PatientInfo = require('../models/patientInfoModel')
const PatientDataIndex = require('../models/patientDataIndexModel')
const PatientMeds = require('../models/medsModel')
const CollectionBooking = require('../models/collectionBookingModel')
const { deleteRecordFile } = require('./patientDataController')
const User = require('../models/userModel')
const e = require('express')

const INVITE_EXPIRY = '48h'

//  @desc    Get patient
//  @route   GET /api/patient/:id
//  @access  Private
const getPatient = asyncHandler(async (req, res) => {
    const id = req.params.id
    if (!id) {
        res.status(400)
        throw new Error('No patient ID')
    }
    if (!mongoose.isValidObjectId(id)) {
        res.status(400)
        throw new Error('Invalid patient ID')
    }

    // Only hand out a token for a patient this user has access to. "Not
    // found" either way, so the response doesn't reveal which IDs exist.
    const patient = await Patient.findById(id)
    if (!patient || !patient.users.some((u) => u.equals(req.user._id))) {
        res.status(404)
        throw new Error('Patient not found')
    }

    res.status(200).json({
        _id: patient._id,
        name: patient.name,
        dependent: patient.dependent,
        root: patient.root,
        token: generateToken(req.user.id,patient._id),
        users: patient.users
    })
})

//  @desc    Add patient
//  @route   POST /api/patient
//  @access  Private
const addPatient = asyncHandler(async (req, res) => {
    const { name, dependent } = req.body
    const userId = req.user.id
    if(dependent==null || !name || !userId) {
        res.status(400)
        throw new Error("Please add all fields")
    }
    let patient = null
    if (dependent) {
        patient = await Patient.create({
            name,
            dependent,
            root: false,
            users: [req.user.id]
        })
    }
    else {
        patient = await Patient.create({
            name,
            dependent,
            root: true,
            users: [req.user.id]
        })
    }
    if (patient) {
        res.status(201).json({
            _id: patient._id,
            name: patient.name,
            root: patient.root,
            token: generateToken(req.user.id,patient._id),
            users: patient.users,
            dependent: patient.dependent
        })
    }
    else {
        res.status(400)
        throw new Error('Invalid patient data')
    }

})

//  @desc    Update patient
//  @route   PUT /api/patient
//  @access  Private
const updatePatient = asyncHandler(async (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient not found')
    }

    // Only the name is editable. Everything else in the body (users, root,
    // dependent, ...) is ignored, so a request can't grant itself access
    // or change who owns the patient.
    const { name } = req.body
    if (typeof name !== 'string' || !name.trim()) {
        res.status(400)
        throw new Error('Please provide a name')
    }

    const updatedPatient = await Patient.findByIdAndUpdate(
        req.patient.id,
        { $set: { name: name.trim() } },
        { new: true, runValidators: true }
    )
    res.status(200).json(updatedPatient)
})

//  @desc    Delete patient
//  @route   DELETE /api/patient
//  @access  Private (patient owner only)
const deletePatient = asyncHandler(async (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient object not found')
    }

    // users[0] is the owner: the user themselves for their own profile, or
    // the creator of a dependent. Users added later by invite can't delete.
    const owner = req.patient.users[0]
    if (!owner || !owner.equals(req.user._id)) {
        res.status(403)
        throw new Error('Only the patient owner can delete this patient')
    }

    const patient = await Patient.findByIdAndDelete(req.patient.id)
    await PatientInfo.deleteMany({ patientId: req.patient._id })
    res.status(200).json(patient)
})

//  @desc    Delete a dependent patient and all their data
//  @route   DELETE /api/patient/:id
//  @access  Private (the user who added the dependent)
const deleteDependent = asyncHandler(async (req, res) => {
    const id = req.params.id
    const patient = mongoose.isValidObjectId(id) && await Patient.findById(id)
    if (!patient || !patient.users.some((u) => u.equals(req.user._id))) {
        res.status(404)
        throw new Error('Patient not found')
    }
    if (!patient.dependent || patient.root || !patient.users[0].equals(req.user._id)) {
        res.status(403)
        throw new Error('Only the person who added this dependent can delete them')
    }
    if (await CollectionBooking.exists({ patient: patient._id, status: { $in: ['in_transit', 'digitizing'] } })) {
        res.status(409)
        throw new Error('This person has a report collection in progress')
    }

    if (await PatientData.exists({ patient: patient._id })) {
        try {
            await deleteRecordFile(patient.id)
        } catch (error) {
            res.status(502)
            throw new Error('Could not delete reports, please try again')
        }
    }
    await Promise.all([
        PatientData.deleteMany({ patient: patient._id }),
        PatientDataIndex.deleteMany({ patient: patient._id }),
        PatientMeds.deleteMany({ patientId: patient._id }),
        PatientInfo.deleteMany({ patientId: patient._id }),
        CollectionBooking.deleteMany({ patient: patient._id, status: 'booked' }),
    ])
    await Patient.deleteOne({ _id: patient._id })
    res.status(200).json({ id: patient.id })
})

//  @desc    Get all patients for user ID
//  @route   GET /api/patient/user
//  @access  Private
const getPatientsForUser = asyncHandler(async (req, res) => {
    if (!req.user.id) {
        res.status(400)
        throw new Error("No token")
    }
    const patients = await Patient.find({users: req.user.id})
    let p = []
    if (patients) {
        const records = await PatientData.find({ patient: { $in: patients.map((patient) => patient._id) } }).select('patient pages')
        const pages = new Map(records.map((record) => [record.patient.toString(), record.pages]))
        patients.forEach(patient => {
            t = {'name': patient.name, 'id':patient.id, 'dependent':patient.dependent, 'root':patient.root, 'pages': pages.get(patient.id), 'owner': Boolean(patient.users[0]?.equals(req.user._id))}
            p.push(t)       
        });
        res.status(200).json(p)
    }
    else {
        res.status(400).json('No patients found')
    }
})

//  @desc    Give patient access to user
//  @route   POST /api/patient/user
//  @access  Private
const addPatientAccess = asyncHandler(async (req, res) => {
    const patientToken = req.body.patientToken
    if (!patientToken || typeof patientToken !== 'string') {
        res.status(400)
        throw new Error('No token')
    }
    const token = Buffer.from(patientToken, 'base64url').toString()
    if (!token) {
        res.status(400)
        throw new Error('No token')
    }

    let decoded
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET)
    } catch (error) {
        res.status(400)
        if (error.name == 'TokenExpiredError')
            throw new Error('Invite link expired')
        else
            throw new Error('Invalid invite link')
    }

    // Only invite links grant access. Share links (scope 'view', or the
    // older ones with no scope) are view-only.
    if (decoded.scope !== 'invite') {
        res.status(400)
        throw new Error('This link can only be used to view reports')
    }

    const patientId = decoded.id
    const patient = await Patient.findById(patientId)
    if(!patient) {
        res.status(400)
        throw new Error('Patient not found')
    }
    if (patient.users.some((u) => u.equals(req.user._id))) {
        res.status(400)
        throw new Error('Already has access')
    }

    // $addToSet only adds this user, without rewriting the rest of the
    // document from a possibly stale copy.
    const updatedPatient = await Patient.findByIdAndUpdate(
        patientId,
        { $addToSet: { users: req.user._id } },
        { new: true }
    )

    res.status(201).json({
        _id: updatedPatient._id,
        name: updatedPatient.name,
        root: updatedPatient.root,
        token: generateToken(req.user.id,updatedPatient._id),
        users: updatedPatient.users,
        dependent: updatedPatient.dependent
    })
})

//  @desc    Create an invite link that gives full access to the current patient
//  @route   POST /api/patient/invite
//  @access  Private (anyone with access to the patient)
const createInvite = asyncHandler(async (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient not found')
    }
    const inviteToken = jwt.sign({ id: req.patient.id, scope: 'invite' }, process.env.JWT_SECRET, {
        expiresIn: INVITE_EXPIRY,
    })
    res.status(200).json({
        link: Buffer.from(inviteToken).toString('base64url'),
        expiresIn: INVITE_EXPIRY
    })
})

//  @desc    List users who were given access to patients this user owns
//  @route   GET /api/patient/access
//  @access  Private
const getGrantedAccess = asyncHandler(async (req, res) => {
    const patients = await Patient.find({ 'users.0': req.user._id }).populate('users', 'name')
    const access = []
    patients.forEach((patient) => {
        patient.users.slice(1).filter((user) => user).forEach((user) => {
            access.push({ patientId: patient.id, patientName: patient.name, userId: user.id, userName: user.name })
        })
    })
    res.status(200).json(access)
})

//  @desc    Remove a user's access to a patient this user owns
//  @route   DELETE /api/patient/access/:patientId/:userId
//  @access  Private (patient owner only)
const revokeAccess = asyncHandler(async (req, res) => {
    const { patientId, userId } = req.params
    if (!mongoose.isValidObjectId(patientId) || !mongoose.isValidObjectId(userId)) {
        res.status(400)
        throw new Error('Invalid request')
    }

    const patient = await Patient.findById(patientId)
    if (!patient || !patient.users[0] || !patient.users[0].equals(req.user._id)) {
        res.status(404)
        throw new Error('Patient not found')
    }
    if (patient.users[0].equals(userId)) {
        res.status(400)
        throw new Error('The owner cannot be removed')
    }

    await Patient.findByIdAndUpdate(patientId, { $pull: { users: userId } })
    res.status(200).json({ patientId, userId })
})

//  @desc    Get self patient profile
//  @route   GET /api/patient
//  @access  Private
const getSelf = asyncHandler(async (req, res) => {
    const patient = await Patient.findById(req.patient.id)
    if (patient) {
        res.status(200).json(patient)
    }
    else {
        res.status(400).json('Patient not found')
    }
})



const generateToken = (id,pid) => {
    return jwt.sign({ id,pid }, process.env.JWT_SECRET, {
        expiresIn: '24h',
    })
}



module.exports = {
    deleteDependent,
    getPatient,
    addPatient,
    updatePatient,
    deletePatient,
    getPatientsForUser,
    addPatientAccess,
    createInvite,
    getGrantedAccess,
    revokeAccess,
    getSelf
}