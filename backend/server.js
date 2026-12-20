const express = require('express')
const path = require('path')
const swaggerUi = require('swagger-ui-express')
const { execFile } = require('child_process')

const dotenv = require('dotenv').config({ path: path.join(__dirname, 'config', 'config.env') })
const {errorHandler} = require('./middleware/errorMiddleware')
const connectDB = require('./config/db')
const swaggerDocument = require('./docs/apidocs.json');
const cors = require('cors')
const fileupload = require('express-fileupload')

const port = process.env.PORT || 5000

connectDB()

const app = express()
// Render sits in front of the app; trust its proxy so req.ip is the visitor's IP.
app.set('trust proxy', 1)

app.use(express.json())
app.use(express.urlencoded({ extended: false }))

app.use(cors({ exposedHeaders: ['ETag', 'Last-Modified'] }))
app.use(fileupload())


app.use('/api/users', require('./routes/userRoutes'))
app.use('/api/patientdata', require('./routes/patientDataRoutes'))
app.use('/api/patient', require('./routes/patientRoutes'))
app.use('/api/patientinfo', require('./routes/patientInfoRoutes'))
app.use('/api/meds', require('./routes/medsRoutes'))
app.use('/api/collection', require('./routes/collectionRoutes'))
app.use('/api/medicine-requests', require('./routes/medicineRequestRoutes'))
app.use('/view', require('./routes/viewPatientDataRoutes'))
app.use('/docs', swaggerUi.serve);
app.get('/docs', swaggerUi.setup(swaggerDocument));


app.use(errorHandler)

app.listen(port, () => {
    console.log(`Server started on port ${port}`)
    
    execFile('qpdf', ['--version'], (err, stdout) => {
        if (err) {
            console.error('qpdf not found on PATH -- PDF merges will fail:', err.message)
        } else {
            console.log('qpdf available:', stdout.split('\n')[0])
        }
    })
})
