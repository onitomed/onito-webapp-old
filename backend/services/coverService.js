const axios = require('axios')
const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const util = require('util')
const { PDFDocument, PDFName, StandardFonts, rgb } = require('pdf-lib')
const PatientData = require('../models/patientDataModel')
const PatientDataIndex = require('../models/patientDataIndexModel')

const execFileAsync = util.promisify(execFile)
const datastoreToken = process.env.DATASTORE_ACCESS_TOKEN
const datastoreUrl = process.env.DATASTORE_URL
const TEMPLATE = path.resolve(__dirname, '../assets/cover-base.pdf')
const TEMP = path.resolve(__dirname, '../temp')
const SEXES = { female: 'FEMALE', male: 'MALE', other: 'OTHER' }

// Template positions in PDF points, measured from the top of the A4 page.
const VALUE_X = 228
const RIGHT_MARGIN = 60
const BASELINES = { name: 432, age: 474, sex: 516 }
const FONT_SIZE = 24

const todayInIndia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

// "28 YEARS", "1 YEAR", "8 MONTHS", or "" without a date of birth.
const ageText = (dateOfBirth, today = todayInIndia()) => {
    if (!dateOfBirth) return ''
    const [by, bm, bd] = new Date(dateOfBirth).toISOString().slice(0, 10).split('-').map(Number)
    const [ty, tm, td] = today.split('-').map(Number)
    const months = (ty - by) * 12 + (tm - bm) - (td < bd ? 1 : 0)
    if (months >= 12) {
        const years = Math.floor(months / 12)
        return `${years} ${years == 1 ? 'YEAR' : 'YEARS'}`
    }
    if (months >= 1) return `${months} ${months == 1 ? 'MONTH' : 'MONTHS'}`
    return 'UNDER 1 MONTH'
}

const sexText = (sex) => SEXES[sex] ?? ''

// Keeps only characters the standard Helvetica font can draw.
const printable = (font, text) => [...text].filter((char) => {
    try {
        font.encodeText(char)
        return true
    } catch (error) {
        return false
    }
}).join('').trim()

// Fills the blank template in capitals, Helvetica 24pt, ONITO blue. Missing age or sex are left blank.
const generateCover = async ({ name, dateOfBirth, sex }) => {
    const pdf = await PDFDocument.load(fs.readFileSync(TEMPLATE))
    pdf.catalog.delete(PDFName.of('AcroForm'))
    const page = pdf.getPage(0)
    page.node.delete(PDFName.of('Annots'))
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    const { width, height } = page.getSize()
    const maxWidth = width - VALUE_X - RIGHT_MARGIN
    const values = { name: (name ?? '').toUpperCase(), age: ageText(dateOfBirth), sex: sexText(sex) }
    for (const [field, value] of Object.entries(values)) {
        const text = printable(font, value)
        if (!text) continue
        const size = Math.min(FONT_SIZE, FONT_SIZE * maxWidth / font.widthOfTextAtSize(text, FONT_SIZE))
        page.drawText(text, { x: VALUE_X, y: height - BASELINES[field], size, font, color: rgb(0, 97 / 255, 224 / 255) })
    }
    return pdf.save()
}

const fileUrl = (patientId) => `${datastoreUrl}/repository/files/${patientId}%2Epdf?ref=main`

const commitRecord = (patientId, filePath, lastCommitId) => axios({
    method: 'post',
    url: datastoreUrl + '/repository/commits',
    data: {
        branch: 'main',
        commit_message: `Updated cover page for patient ${patientId}`,
        actions: [{
            action: 'update',
            file_path: `${patientId}.pdf`,
            content: fs.readFileSync(filePath).toString('base64'),
            encoding: 'base64',
            last_commit_id: lastCommitId,
            author_email: 'onitomed@gmail.com',
            author_name: 'Noorul Ali',
        }]
    },
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${datastoreToken}` },
})

// Replaces the cover page inside the patient's stored record. The commit names the
// version it started from, so a record changed in the meantime (a new upload) is
// never overwritten; the swap is redone on the newer version instead.
const replaceCover = async (patient, attempts = 3) => {
    const index = await PatientDataIndex.findOne({ patient: patient._id })
    if (!index || !Number.isInteger(index.cover) || !await PatientData.exists({ patient: patient._id })) return false

    fs.mkdirSync(TEMP, { recursive: true })
    const id = patient.id
    const recordPath = path.join(TEMP, `${id}_cover_record.pdf`)
    const coverPath = path.join(TEMP, `${id}_cover_page.pdf`)
    const mergedPath = path.join(TEMP, `${id}_cover_merged.pdf`)
    try {
        for (let attempt = 1; ; attempt++) {
            const { data } = await axios({ method: 'get', url: fileUrl(id), headers: { 'Authorization': `Bearer ${datastoreToken}` } })
            fs.writeFileSync(recordPath, Buffer.from(data.content, 'base64'))
            const { stdout } = await execFileAsync('qpdf', ['--show-npages', recordPath])
            const pageCount = parseInt(stdout, 10)
            if (index.cover >= pageCount) return false

            fs.writeFileSync(coverPath, await generateCover(patient))
            const pages = []
            if (index.cover > 0) pages.push(recordPath, `1-${index.cover}`)
            pages.push(coverPath)
            if (index.cover + 1 < pageCount) pages.push(recordPath, `${index.cover + 2}-z`)
            await execFileAsync('qpdf', ['--empty', '--pages', ...pages, '--', mergedPath])

            try {
                await commitRecord(id, mergedPath, data.last_commit_id)
                return true
            } catch (error) {
                if (error.response?.status != 400 || attempt >= attempts) throw error
            }
        }
    } finally {
        for (const file of [recordPath, coverPath, mergedPath]) fs.rmSync(file, { force: true })
    }
}

// Runs one cover update at a time per patient, in the background.
const queues = new Map()
const queueCoverUpdate = (patient) => {
    const run = (queues.get(patient.id) ?? Promise.resolve())
        .then(() => replaceCover(patient))
        .catch((error) => console.error(`Cover update failed for patient ${patient.id}:`, error.message))
    queues.set(patient.id, run)
    run.finally(() => { if (queues.get(patient.id) == run) queues.delete(patient.id) })
    return run
}

module.exports = { ageText, sexText, generateCover, replaceCover, queueCoverUpdate }
