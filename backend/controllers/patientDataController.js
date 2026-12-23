const asyncHandler = require('express-async-handler')
const axios = require('axios')
const formdata = require('form-data')
const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const util = require('util')
const execFileAsync = util.promisify(execFile)
const datastoreToken = process.env.DATASTORE_ACCESS_TOKEN
const datastoreUrl = process.env.DATASTORE_URL

const PatientData = require('../models/patientDataModel')
const PatientDataIndex = require('../models/patientDataIndexModel')
const { generateCover } = require('../services/coverService')

function toRawFileUrl(link) {
    const [base, query] = link.split('?')
    return query ? `${base}/raw?${query}` : `${base}/raw`
}

async function downloadToFile(url, destPath, token) {
    const response = await axios({
        method: 'get',
        url,
        responseType: 'stream',
        headers: { "Authorization": `Bearer ${token}` },
    })
    await new Promise((resolve, reject) => {
        const writer = fs.createWriteStream(destPath)
        response.data.pipe(writer)
        writer.on('finish', resolve)
        writer.on('error', reject)
        response.data.on('error', reject)
    })
}


async function mergePdfsWithQpdf(pdfPathsInOrder, outputPath) {
    await execFileAsync('qpdf', ['--empty', '--pages', ...pdfPathsInOrder, '--', outputPath])
}

// Page count of the whole record, shown as the size of each person's record ring.
async function countPages(pdfPath) {
    try {
        const { stdout } = await execFileAsync('qpdf', ['--show-npages', pdfPath])
        const pages = parseInt(stdout, 10)
        return Number.isInteger(pages) ? pages : undefined
    } catch (err) {
        return undefined
    }
}

// Order for adding a new file to a record: right after the cover page when the
// record has one, so the cover stays where it is. Without a cover, the new file goes first.
async function pagesWithNewFile(newPath, oldPath, cover) {
    if (!Number.isInteger(cover))
        return [newPath, oldPath]
    const { stdout } = await execFileAsync('qpdf', ['--show-npages', oldPath])
    const pageCount = parseInt(stdout)
    if (cover < 0 || cover >= pageCount)
        return [newPath, oldPath]
    const pages = [oldPath, `1-${cover + 1}`, newPath]
    if (cover + 1 < pageCount)
        pages.push(oldPath, `${cover + 2}-z`)
    return pages
}


// A new record is the patient's cover page, any first upload, then the ONITO end page.
async function createRecord(patient, outputPath, newPath) {
    const coverPath = path.resolve(__dirname,`../temp/${patient.id}_cover.pdf`)
    fs.mkdirSync(path.dirname(coverPath), { recursive: true })
    fs.writeFileSync(coverPath, await generateCover(patient))
    const pages = [coverPath, newPath, path.resolve(__dirname,'../public/startpage.pdf')].filter(Boolean)
    await mergePdfsWithQpdf(pages, outputPath)
    fs.unlinkSync(coverPath)
}

// Marking the cover keeps later reports after it and lets it be updated.
const markCover = (patient) => PatientDataIndex.updateOne({ patient: patient._id }, { $set: { cover: 0 } }, { upsert: true })


