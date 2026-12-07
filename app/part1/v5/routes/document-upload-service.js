const { randomUUID } = require('node:crypto')
const path = require('node:path')

const MAX_BATCH_SIZE = 20
const MAX_FILE_SIZE = 10 * 1024 * 1024
const mimeTypes = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png'
}
const invalidBatchMessage = 'The selected files could not be read. Select them again.'

const readUploadBatch = (body) => {
  if (body['_upload-files']) {
    let files
    try {
      files = JSON.parse(body['_upload-files'])
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return { error: invalidBatchMessage }
    }
    if (!Array.isArray(files) || files.some((file) => (
      !file || typeof file.name !== 'string' || !file.name.trim() ||
      !Number.isSafeInteger(file.size) || file.size < 0 ||
      typeof file.type !== 'string'
    ))) {
      return { error: invalidBatchMessage }
    }
    return { files }
  }

  const selected = body['_document-files']
  const names = Array.isArray(selected) ? selected : [selected]
  if (names.some((name) => name !== undefined && typeof name !== 'string')) {
    return { error: invalidBatchMessage }
  }
  return {
    files: names.filter((name) => typeof name === 'string' && name.trim()).map((name) => ({
      name: path.basename(name.replace(/\\/g, '/')),
      size: null,
      type: ''
    }))
  }
}

const getUploadDocuments = (data) => {
  if (!Array.isArray(data['uploaded-documents'])) data['uploaded-documents'] = []
  for (let index = data['uploaded-documents'].length - 1; index >= 0; index--) {
    if (data['uploaded-documents'][index].status === 'removed') {
      data['uploaded-documents'].splice(index, 1)
    }
  }
  for (const document of data['uploaded-documents']) {
    // Older draft sessions stored filenames without upload metadata.
    if (!document.id) {
      Object.assign(document, {
        id: randomUUID(),
        size: null,
        mimeType: '',
        uploadedAt: null,
        status: 'uploaded',
        failureReason: ''
      })
    }
  }
  return data['uploaded-documents']
}

const syncUploadedFileNames = (data) => {
  data['catch-cert-uploaded-files'] = getUploadDocuments(data)
    .filter((document) => document.status === 'uploaded')
    .map((document) => document.filename)
}

const addUploadBatch = (data, files, now = new Date(), simulateUpload = false) => {
  if (files.length > MAX_BATCH_SIZE) {
    return { error: 'Select no more than 20 files at a time' }
  }
  const documents = getUploadDocuments(data)
  const added = files.map((file) => {
    const extension = path.extname(file.name).toLowerCase()
    let failureReason = ''
    if (!mimeTypes[extension] || (file.type && file.type !== mimeTypes[extension])) {
      failureReason = 'The selected file must be a PDF, JPEG or PNG'
    } else if (file.size === 0) {
      failureReason = 'The selected file is empty. Select a file with content.'
    } else if (file.size > MAX_FILE_SIZE) {
      failureReason = 'File must be 10MB or smaller'
    }
    return {
      id: randomUUID(),
      filename: file.name,
      size: file.size,
      mimeType: file.type,
      uploadedAt: now.toISOString(),
      ...(simulateUpload ? {
        uploadTransitionEndsAt: now.getTime() + (failureReason ? 200 : 1000 + Math.floor(Math.random() * 2001))
      } : {}),
      status: failureReason ? 'failed' : 'uploaded',
      failureReason
    }
  })
  documents.push(...added)
  syncUploadedFileNames(data)
  return { added }
}

const formatUploadDate = (uploadedAt) => uploadedAt
  ? new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/London'
  }).format(new Date(uploadedAt)).replace(', ', ' ')
  : 'Not recorded'

const getUploadTableRows = (data, now = new Date()) => getUploadDocuments(data).map((document) => ({
  ...document,
  uploadTransitionEndsAt: document.uploadTransitionEndsAt > now.getTime() ? document.uploadTransitionEndsAt : undefined,
  statusLabel: document.status === 'uploaded' ? 'Uploaded' : 'Failed',
  statusClass: document.status === 'uploaded' ? 'govuk-tag--green' : 'govuk-tag--red',
  uploadedAtSortValue: document.uploadedAt ? Date.parse(document.uploadedAt) : -1,
  uploadedAtDisplay: formatUploadDate(document.uploadedAt)
}))

module.exports = {
  MAX_BATCH_SIZE,
  MAX_FILE_SIZE,
  readUploadBatch,
  getUploadDocuments,
  syncUploadedFileNames,
  addUploadBatch,
  formatUploadDate,
  getUploadTableRows
}