//  @desc    Get patient data
//  @route   GET /api/patientdata
//  @access  Private
const getPatientData = asyncHandler(async (req, res) => {
    let id
    if (req.patient && req.patient.id) {
        id = req.patient.id
        
    }   
    else
        id=req.user.id
    const patientDataCollection = await PatientData.find({patient: id})
    if (patientDataCollection.length==0) {
        const recordPath = path.resolve(__dirname,`../temp/${id}_record.pdf`)
        await createRecord(req.patient, recordPath)
        const pages = await countPages(recordPath)
        const fileBase64 = fs.readFileSync(recordPath).toString('base64')
        fs.unlinkSync(recordPath)
        const data = {
            "branch": "main",
            "commit_message": `Created PDF for new patient ${id}`,
            "actions": [{
                "action": "create",
                "file_path": `${id}.pdf`,
                "content": fileBase64,
                "encoding": "base64",
                "author_email": "onitomed@gmail.com",
                "author_name": "Noorul Ali",
            },]
        } 
        await axios({
            method: 'post',
            url: datastoreUrl+'/repository/commits',
            data: data,
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${datastoreToken}` },}, (err,response) =>  {
                if (err) {
                    res.status(500)
                    throw new Error(err.toString())
                }
        })
        const dlink = `${datastoreUrl}/repository/files/${id}%2Epdf?ref=main`
        const patientData = await PatientData.create({
            patient: req.patient,
            link: dlink,
            pages,
        })
        await markCover(req.patient)
        res.status(201).json(patientData)
    }
    else {
        const updatedAt = patientDataCollection[0].updatedAt
        let etag = null
        try {
            const headResponse = await axios({
                method: 'head',
                url: patientDataCollection[0].link,
                headers: { "Authorization": `Bearer ${datastoreToken}` },
            })
            const contentSha256 = headResponse.headers['x-gitlab-content-sha256']
            if (contentSha256) {
                etag = `"${contentSha256}"`
            }
        } catch (err) {
        
        }
        if (!etag) {
            etag = `"pd-${patientDataCollection[0].id}-${updatedAt.getTime()}"`
        }

        res.setHeader('ETag', etag)
        res.setHeader('Last-Modified', updatedAt.toUTCString())
        // private: this is one patient's own record, never a shared cache.
        // must-revalidate: always let the server confirm freshness (a 304
        // round-trip) rather than assume an unexpired copy is still good —
        // acceptable for medical records where correctness matters more
        // than shaving off the revalidation request.
        res.setHeader('Cache-Control', 'private, must-revalidate')
        if (req.headers['if-none-match'] === etag) {
            res.status(304).end()
            return
        }

        try {
            const response = await axios({
                method: 'get',
                url: patientDataCollection[0].link,
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${datastoreToken}` },})
            if (response.status == 401) {
                res.status(401)
                throw new Error("Unable to access medical data")
            }
            else {
                res.contentType("application/pdf")
                res.setHeader( "Content-Disposition", "inline")
                res.status(200).send(response.data.content)
            }


        } catch (err) {
            res.status(500)
            throw new Error(err.toString())
        }
    }
})


//  @desc    Add patient data
//  @route   POST /api/patientdata
//  @access  Private
const addPatientData = asyncHandler(async (req, res) => {
    let fileUploaded = false
    if (!req.files || Object.keys(req.files).length === 0) {
        fileUploaded = false 
    }
    else {
        fileUploaded = true
        file = req.files.dataFile
        if (!fs.readdirSync(path.resolve(__dirname,'..')).includes('temp'))
            fs.mkdirSync(path.resolve(__dirname,'../temp'))
        uploadPath = path.resolve(__dirname,`../temp/${req.patient.id}_new.pdf`)
        file.mv(uploadPath, (err) => {
            if (err) {
                res.status(500)
                throw new Error('error in file upload')
            }
        })
    }
    const patientDataCollection = await PatientData.find({patient: req.patient.id})
    if (patientDataCollection.length == 0) {
        const newPath = fileUploaded ? path.resolve(__dirname,`../temp/${req.patient.id}_new.pdf`) : undefined
        const recordPath = path.resolve(__dirname,`../temp/${req.patient.id}_merged.pdf`)
        await createRecord(req.patient, recordPath, newPath)
        const pages = await countPages(recordPath)
        const fileBase64 = fs.readFileSync(recordPath).toString('base64')
        fs.unlinkSync(recordPath)
        const data = {
            "branch": "main",
            "commit_message": `Added PDF for patient ${req.patient.id}`,
            "actions": [{
                "action": "create",
                "file_path": `${req.patient.id}.pdf`,
                "content": fileBase64,
                "encoding": "base64",
                "author_email": "onitomed@gmail.com",
                "author_name": "Noorul Ali",
            },]
        } 
        await axios({
            method: 'post',
            url: datastoreUrl+'/repository/commits',
            data: data,
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${datastoreToken}` },}, (err,response) =>  {
                if (err) {
                    res.status(500)
                    throw new Error(err.toString())
                }
        })
        const dlink = `${datastoreUrl}/repository/files/${req.patient.id}%2Epdf?ref=main`
        const patientData = await PatientData.create({
            patient: req.patient,
            link: dlink,
            pages,
        })
        await markCover(req.patient)
        res.status(200).json(patientData)
        const directory = path.resolve(__dirname,'../temp')
        for (const file of fs.readdirSync(directory)) {
            if (file.includes(req.patient.id))
                fs.unlinkSync(path.resolve(directory,file))
        }
        
    }
    else {
        let pages
        try {
            if (!fs.readdirSync(path.resolve(__dirname,'..')).includes('temp')) {
                fs.mkdirSync(path.resolve(__dirname,'../temp'))
            }
            const oldPath = path.resolve(__dirname,`../temp/${req.patient.id}_old.pdf`)
            // Streamed straight to disk -- see downloadToFile's comment for
            // why this matters for memory, especially here where the
            // "old" file is the patient's whole accumulated record and
            // only grows over time.
            await downloadToFile(toRawFileUrl(patientDataCollection[0].link), oldPath, datastoreToken)
            if (fileUploaded) {
                const newPath = path.resolve(__dirname,`../temp/${req.patient.id}_new.pdf`)
                const mergedPath = path.resolve(__dirname,`../temp/${req.patient.id}_merged.pdf`)
                const patientDataIndex = await PatientDataIndex.findOne({ patient: req.patient.id })
                await mergePdfsWithQpdf(await pagesWithNewFile(newPath, oldPath, patientDataIndex?.cover), mergedPath)
                pages = await countPages(mergedPath)
                const fileBase64 = fs.readFileSync(mergedPath).toString('base64')
                fs.unlinkSync(mergedPath)
                const data = {
                    "branch": "main",
                    "commit_message": `Updated PDF for patient ${req.patient.id}`,
                    "actions": [{
                        "action": "update",
                        "file_path": `${req.patient.id}.pdf`,
                        "content": fileBase64,
                        "encoding": "base64",
                        "author_email": "onitomed@gmail.com",
                        "author_name": "Noorul Ali",
                    },]
                } 
                await axios({
                    method: 'post',
                    url: datastoreUrl+'/repository/commits',
                    data: data,
                    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${datastoreToken}` },}, (err,response) =>  {
                        if (err) {
                            res.status(500)
                            throw new Error(err.toString())
                        }
                })
            }
            
        } catch (err) {
            res.status(500)
            throw new Error(err.toString())
        }
        
        const patientData = await PatientData.findOneAndUpdate({patient: req.patient.id}, pages ? {updatedAt: Date.now, pages} : {updatedAt: Date.now}, {new: true})
        res.status(200).json(patientData)
        const directory = path.resolve(__dirname,'../temp')
        for (const file of fs.readdirSync(directory)) {
            if (file.includes(req.patient.id))
                fs.unlinkSync(path.resolve(directory,file))
          }
        
        
    }
        
})

//  @desc    Update patient data
//  @route   PUT /api/patientdata/:id
//  @access  Private
const updatePatientData = asyncHandler(async (req, res) => {
    const patientData = await PatientData.findById(req.params.id)

    if(!patientData) {
        res.status(400)
        throw new Error('Patient data object not found')
    }

    const updatedPatientData = await PatientData.findByIdAndUpdate(req.params.id, req.body, {
        new: true,
    })

    res.status(200).json(updatedPatientData)
})

// Removes a patient's merged record PDF from the datastore. A missing file is not an error.
const deleteRecordFile = async (patientId) => {
    try {
        await axios({
            method: 'post',
            url: datastoreUrl + '/repository/commits',
            data: {
                branch: 'main',
                commit_message: `Deleted PDF for patient ${patientId}`,
                actions: [{ action: 'delete', file_path: `${patientId}.pdf`, author_email: 'onitomed@gmail.com', author_name: 'Noorul Ali' }]
            },
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${datastoreToken}` },
        })
    } catch (error) {
        if (error.response?.status !== 400) throw error
    }
}

//  @desc    Delete patient data
//  @route   DELETE /api/patientdata
//  @access  Private
const deletePatientData = asyncHandler(async (req, res) => {
    const patientDataCollection = await PatientData.find({patient: req.patient.id})
    if (!patientDataCollection.length == 0) {
        const data = {
            "branch": "main",
            "commit_message": `Deleted PDF for patient ${req.patient.id}`,
            "actions": [{
                "action": "delete",
                "file_path": `${req.patient.id}.pdf`,
                "author_email": "onitomed@gmail.com",
                "author_name": "Noorul Ali",
            },]
        } 
        await axios({
            method: 'post',
            url: datastoreUrl+'/repository/commits',
            data: data,
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${datastoreToken}` },}, (err,response) =>  {
                if (err) {
                    res.status(500)
                    throw new Error(err.toString())
                }
        })
        const patientData = await PatientData.findOneAndDelete({patient: req.patient.id})
        res.status(200).json(patientData)
    }
    

    else {
        res.status(400)
        throw new Error('patient data not found')
    }

    
})

module.exports = {
    getPatientData,
    addPatientData,
    updatePatientData,
    deletePatientData,
    deleteRecordFile
}