//
// For guidance on how to create routes see:
// https://prototype-kit.service.gov.uk/docs/create-routes
//

const govukPrototypeKit = require('govuk-prototype-kit')
const fs = require('fs')
const path = require('path')
const mojFilters = require('@ministryofjustice/frontend/moj/filters/all.js')()
const basePath = '/part1/v5'
const mojFrontendPath = path.dirname(require.resolve('@ministryofjustice/frontend'))
const sessionDataDefaults = require('../data/session-data-defaults')
const {
  readUploadBatch,
  getUploadDocuments,
  syncUploadedFileNames,
  addUploadBatch,
  getUploadTableRows
} = require('./document-upload-service')
const originCountries = require('../data/origin-countries')
const portOfEntryOptions = require('../data/port-of-entry-options')
const chedPFishCommodityGroups = require('../data/commodities/ched-p-fish-commodities')
const viewsPath = path.join(__dirname, '..', 'views')
const router = govukPrototypeKit.requests.setupRouter(basePath)
govukPrototypeKit.requests.serveDirectory(basePath + '/assets', path.join(__dirname, '..', 'assets'))
govukPrototypeKit.requests.serveDirectory(basePath + '/moj-assets', mojFrontendPath)
govukPrototypeKit.views.addFilter('mojDate', mojFilters.mojDate)

const europeanCountryCodes = new Set([
  'AL', 'AD', 'AT', 'BY', 'BE', 'BA', 'BG', 'HR', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU', 'MT', 'MD', 'MC', 'ME', 'NL', 'MK', 'NO',
  'PL', 'PT', 'RO', 'RU', 'SM', 'RS', 'SK', 'SI', 'ES', 'SE', 'CH', 'UA', 'GB', 'VA', 'CY',
  'FO', 'GI', 'GG', 'JE', 'IM', 'SJ'
])

const countryExportOptions = originCountries.map((country) => ({
  ...country,
  isEuropean: europeanCountryCodes.has(country.regionCodePrefix)
}))

const getCountryExportRegion = (countryName) => {
  const country = originCountries.find(({ value }) => value === countryName)
  if (!country) {
    return ''
  }
  return europeanCountryCodes.has(country.regionCodePrefix) ? 'europe' : 'row'
}

const getSubmissionConfirmationSummary = (data) => {
  const manualSpecies = Array.isArray(data['species-list']) ? data['species-list'] : []
  const commodityDetails = Array.isArray(data['commodity-details-list']) ? data['commodity-details-list'] : []
  const scenarioDocuments = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const species = manualSpecies.length
    ? manualSpecies.map((item) => ({ name: item.name, weight: item.netWeight }))
    : commodityDetails.length
      ? commodityDetails.map((item) => ({ name: item.species, weight: item.weight }))
      : scenarioDocuments
        .filter((document) => document.documentType === 'Catch Certificate' && document.species)
        .map((document) => ({ name: document.species, weight: document.netCatchWeightKg }))

  const weights = species.map(({ weight }) => {
    const parsedWeight = Number.parseFloat(String(weight || '').replace(/,/g, '').replace(/[^\d.-]/g, ''))
    return Number.isFinite(parsedWeight) ? parsedWeight : null
  }).filter((weight) => weight !== null)

  const getDocumentReferences = (dataKey, documentType, referenceKeys) => {
    const documents = Array.isArray(data[dataKey]) ? data[dataKey] : []
    const manualReferences = documents.map((document) => document.reference).filter(Boolean)
    if (manualReferences.length) {
      return manualReferences
    }
    return scenarioDocuments
      .filter((document) => document.documentType === documentType)
      .map((document) => referenceKeys.map((key) => document[key]).find(Boolean))
      .filter(Boolean)
  }

  const catchReferences = getDocumentReferences('catch-certificates', 'Catch Certificate', ['certificateReference', 'referenceNumber', 'reference'])
  const processingReferences = getDocumentReferences('processing-statement', 'Processing Statement', ['processingStatementReference', 'referenceNumber', 'reference'])
  const resolvedCatchReferences = catchReferences.length
    ? catchReferences
    : (data['scenario-a-catch-certificate-reference'] ? [data['scenario-a-catch-certificate-reference']] : [])
  const resolvedProcessingReferences = processingReferences.length
    ? processingReferences
    : String(data['review-processing-storage-reference-numbers'] || '').split(';').map((reference) => reference.trim()).filter(Boolean)

  return {
    species,
    netWeight: weights.length
      ? weights.reduce((total, weight) => total + weight, 0).toLocaleString('en-GB', { maximumFractionDigits: 2 })
      : '',
    catchReferences: resolvedCatchReferences,
    catchReferencesVisible: resolvedCatchReferences.slice(0, 2),
    catchReferencesRemaining: resolvedCatchReferences.slice(2),
    processingReferences: resolvedProcessingReferences,
    processingReferencesVisible: resolvedProcessingReferences.slice(0, 2),
    processingReferencesRemaining: resolvedProcessingReferences.slice(2)
  }
}

const commoditySearchData = chedPFishCommodityGroups
  .map((commodity) => ({
    id: commodity.id,
    name: commodity.name,
    code: commodity.code,
    tariffCommodityCodes: commodity.tariffCommodityCodes,
    species: commodity.species.map((species) => ({
      id: species.id,
      label: species.label,
      commonName: species.commonName,
      faoCode: species.faoCode
    }))
  }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))

const fishCommoditySelections = chedPFishCommodityGroups.flatMap((commodity) => {
  return commodity.species.map((species) => ({
    id: species.id,
    commodityId: commodity.id,
    commodityCode: commodity.code,
    commodityName: commodity.name,
    tariffCommodityCodes: commodity.tariffCommodityCodes,
    faoCode: species.faoCode,
    commonName: species.commonName,
    scientificName: species.scientificName,
    productOptions: species.productOptions.map((option) => ({
      id: `${option.preservation.code}:${option.presentation.code}`,
      label: `${option.preservation.label}, ${option.presentation.label.toLowerCase()}`,
      preservation: option.preservation,
      presentation: option.presentation
    }))
  }))
})

const fishCommoditySelectionsById = new Map(
  fishCommoditySelections.map((selection) => [selection.id, selection])
)

const getFishCommoditySelections = (selectionIds) => {
  const ids = Array.isArray(selectionIds)
    ? selectionIds
    : (selectionIds ? [selectionIds] : [])

  return ids
    .map((selectionId) => fishCommoditySelectionsById.get(selectionId))
    .filter(Boolean)
}

router.use((req, res, next) => {
  const sessionKey = 'part1-v5'
  const sharedData = req.session.data && typeof req.session.data === 'object' ? req.session.data : {}
  if (!sharedData['__versioned-session-initialized']) {
    for (const key of Object.keys(req.session)) {
      if (/^part\d+-v\d+$/.test(key)) {
        delete req.session[key]
      }
    }
  }
  sharedData['__versioned-session-initialized'] = true

  if (!req.session[sessionKey]) {
    req.session[sessionKey] = structuredClone(sessionDataDefaults)
  }
  Object.defineProperty(req.session, 'data', {
    configurable: true,
    get: () => req.session[sessionKey],
    set: (value) => { req.session[sessionKey] = value }
  })
  res.locals.data = req.session[sessionKey]

  const end = res.end
  res.end = function (...args) {
    Object.defineProperty(req.session, 'data', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: sharedData
    })
    return end.apply(this, args)
  }

  res.locals.basePath = basePath

  const render = res.render.bind(res)
  res.render = (view, ...args) => {
    const localView = view.startsWith('part1/')
      ? path.join(viewsPath, view.slice('part1/'.length) + '.html')
      : view
    return render(localView, ...args)
  }

  const redirect = res.redirect.bind(res)
  res.redirect = (statusOrPath, pathOrUndefined) => {
    if (typeof statusOrPath === 'number') {
      const redirectPath = pathOrUndefined.startsWith('/') ? basePath + pathOrUndefined : pathOrUndefined
      return redirect(statusOrPath, redirectPath)
    }
    const redirectPath = statusOrPath.startsWith('/') ? basePath + statusOrPath : statusOrPath
    return redirect(redirectPath)
  }

  next()
})

const getMissingValues = (requiredValues, actualValues) => {
  const actualSet = new Set(actualValues)
  return requiredValues.filter((value) => !actualSet.has(value))
}

const sampleDocumentsPath = path.join(__dirname, '..', 'data', 'sample-documents')
const prototypeSeedDocuments = require('../data/prototype-seed-documents.json')
const importerDashboardConsignments = require('../data/importer-dashboard-consignments')
const {
  buildDraftSessionData,
  buildNotificationSpeciesGroups,
  filterAndSortConsignments,
  getDashboardFilters,
  getFilterOptions,
  getSummaryCards,
  getActiveFilterChips
} = require('./importer-dashboard-service')
const supportedExtractionVariants = new Set(['a', 'b'])
const reviewExtractionReturnPaths = new Set(['/review-extraction-a'])
const importerTimelineMonths = new Map([
  ['january', 0], ['february', 1], ['march', 2], ['april', 3], ['may', 4], ['june', 5],
  ['july', 6], ['august', 7], ['september', 8], ['october', 9], ['november', 10], ['december', 11]
])

const getImporterTimelineTimestamp = (value) => {
  const date = String(value || '').trim()
  const isoTimestamp = new Date(date)
  if (!Number.isNaN(isoTimestamp.getTime())) {
    return isoTimestamp.toISOString()
  }

  const match = date.match(/^(\d{1,2}) ([A-Za-z]+) (\d{4}) at (\d{2}):(\d{2})$/)
  if (!match) return ''

  const [, dayText, monthText, yearText, hourText, minuteText] = match
  const month = importerTimelineMonths.get(monthText.toLowerCase())
  if (month === undefined) return ''

  const parts = [Number(dayText), month, Number(yearText), Number(hourText), Number(minuteText)]
  const localTimestamp = new Date(Date.UTC(parts[2], parts[1], parts[0], parts[3], parts[4]))
  const londonDateFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const londonDateParts = Object.fromEntries(londonDateFormatter.formatToParts(localTimestamp).map(({ type, value: partValue }) => [type, partValue]))
  const londonAsUtc = Date.UTC(
    Number(londonDateParts.year),
    Number(londonDateParts.month) - 1,
    Number(londonDateParts.day),
    Number(londonDateParts.hour),
    Number(londonDateParts.minute)
  )
  const offset = londonAsUtc - localTimestamp.getTime()
  const timestamp = new Date(localTimestamp.getTime() - offset)
  const verifiedParts = Object.fromEntries(londonDateFormatter.formatToParts(timestamp).map(({ type, value: partValue }) => [type, partValue]))
  if (
    Number(verifiedParts.day) !== parts[0] ||
    Number(verifiedParts.month) - 1 !== parts[1] ||
    Number(verifiedParts.year) !== parts[2] ||
    Number(verifiedParts.hour) !== parts[3] ||
    Number(verifiedParts.minute) !== parts[4]
  ) {
    return ''
  }

  return timestamp.toISOString()
}

const buildImporterNotificationHistory = (consignment) => {
  const events = Array.isArray(consignment.timeline) ? [...consignment.timeline] : []
  if (!events.length) {
    events.push({
      date: consignment.submittedAt,
      text: consignment.status === 'draft' ? 'Draft saved' : 'Notification submitted'
    })
  }

  return events.reverse().map((event) => {
    const text = String(event.text || '').trim()
    const timestamp = getImporterTimelineTimestamp(event.date || event.timestamp)
    if (!text || !timestamp) {
      throw new Error(`Invalid notification history event for ${consignment.reference}`)
    }

    return {
      label: { text },
      byline: event.byline || {
        text: text === 'Notification submitted' || text === 'Draft saved' ? 'Importer' : 'Import notification service'
      },
      datetime: { timestamp, type: 'datetime' },
      text,
      ...(event.html ? { html: event.html } : {})
    }
  })
}

const normalizeReviewExtractionReturnPath = (value) => {
  if (typeof value !== 'string') return ''
  const trimmedValue = value.trim()
  if (!trimmedValue) return ''
  const normalizedPath = trimmedValue.startsWith('/') ? trimmedValue : '/' + trimmedValue
  return reviewExtractionReturnPaths.has(normalizedPath) ? normalizedPath : ''
}

const isExtractionJourney = (data) => Boolean(data && data['extraction-variant'])
const getDocumentsCompleteRedirect = (data) => isExtractionJourney(data) ? '/processing' : '/check-answers'

const upsertSummaryField = (fields, label, value) => {
  const nextFields = Array.isArray(fields) ? [...fields] : []
  const index = nextFields.findIndex((item) => item && item.field === label)
  const entry = { field: label, value: value || '', extracted: true }

  if (index >= 0) {
    nextFields[index] = { ...nextFields[index], ...entry }
    return nextFields
  }

  nextFields.push(entry)
  return nextFields
}

const listSampleDocumentFiles = () => {
  if (!fs.existsSync(sampleDocumentsPath)) {
    return []
  }

  return fs.readdirSync(sampleDocumentsPath)
    .filter((filename) => !filename.startsWith('.'))
    .sort()
}

const findSampleExtractionJsonFile = () => listSampleDocumentFiles().find((filename) => /-extraction_.*\.json$/i.test(filename))

const isCatchCertificateFile = (filename) => filename.toUpperCase().includes('CATCH.CC')

const isProcessingStatementFile = (filename) => filename.toUpperCase().includes('CATCH.PS')

const buildGeneratedDocumentReference = (prefix, count) => {
  const year = new Date().getFullYear()
  const paddedCount = String(count).padStart(4, '0')
  return prefix + '.' + year + '.' + paddedCount
}

const extractCatchCertificateReference = (filename) => {
  const withoutExtension = filename.replace(/\.[^/.]+$/, '')
  const explicitReferenceMatch = withoutExtension.match(/\bfor\s+(.+)$/i)
  if (explicitReferenceMatch && explicitReferenceMatch[1]) {
    return explicitReferenceMatch[1].trim()
  }
  return withoutExtension
}

const buildCatchCertificateReferenceEntries = (catchCertificateFiles) => catchCertificateFiles.map((filename) => ({
  filename,
  reference: extractCatchCertificateReference(filename)
}))

const getUploadedFilesFromRequest = (req, fieldName) => {
  const files = []

  if (Array.isArray(req.files)) {
    files.push(...req.files)
  } else if (req.files && Array.isArray(req.files[fieldName])) {
    files.push(...req.files[fieldName])
  } else if (req.files && req.files[fieldName]) {
    files.push(req.files[fieldName])
  } else if (req.file) {
    files.push(req.file)
  }

  return files.filter(Boolean)
}

const extractProcessingStatementCatchReferences = (filename) => {
  const references = []
  const pattern = /\(Exp\.\s*([^)]+)\)/gi
  let match = pattern.exec(filename)
  while (match) {
    if (match[1]) references.push(match[1].trim())
    match = pattern.exec(filename)
  }
  return references
}

const buildExtractionFieldLookup = (fields) => {
  const lookup = {}
  for (const field of fields || []) {
    if (!field || !field.fieldName || field.value === undefined || field.value === null) continue
    lookup[field.fieldName] = String(field.value).trim()
  }
  return lookup
}

const splitAddressForDisplay = (address) => {
  if (!address) return { line1: '', line2: '', town: '', postcode: '' }
  const parts = String(address).split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length <= 1) {
    return { line1: parts[0] || '', line2: '', town: '', postcode: '' }
  }
  const tail = parts[parts.length - 1]
  const postcodeMatch = tail.match(/([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|\d{4,6}[- ]?\d{0,4})$/i)
  const postcode = postcodeMatch ? postcodeMatch[1] : ''
  const town = postcode ? tail.replace(postcode, '').trim() : tail
  return {
    line1: parts[0] || '',
    line2: parts.length > 2 ? parts.slice(1, -1).join(', ') : '',
    town,
    postcode
  }
}

const getConfidenceTagClass = (confidence) => {
  if (confidence >= 90) return 'govuk-tag--green'
  if (confidence >= 70) return 'govuk-tag--yellow'
  return 'govuk-tag--red'
}

const getConfidenceLabel = (confidence) => {
  if (confidence >= 90) return 'High'
  if (confidence >= 70) return 'Medium'
  return 'Low'
}

const scenarioAStatusKeys = Object.freeze({
  complete: 'complete',
  needsReviewMediumConfidence: 'needs-review-medium-confidence',
  needsReviewLowConfidence: 'needs-review-low-confidence'
})

const getScenarioAStatusKey = (confidence) => {
  if (confidence >= 90) return scenarioAStatusKeys.complete
  if (confidence >= 70) return scenarioAStatusKeys.needsReviewMediumConfidence
  return scenarioAStatusKeys.needsReviewLowConfidence
}

const buildScenarioAStatusMeta = (statusKey) => {
  if (statusKey === scenarioAStatusKeys.complete) return { label: 'Complete', className: 'govuk-tag--green' }
  if (statusKey === scenarioAStatusKeys.needsReviewMediumConfidence) return { label: 'Needs review', className: 'govuk-tag--yellow' }
  if (statusKey === scenarioAStatusKeys.needsReviewLowConfidence) return { label: 'Needs review', className: 'govuk-tag--red' }
  throw new Error('Unsupported Scenario A status key: ' + statusKey)
}

const buildScenarioADocumentReference = (prefix, sequence) => {
  const year = new Date().getFullYear()
  return prefix + '.' + year + '.' + String(sequence).padStart(4, '0')
}

const buildScenarioADocumentTypeMetadata = (documentType) => {
  if (documentType === 'Catch Certificate') {
    return { prefix: 'CATCH.CC.IS', productCode: '03036390', processingReference: 'Not applicable' }
  }

  if (documentType === 'Processing Statement') {
    return { prefix: 'CATCH.PS.IS', productCode: '03036611', processingReferencePrefix: 'CATCH.PS.IS' }
  }

  if (documentType === 'Non-Manipulation Declaration') {
    return { prefix: 'CATCH.NMD.GB', productCode: '03038920', processingReference: 'Not applicable' }
  }

  return { prefix: 'SUPPORT.DOC.GB', productCode: 'Not available', processingReference: 'Not applicable' }
}

const parseScenarioAReviewDate = (value) => {
  const dateValue = String(value || '').trim()
  const partialDayFirstMatch = dateValue.match(/^(\d{0,2})\/(\d{0,2})\/(\d{0,4})$/)
  if (partialDayFirstMatch && partialDayFirstMatch.slice(1).some(Boolean)) {
    return { day: partialDayFirstMatch[1], month: partialDayFirstMatch[2], year: partialDayFirstMatch[3] }
  }

  const dayFirstMatch = dateValue.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (dayFirstMatch) {
    return { day: dayFirstMatch[1], month: dayFirstMatch[2], year: dayFirstMatch[3] }
  }

  const isoMatch = dateValue.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (isoMatch) {
    return { day: isoMatch[3], month: isoMatch[2], year: isoMatch[1] }
  }

  return { day: '', month: '', year: '' }
}

const createScenarioADetailSection = (
  key,
  title,
  confidenceLabel,
  confidenceTagClass,
  rows,
  editedHighConfidenceFieldKeys = [],
  manuallyUpdatedFieldKeys = [],
  manuallyAddedFieldKeys = [],
  originalFieldValues = {}
) => {
  const editedHighConfidenceFields = new Set(
    Array.isArray(editedHighConfidenceFieldKeys) ? editedHighConfidenceFieldKeys : []
  )
  const manuallyUpdatedFields = new Set(Array.isArray(manuallyUpdatedFieldKeys) ? manuallyUpdatedFieldKeys : [])
  const manuallyAddedFields = new Set(Array.isArray(manuallyAddedFieldKeys) ? manuallyAddedFieldKeys : [])

  return {
    key,
    title,
    confidenceLabel,
    confidenceTagClass,
    rows: rows.map((row) => {
      const fieldConfig = (scenarioASectionEditConfigs[key]?.fields || []).find((field) => (
        field.label.toLowerCase() === String(row.label || '').toLowerCase()
      ))
      const fieldKey = row.fieldKey || getScenarioAFieldKeyForRow(key, row.label)
      const hasEditedHighConfidence = Boolean(fieldKey && row.value && editedHighConfidenceFields.has(fieldKey))
      const fieldControl = fieldConfig?.reviewControl || fieldConfig?.control || 'input'
      const isMissing = !row.value
      const isManuallyUpdated = !isMissing && manuallyUpdatedFields.has(fieldKey)
      const isManuallyAdded = !isMissing && manuallyAddedFields.has(fieldKey)
      const originalValue = originalFieldValues[fieldKey] ?? row.value ?? ''
      const fieldConfidenceLabel = hasEditedHighConfidence || isManuallyUpdated || isManuallyAdded
        ? 'High'
        : (row.fieldConfidenceLabel || confidenceLabel)
      const fieldStatus = isManuallyAdded
        ? 'Manually added'
        : (isManuallyUpdated ? 'Manually updated' : (!isMissing && fieldConfidenceLabel === 'Low' ? 'Low confidence' : ''))
      const needsConfidenceCheck = fieldStatus === 'Low confidence'
      const describedBy = [
        isMissing ? `${fieldKey}-error` : null,
        fieldStatus ? `${fieldKey}-status` : null,
        fieldConfig?.hint ? `${fieldKey}-hint` : null
      ].filter(Boolean).join(' ')

      return {
        fieldKey,
        label: row.label,
        inputLabel: fieldConfig?.inputLabel || row.label,
        value: row.value || '',
        originalValue,
        fieldStatusLabel: isManuallyUpdated ? `Updated from: ${originalValue}` : fieldStatus,
        inputValue: fieldConfig?.suffix === 'kg'
          ? String(row.value || '').replace(/\s*kg$/i, '').trim()
          : row.value || '',
        fieldControl,
        inputType: fieldConfig?.inputType || 'text',
        inputWidth: fieldConfig?.width || '',
        suffix: fieldConfig?.suffix || '',
        hint: fieldConfig?.hint || '',
        rows: fieldConfig?.rows || 3,
        dateParts: fieldControl === 'date' ? parseScenarioAReviewDate(row.value) : null,
        errorMessage: fieldConfig?.errorMessage || `Enter ${String(fieldConfig?.inputLabel || row.label).toLowerCase()}`,
        describedBy,
        isMissing,
        fieldStatus,
        needsConfidenceCheck,
        fieldConfidenceLabel,
        fieldConfidenceTagClass: hasEditedHighConfidence ? 'govuk-tag--green' : (row.fieldConfidenceTagClass || confidenceTagClass)
      }
    })
  }
}

const getScenarioAFieldKeyForRow = (sectionKey, rowLabel) => {
  const sectionConfig = scenarioASectionEditConfigs[sectionKey]
  if (!sectionConfig || !Array.isArray(sectionConfig.fields)) return ''

  const matchingField = sectionConfig.fields.find((field) => field.label === rowLabel)
  return matchingField && matchingField.key ? matchingField.key : ''
}

const buildScenarioAExtractedFieldKey = (rowLabel, rowIndex) => {
  const normalizedLabel = String(rowLabel || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const labelPart = normalizedLabel || 'field'
  return 'extracted-field-' + String(rowIndex + 1).padStart(3, '0') + '-' + labelPart
}

const getScenarioAExtractedFieldControl = (rowLabel, rowValue) => {
  const normalizedLabel = String(rowLabel || '').toLowerCase()
  const valueLength = String(rowValue || '').length

  if (/address|details|context|date and time/.test(normalizedLabel) || valueLength > 80) {
    return { control: 'textarea', rows: 3 }
  }

  return { control: 'input' }
}

const scenarioASectionEditConfigs = {
  'additional-document-placeholder': {
    title: 'Additional document details',
    fields: [
      { key: 'additionalDocumentPlaceholder', label: 'Placeholder input', control: 'input' }
    ]
  },
  'transport-details-from-cc': {
    title: 'Transport details from CC',
    fields: [
      { key: 'portOfLanding', label: 'Port of Landing', control: 'input', width: '20' },
      { key: 'dateOfLanding', label: 'Date of Landing', control: 'input', reviewControl: 'date', hint: 'For example, 31 3 2026.' }
    ]
  },
  'catch-certificate-number': {
    title: 'Catch certificate number',
    fields: [
      { key: 'documentNumber', label: 'Document number', control: 'input', width: '20' },
      { key: 'validatingAuthorityName', label: 'Validating Authority Name', control: 'input', width: '30', hint: 'Enter the full name of the authority that issued the certificate.' },
      { key: 'validatingAuthorityAddress', label: 'Validating Authority Address', control: 'textarea', rows: 3, hint: 'Include the full address shown on the document.' }
    ]
  },
  species: {
    title: 'Species',
    fields: [
      { key: 'species', label: 'Species', control: 'input', width: '30' },
      { key: 'productCode', label: 'Product code', control: 'input', width: '10' }
    ]
  },
  'catch-area': {
    title: 'Catch area',
    fields: [
      { key: 'catchArea', label: 'Catch Area', control: 'input', width: '20', hint: 'Enter the FAO area and region shown on the certificate.', errorMessage: 'Enter a catch area' },
      { key: 'catchDateFrom', label: 'Catch Date from', control: 'input', reviewControl: 'date', hint: 'For example, 31 3 2026.', errorMessage: 'Enter the catch start date' },
      { key: 'catchDateTo', label: 'Catch Date to', control: 'input', reviewControl: 'date', hint: 'For example, 31 3 2026.', errorMessage: 'Enter the catch end date' }
    ]
  },
  'fishing-gear': {
    title: 'Fishing gear',
    fields: [
      { key: 'fishingLicenseNumber', label: 'Fishing License No.', control: 'input', width: '20' },
      { key: 'fishingGear', label: 'Fishing Gear', control: 'input', width: '20', hint: 'Enter the gear type or code shown on the certificate.' }
    ]
  },
  'weight-quantity': {
    title: 'Weight/quantity',
    fields: [
      { key: 'estimatedWeightToBeLandedKg', label: 'Estimated weight to be landed in kg', inputLabel: 'Estimated weight to be landed', control: 'input', width: '10', suffix: 'kg' },
      { key: 'netCatchWeightKg', label: 'Net catch weight in kg', inputLabel: 'Net catch weight', control: 'input', width: '10', suffix: 'kg' },
      { key: 'verifiedWeightLandedKg', label: 'Verified weight landed in kg', inputLabel: 'Verified weight landed', control: 'input', width: '10', suffix: 'kg' }
    ]
  },
  'vessel-id-and-flag-state': {
    title: 'Vessel ID and flag State',
    fields: [
      { key: 'vesselName', label: 'Vessel Name', control: 'input', width: '20' },
      { key: 'flagHomePortAndRegistrationNumber', label: 'Flag - home port and registration number', control: 'input', width: '30' },
      { key: 'callSign', label: 'Call sign', control: 'input', width: '10' },
      { key: 'imoNumberOrOtherUniqueIdentifier', label: 'IMO number or other unique identifier', control: 'input', width: '10' }
    ]
  },
  'exporter-details': {
    title: 'exporter details',
    fields: [
      { key: 'nameOfExporter', label: 'Name of Exporter', control: 'input', width: '30' },
      { key: 'exporterAddress', label: 'Exporter Address', control: 'textarea', rows: 3, hint: 'Include the full address shown on the document.' }
    ]
  },
  'importer-details': {
    title: 'Importer details',
    fields: [
      { key: 'importerCompany', label: 'Importer Company', control: 'input', width: '30' },
      { key: 'importerName', label: 'Importer Name', control: 'input', width: '20' },
      { key: 'importerAddress', label: 'Importer address', control: 'textarea', rows: 3, hint: 'Include the full address, including postcode and country.' },
      { key: 'importerEoriNumber', label: 'Importer EORI number', control: 'input', width: '20' },
      { key: 'importerContactDetails', label: 'Importer contact details', control: 'textarea', reviewControl: 'input', inputType: 'tel', width: '20', hint: 'Enter a contact telephone number.' }
    ]
  },
  'importer-agent-details': {
    title: 'Importer agent details',
    fields: [
      { key: 'importerRepresentativeCompany', label: 'Importer Representative Company', control: 'input', width: '30' },
      { key: 'importerRepresentativeName', label: 'Importer Representative Name', control: 'input', width: '20' },
      { key: 'importerRepresentativeAddress', label: 'Importer Representative address', control: 'textarea', rows: 3, hint: 'Include the full address, including postcode and country.' },
      { key: 'importerRepresentativeEoriNumber', label: 'Importer Representative EORI number', control: 'input', width: '20' },
      { key: 'importerRepresentativeContactDetails', label: 'Importer Representative contact details', control: 'textarea', reviewControl: 'input', inputType: 'tel', width: '20', hint: 'Enter a contact telephone number.' }
    ]
  },
  'importer-declaration': {
    title: 'Importer Declaration',
    fields: [
      { key: 'productDescription', label: 'Product Description', control: 'textarea', rows: 2 },
      { key: 'cnCode', label: 'CN code', control: 'input', width: '10', hint: 'Enter the commodity code shown on the document.' },
      { key: 'importerDeclarationNetWeightKg', label: 'Net weight in kg', inputLabel: 'Net weight', control: 'input', width: '10', suffix: 'kg' },
      { key: 'netFisheryProductWeightKg', label: 'Net fishery product weight in kg', inputLabel: 'Net fishery product weight', control: 'input', width: '10', suffix: 'kg' }
    ]
  },
  'transport-details': {
    title: 'Transport details',
    fields: [
      { key: 'transportName', label: 'Name', control: 'input', width: '30', hint: 'Enter the name of the person or organisation responsible for transport.' },
      { key: 'transportAddress', label: 'Address', control: 'textarea', rows: 3, hint: 'Include the full address shown on the transport document.' },
      { key: 'meansOfTransportUponArrival', label: 'Means of transport upon arrival', control: 'input', width: '20', hint: 'For example, vessel, aircraft or road vehicle.' },
      { key: 'transportDocumentReference', label: 'Transport document reference', control: 'input', width: '20', hint: 'Enter the bill of lading or other transport reference.' },
      { key: 'countryOfExportationPointOfDeparture', label: 'Country of exportation Port/airport/other point of departure', control: 'input', width: '30' },
      { key: 'pointOfDestination', label: 'Point of destination', control: 'input', width: '20' },
      { key: 'containerNumbers', label: 'Container Numbers', control: 'input', width: '20', hint: 'Separate multiple container numbers with a comma.' }
    ]
  },
  'storage-statement-reference-numbers': {
    title: 'Storage statement reference numbers',
    fields: [
      { key: 'storageStatementDocumentNumber', label: 'Document number', control: 'input', width: '20', hint: 'Enter the reference number shown on the storage statement.' }
    ]
  },
  'processing-statement-reference-numbers': {
    title: 'Processing statement reference numbers',
    fields: [
      { key: 'processingStatementReference', label: 'Document number', control: 'input', width: '20', hint: 'Enter the reference number shown on the processing statement.' }
    ]
  }
}

const scenarioASectionGroups = [
  {
    key: 'document-reference',
    title: 'Document reference',
    sections: ['catch-certificate-number']
  },
  {
    key: 'vessel-info',
    title: 'Vessel information',
    sections: ['vessel-id-and-flag-state']
  },
  {
    key: 'catch-details',
    title: 'Catch details',
    sections: ['species', 'catch-area', 'fishing-gear', 'weight-quantity']
  },
  {
    key: 'transport-arrival',
    title: 'Transport & arrival',
    sections: ['transport-details-from-cc', 'transport-details']
  },
  {
    key: 'exporter-info',
    title: 'Exporter information',
    sections: ['exporter-details']
  },
  {
    key: 'importer-info',
    title: 'Importer information',
    sections: ['importer-details', 'importer-agent-details']
  },
  {
    key: 'declaration',
    title: 'Declaration',
    sections: ['importer-declaration']
  }
]

const processingStatementSectionGroups = [
  {
    key: 'document-reference',
    title: 'Document reference',
    sections: ['processing-statement-reference-numbers']
  }
]

const nonManipulationSectionGroups = [
  {
    key: 'document-reference',
    title: 'Document reference',
    sections: ['storage-statement-reference-numbers']
  }
]

const getGroupForDocument = (documentType) => {
  if (documentType === 'Catch Certificate') {
    return scenarioASectionGroups
  } else if (documentType === 'Processing Statement') {
    return processingStatementSectionGroups
  } else if (documentType === 'Non-Manipulation Declaration') {
    return nonManipulationSectionGroups
  }
  return []
}

const getDetailSectionStatus = (section, document) => {
  const hasMissing = Array.isArray(section.rows) && section.rows.some((row) => row.isMissing)
  const hasLowConfidence = Array.isArray(section.rows) && section.rows.some((row) => !row.isMissing && row.fieldConfidenceLabel === 'Low')

  if (hasMissing) return { status: 'Missing information', tagClass: 'govuk-tag--red' }
  if (hasLowConfidence) return { status: 'Low confidence', tagClass: 'govuk-tag--yellow' }
  return { status: 'Completed', tagClass: 'govuk-tag--green' }
}

const getGroupStatus = (group, document) => {
  if (!Array.isArray(document.detailSections)) {
    return { status: 'Completed', tagClass: 'govuk-tag--green' }
  }

  const groupSections = document.detailSections.filter((section) => group.sections.includes(section.key))
  const statuses = groupSections.map((section) => getDetailSectionStatus(section, document))

  const hasMissing = statuses.some((s) => s.status === 'Missing information')
  const hasLowConfidence = statuses.some((s) => s.status === 'Low confidence')

  if (hasMissing) return { status: 'Missing information', tagClass: 'govuk-tag--red' }
  if (hasLowConfidence) return { status: 'Low confidence', tagClass: 'govuk-tag--yellow' }
  return { status: 'Completed', tagClass: 'govuk-tag--green' }
}

const buildGroupSummary = (group, document) => {
  if (!Array.isArray(document.detailSections)) {
    return ''
  }

  const groupSections = document.detailSections.filter((section) => group.sections.includes(section.key))
  const missingFields = []
  const lowConfidenceFields = []

  groupSections.forEach((section) => {
    if (Array.isArray(section.rows)) {
      section.rows.forEach((row) => {
        if (row.isMissing) {
          missingFields.push(row.label)
        } else if (row.fieldConfidenceLabel === 'Low') {
          lowConfidenceFields.push(row.label)
        }
      })
    }
  })

  const summaryParts = []
  if (missingFields.length > 0) {
    summaryParts.push(`${missingFields.length} missing`)
  }
  if (lowConfidenceFields.length > 0) {
    summaryParts.push(`${lowConfidenceFields.length} low confidence`)
  }

  return summaryParts.join(', ')
}

const getPreviousAndNextGroupKeys = (currentGroupKey, applicableGroups) => {
  const groupKeys = applicableGroups.map((g) => g.key)
  const currentIndex = groupKeys.indexOf(currentGroupKey)

  if (currentIndex === -1) {
    return { previousKey: null, nextKey: null }
  }

  return {
    previousKey: currentIndex > 0 ? groupKeys[currentIndex - 1] : null,
    nextKey: currentIndex < groupKeys.length - 1 ? groupKeys[currentIndex + 1] : null
  }
}

const buildScenarioADocumentPresentation = (document) => {
  const confidenceLabel = document.extractionConfidenceLabel
  const confidenceTagClass = document.extractionConfidenceTagClass
  const processingReferenceValue = document.processingStatementReference || 'Missing'
  const editedHighConfidenceFieldKeys = Array.isArray(document.editedHighConfidenceFieldKeys)
    ? document.editedHighConfidenceFieldKeys
    : []
  const manuallyUpdatedFieldKeys = Array.isArray(document.manuallyUpdatedFieldKeys)
    ? document.manuallyUpdatedFieldKeys
    : []
  const manuallyAddedFieldKeys = Array.isArray(document.manuallyAddedFieldKeys)
    ? document.manuallyAddedFieldKeys
    : []
  const lowConfidenceFieldKeys = new Set(Array.isArray(document.lowConfidenceFieldKeys) ? document.lowConfidenceFieldKeys : [])

  const createDetailSection = (key, title, rows) => {
    const rowsWithFieldConfidence = rows.map((row) => {
      const fieldKey = row.fieldKey || getScenarioAFieldKeyForRow(key, row.label)
      const isLowConfidence = lowConfidenceFieldKeys.has(fieldKey)
      return {
        ...row,
        fieldConfidenceLabel: row.fieldConfidenceLabel || (isLowConfidence ? 'Low' : 'High'),
        fieldConfidenceTagClass: row.fieldConfidenceTagClass || (isLowConfidence ? 'govuk-tag--yellow' : 'govuk-tag--green')
      }
    })
    return createScenarioADetailSection(
      key,
      title,
      confidenceLabel,
      confidenceTagClass,
      rowsWithFieldConfidence,
      editedHighConfidenceFieldKeys,
      manuallyUpdatedFieldKeys,
      manuallyAddedFieldKeys,
      document.originalFieldValues
    )
  }

  const allDetailSections = [
    createDetailSection('transport-details-from-cc', 'Transport details from CC', [
      { label: 'Port of Landing', value: document.portOfLanding },
      { label: 'Date of Landing', value: document.dateOfLanding }
    ]),
    createDetailSection('catch-certificate-number', 'Catch certificate number', [
      { label: 'Document number', value: document.documentNumber },
      { label: 'Validating Authority Name', value: document.validatingAuthorityName },
      { label: 'Validating Authority Address', value: document.validatingAuthorityAddress }
    ]),
    createDetailSection('species', 'Species', [
      { label: 'Species', value: document.species },
      { label: 'Product code', value: document.productCode }
    ]),
    createDetailSection('catch-area', 'Catch area', [
      { label: 'Catch Area', value: document.catchArea },
      { label: 'Catch Date from', value: document.catchDateFrom },
      { label: 'Catch Date to', value: document.catchDateTo }
    ]),
    createDetailSection('fishing-gear', 'Fishing gear', [
      { label: 'Fishing License No.', value: document.fishingLicenseNumber },
      { label: 'Fishing Gear', value: document.fishingGear }
    ]),
    createDetailSection('weight-quantity', 'Weight/quantity', [
      { label: 'Estimated weight to be landed in kg', value: document.estimatedWeightToBeLandedKg },
      { label: 'Net catch weight in kg', value: document.netCatchWeightKg },
      { label: 'Verified weight landed in kg', value: document.verifiedWeightLandedKg }
    ]),
    createDetailSection('vessel-id-and-flag-state', 'Vessel ID and flag State', [
      { label: 'Vessel Name', value: document.vesselName },
      { label: 'Flag - home port and registration number', value: document.flagHomePortAndRegistrationNumber },
      { label: 'Call sign', value: document.callSign },
      { label: 'IMO number or other unique identifier', value: document.imoNumberOrOtherUniqueIdentifier }
    ]),
    createDetailSection('exporter-details', 'exporter details', [
      { label: 'Name of Exporter', value: document.nameOfExporter },
      { label: 'Exporter Address', value: document.exporterAddress }
    ]),
    createDetailSection('importer-details', 'Importer details', [
      { label: 'Importer Company', value: document.importerCompany },
      { label: 'Importer Name', value: document.importerName },
      { label: 'Importer address', value: document.importerAddress },
      { label: 'Importer EORI number', value: document.importerEoriNumber },
      { label: 'Importer contact details', value: document.importerContactDetails }
    ]),
    createDetailSection('importer-agent-details', 'Importer agent details', [
      { label: 'Importer Representative Company', value: document.importerRepresentativeCompany },
      { label: 'Importer Representative Name', value: document.importerRepresentativeName },
      { label: 'Importer Representative address', value: document.importerRepresentativeAddress },
      { label: 'Importer Representative EORI number', value: document.importerRepresentativeEoriNumber },
      { label: 'Importer Representative contact details', value: document.importerRepresentativeContactDetails }
    ]),
    createDetailSection('importer-declaration', 'Importer Declaration', [
      { label: 'Product Description', value: document.productDescription },
      { label: 'CN code', value: document.cnCode },
      { label: 'Net weight in kg', value: document.importerDeclarationNetWeightKg },
      { label: 'Net fishery product weight in kg', value: document.netFisheryProductWeightKg }
    ]),
    createDetailSection('transport-details', 'Transport details', [
      { label: 'Name', value: document.transportName },
      { label: 'Address', value: document.transportAddress },
      { label: 'Means of transport upon arrival', value: document.meansOfTransportUponArrival },
      { label: 'Transport document reference', value: document.transportDocumentReference },
      { label: 'Country of exportation Port/airport/other point of departure', value: document.countryOfExportationPointOfDeparture },
      { label: 'Point of destination', value: document.pointOfDestination },
      { label: 'Container Numbers', value: document.containerNumbers }
    ]),
    createDetailSection('storage-statement-reference-numbers', 'Storage statement reference numbers', [
      { label: 'Document number', value: document.storageStatementDocumentNumber }
    ]),
    createDetailSection('processing-statement-reference-numbers', 'Processing statement reference numbers', [
      { label: 'Document number', value: document.processingStatementReference }
    ])
  ]

  let detailSections = allDetailSections
  if (document.documentType === 'Catch Certificate') {
    detailSections = allDetailSections.filter((section) => section.key !== 'storage-statement-reference-numbers' && section.key !== 'processing-statement-reference-numbers')
  } else if (document.documentType === 'Processing Statement') {
    detailSections = allDetailSections.filter((section) => section.key === 'processing-statement-reference-numbers')
  } else if (document.documentType === 'Non-Manipulation Declaration') {
    detailSections = allDetailSections.filter((section) => section.key === 'storage-statement-reference-numbers')
  } else if (document.documentType === 'Additional document') {
    detailSections = []
  }

  return {
    summaryFields: [
      { label: 'Document type', value: document.documentType, confidence: confidenceLabel, confidenceTagClass },
      { label: 'Document number', value: document.documentNumber, confidence: confidenceLabel, confidenceTagClass },
      { label: 'Vessel Name', value: document.vesselName || 'Missing', confidence: document.vesselName ? confidenceLabel : 'Missing', confidenceTagClass: document.vesselName ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Species', value: document.species || 'Missing', confidence: document.species ? confidenceLabel : 'Missing', confidenceTagClass: document.species ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Catch Area', value: document.catchArea || 'Missing', confidence: document.catchArea ? confidenceLabel : 'Missing', confidenceTagClass: document.catchArea ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Net catch weight in kg', value: document.netCatchWeightKg || 'Missing', confidence: document.netCatchWeightKg ? confidenceLabel : 'Missing', confidenceTagClass: document.netCatchWeightKg ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Importer Company', value: document.importerCompany || 'Missing', confidence: document.importerCompany ? confidenceLabel : 'Missing', confidenceTagClass: document.importerCompany ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Document number (Processing statement)', value: processingReferenceValue, confidence: document.processingStatementReference ? confidenceLabel : 'Missing', confidenceTagClass: document.processingStatementReference ? confidenceTagClass : 'govuk-tag--red' },
      { label: 'Extraction confidence', value: document.extractionConfidence + '%', confidence: confidenceLabel, confidenceTagClass }
    ],
    detailSections
  }
}

const createScenarioADocument = (index, documentType, confidence, seedData) => {
  const metadata = buildScenarioADocumentTypeMetadata(documentType)
  const sequence = index + 1
  const referenceNumber = buildScenarioADocumentReference(metadata.prefix, sequence)
  const reference = 'DOC-' + String(sequence).padStart(3, '0')
  const statusKey = getScenarioAStatusKey(confidence)
  const status = buildScenarioAStatusMeta(statusKey)
  const confidenceLabel = getConfidenceLabel(confidence)
  const confidenceTagClass = getConfidenceTagClass(confidence)
  const vesselName = seedData['scenario-a-vessel-name'] || 'FV Nordic Star'
  const flagState = seedData['scenario-a-flag-state'] || 'Iceland (IS)'
  const species = seedData['scenario-a-species'] || 'Atlantic cod (Gadus morhua)'
  const scientificName = 'Gadus morhua'
  const catchArea = seedData['scenario-a-catch-area'] || 'FAO Area 27, Northeast Atlantic'
  const catchDates = seedData['scenario-a-catch-date'] || '11/01/2026 to 18/01/2026'
  const netWeight = seedData['scenario-a-net-weight'] || '2,450 kg'
  const catchDateFrom = catchDates.split(' to ')[0] || ''
  const catchDateTo = catchDates.split(' to ')[1] || ''
  const importerName = seedData['importer-name'] || 'Nordic Sea Imports Ltd'
  const exporterName = seedData['scenario-a-exporter-name'] || 'Samherji Export Ltd'
  const transportReference = 'SHIP-REF-RKV-GB-' + String(sequence).padStart(4, '0')
  const storageStatementReference = 'CATCH.ST.GB.' + String(new Date().getFullYear()) + '.' + String(2000 + sequence).padStart(4, '0')
  const processingReference = documentType === 'Processing Statement'
    ? buildScenarioADocumentReference(metadata.processingReferencePrefix, 1100 + sequence)
    : 'Not applicable'
  const totalFields = 44
  const fieldsExtractedByStatus = {
    [scenarioAStatusKeys.complete]: 44,
    [scenarioAStatusKeys.needsReviewMediumConfidence]: 36,
    [scenarioAStatusKeys.needsReviewLowConfidence]: 12
  }
  const fieldsExtracted = fieldsExtractedByStatus[statusKey]

  const baseRows = {
    documentType,
    certificateReference: referenceNumber,
    portOfLanding: seedData['scenario-a-port-of-landing'] || 'Hull',
    dateOfLanding: seedData['scenario-a-date-of-landing'] || '25/01/2026',
    validatingAuthorityName: 'Directorate of Fisheries, Iceland',
    validatingAuthorityAddress: 'Skulagata 4, 101 Reykjavik, Iceland',
    vesselName,
    flagState,
    flagHomePortAndRegistrationNumber: 'Iceland - Reykjavik - REY-88412',
    callSign: 'TFNS',
    imoNumberOrOtherUniqueIdentifier: 'IMO 9321487',
    species,
    scientificName,
    productCode: metadata.productCode,
    catchDateFrom,
    catchDateTo,
    catchArea,
    catchDates,
    fishingLicenseNumber: 'IS-FL-88412',
    fishingGear: 'Bottom trawl',
    estimatedWeightToBeLandedKg: netWeight,
    netCatchWeightKg: netWeight,
    verifiedWeightLandedKg: netWeight,
    importerCompany: importerName,
    importerName: 'Alex Reid',
    importerAddress: '1 Dockside Way, Hull, HU1 2AB',
    importerEoriNumber: 'GB123456789000',
    importerContactDetails: '+44 20 7946 0123, imports@nordicsea.example',
    importerRepresentativeCompany: 'Harbor Trade Agents Ltd',
    importerRepresentativeName: 'Mia Johnson',
    importerRepresentativeAddress: '20 Quay Street, Hull, HU1 2LT',
    importerRepresentativeEoriNumber: 'GB987654321000',
    importerRepresentativeContactDetails: '+44 20 7000 9000, agent@harbortrade.example',
    productDescription: 'Frozen cod fillets',
    cnCode: metadata.productCode,
    importerDeclarationNetWeightKg: netWeight,
    netFisheryProductWeightKg: '2,300 kg',
    nameOfExporter: exporterName,
    exporterAddress: 'Harbour Road 12, Reykjavik, Iceland',
    transportName: 'North Sea Cargo Lines',
    transportAddress: 'Dock 5, Reykjavik Port, Iceland',
    meansOfTransportUponArrival: 'Container vessel',
    transportDocumentReference: transportReference,
    countryOfExportationPointOfDeparture: 'Iceland - Reykjavik Port',
    pointOfDestination: 'Hull Port, United Kingdom',
    containerNumbers: 'MSCU1234567',
    storageStatementDocumentNumber: storageStatementReference,
    processingReference,
    transportReference
  }

  if (statusKey === scenarioAStatusKeys.needsReviewLowConfidence) {
    baseRows.validatingAuthorityName = ''
    baseRows.validatingAuthorityAddress = ''
    baseRows.catchArea = ''
    baseRows.catchDateFrom = ''
    baseRows.catchDateTo = ''
    baseRows.catchDates = ''
    baseRows.fishingLicenseNumber = ''
    baseRows.netCatchWeightKg = ''
    baseRows.verifiedWeightLandedKg = ''
    baseRows.callSign = ''
    baseRows.imoNumberOrOtherUniqueIdentifier = ''
    baseRows.nameOfExporter = ''
    baseRows.exporterAddress = ''
    baseRows.importerEoriNumber = ''
    baseRows.importerContactDetails = ''
    baseRows.importerRepresentativeEoriNumber = ''
    baseRows.importerRepresentativeContactDetails = ''
    baseRows.productDescription = ''
    baseRows.cnCode = ''
    baseRows.importerDeclarationNetWeightKg = ''
    baseRows.netFisheryProductWeightKg = ''
    baseRows.transportDocumentReference = ''
    baseRows.countryOfExportationPointOfDeparture = ''
    baseRows.containerNumbers = ''
    baseRows.storageStatementDocumentNumber = ''
    baseRows.processingReference = ''
    baseRows.transportReference = ''
  }

  const baseDocument = {
    id: 'doc-' + sequence,
    reference,
    documentNumber: referenceNumber,
    documentType,
    referenceNumber,
    species,
    scientificName,
    vessel: vesselName,
    vesselName: baseRows.vesselName,
    flagState,
    flagHomePortAndRegistrationNumber: baseRows.flagHomePortAndRegistrationNumber,
    callSign: baseRows.callSign,
    imoNumberOrOtherUniqueIdentifier: baseRows.imoNumberOrOtherUniqueIdentifier,
    catchArea,
    catchDateFrom: baseRows.catchDateFrom,
    catchDateTo: baseRows.catchDateTo,
    portOfLanding: baseRows.portOfLanding,
    dateOfLanding: baseRows.dateOfLanding,
    validatingAuthorityName: baseRows.validatingAuthorityName,
    validatingAuthorityAddress: baseRows.validatingAuthorityAddress,
    fishingLicenseNumber: baseRows.fishingLicenseNumber,
    fishingGear: baseRows.fishingGear,
    extractionConfidence: confidence,
    extractionConfidenceLabel: confidenceLabel,
    extractionConfidenceTagClass: confidenceTagClass,
    fieldsExtracted,
    totalFields,
    fieldsExtractedDisplay: fieldsExtracted + '/' + totalFields,
    statusKey,
    statusLabel: status.label,
    statusTagClass: status.className,
    productCode: baseRows.productCode,
    catchDates: baseRows.catchDates,
    catchNetWeight: baseRows.netCatchWeightKg,
    estimatedWeightToBeLandedKg: baseRows.estimatedWeightToBeLandedKg,
    netCatchWeightKg: baseRows.netCatchWeightKg,
    verifiedWeightLandedKg: baseRows.verifiedWeightLandedKg,
    importerCompany: baseRows.importerCompany,
    importerName: baseRows.importerName,
    importerAddress: baseRows.importerAddress,
    importerEoriNumber: baseRows.importerEoriNumber,
    importerContactDetails: baseRows.importerContactDetails,
    importerRepresentativeCompany: baseRows.importerRepresentativeCompany,
    importerRepresentativeName: baseRows.importerRepresentativeName,
    importerRepresentativeAddress: baseRows.importerRepresentativeAddress,
    importerRepresentativeEoriNumber: baseRows.importerRepresentativeEoriNumber,
    importerRepresentativeContactDetails: baseRows.importerRepresentativeContactDetails,
    productDescription: baseRows.productDescription,
    cnCode: baseRows.cnCode,
    importerDeclarationNetWeightKg: baseRows.importerDeclarationNetWeightKg,
    netFisheryProductWeightKg: baseRows.netFisheryProductWeightKg,
    importerDetails: baseRows.importerCompany,
    nameOfExporter: baseRows.nameOfExporter,
    exporterAddress: baseRows.exporterAddress,
    exporterDetails: baseRows.nameOfExporter,
    processingStatementReference: baseRows.processingReference,
    transportName: baseRows.transportName,
    transportAddress: baseRows.transportAddress,
    meansOfTransportUponArrival: baseRows.meansOfTransportUponArrival,
    transportDocumentReference: baseRows.transportDocumentReference,
    countryOfExportationPointOfDeparture: baseRows.countryOfExportationPointOfDeparture,
    pointOfDestination: baseRows.pointOfDestination,
    containerNumbers: baseRows.containerNumbers,
    storageStatementDocumentNumber: baseRows.storageStatementDocumentNumber,
    shipmentTransportReference: baseRows.transportReference,
    additionalDocumentPlaceholder: 'Placeholder value'
  }

  return {
    ...baseDocument,
    ...buildScenarioADocumentPresentation(baseDocument)
  }
}

const applyScenarioADocumentOverride = (document, override = null) => {
  if (!override || typeof override !== 'object') return document

  const updatedDocument = {
    ...document,
    documentType: Object.prototype.hasOwnProperty.call(override, 'documentType') ? override.documentType : document.documentType,
    documentNumber: Object.prototype.hasOwnProperty.call(override, 'documentNumber') ? override.documentNumber : document.documentNumber,
    referenceNumber: Object.prototype.hasOwnProperty.call(override, 'documentNumber') ? override.documentNumber : document.referenceNumber,
    portOfLanding: Object.prototype.hasOwnProperty.call(override, 'portOfLanding') ? override.portOfLanding : document.portOfLanding,
    dateOfLanding: Object.prototype.hasOwnProperty.call(override, 'dateOfLanding') ? override.dateOfLanding : document.dateOfLanding,
    validatingAuthorityName: Object.prototype.hasOwnProperty.call(override, 'validatingAuthorityName') ? override.validatingAuthorityName : document.validatingAuthorityName,
    validatingAuthorityAddress: Object.prototype.hasOwnProperty.call(override, 'validatingAuthorityAddress') ? override.validatingAuthorityAddress : document.validatingAuthorityAddress,
    vessel: Object.prototype.hasOwnProperty.call(override, 'vessel') ? override.vessel : document.vessel,
    vesselName: Object.prototype.hasOwnProperty.call(override, 'vesselName') ? override.vesselName : document.vesselName,
    flagState: Object.prototype.hasOwnProperty.call(override, 'flagState') ? override.flagState : document.flagState,
    flagHomePortAndRegistrationNumber: Object.prototype.hasOwnProperty.call(override, 'flagHomePortAndRegistrationNumber') ? override.flagHomePortAndRegistrationNumber : document.flagHomePortAndRegistrationNumber,
    callSign: Object.prototype.hasOwnProperty.call(override, 'callSign') ? override.callSign : document.callSign,
    imoNumberOrOtherUniqueIdentifier: Object.prototype.hasOwnProperty.call(override, 'imoNumberOrOtherUniqueIdentifier') ? override.imoNumberOrOtherUniqueIdentifier : document.imoNumberOrOtherUniqueIdentifier,
    species: Object.prototype.hasOwnProperty.call(override, 'species') ? override.species : document.species,
    scientificName: Object.prototype.hasOwnProperty.call(override, 'scientificName') ? override.scientificName : document.scientificName,
    productCode: Object.prototype.hasOwnProperty.call(override, 'productCode') ? override.productCode : document.productCode,
    catchArea: Object.prototype.hasOwnProperty.call(override, 'catchArea') ? override.catchArea : document.catchArea,
    catchDateFrom: Object.prototype.hasOwnProperty.call(override, 'catchDateFrom') ? override.catchDateFrom : document.catchDateFrom,
    catchDateTo: Object.prototype.hasOwnProperty.call(override, 'catchDateTo') ? override.catchDateTo : document.catchDateTo,
    catchDates: Object.prototype.hasOwnProperty.call(override, 'catchDates') ? override.catchDates : document.catchDates,
    catchNetWeight: Object.prototype.hasOwnProperty.call(override, 'catchNetWeight') ? override.catchNetWeight : document.catchNetWeight,
    fishingLicenseNumber: Object.prototype.hasOwnProperty.call(override, 'fishingLicenseNumber') ? override.fishingLicenseNumber : document.fishingLicenseNumber,
    fishingGear: Object.prototype.hasOwnProperty.call(override, 'fishingGear') ? override.fishingGear : document.fishingGear,
    estimatedWeightToBeLandedKg: Object.prototype.hasOwnProperty.call(override, 'estimatedWeightToBeLandedKg') ? override.estimatedWeightToBeLandedKg : document.estimatedWeightToBeLandedKg,
    netCatchWeightKg: Object.prototype.hasOwnProperty.call(override, 'netCatchWeightKg') ? override.netCatchWeightKg : document.netCatchWeightKg,
    verifiedWeightLandedKg: Object.prototype.hasOwnProperty.call(override, 'verifiedWeightLandedKg') ? override.verifiedWeightLandedKg : document.verifiedWeightLandedKg,
    importerCompany: Object.prototype.hasOwnProperty.call(override, 'importerCompany') ? override.importerCompany : document.importerCompany,
    importerName: Object.prototype.hasOwnProperty.call(override, 'importerName') ? override.importerName : document.importerName,
    importerAddress: Object.prototype.hasOwnProperty.call(override, 'importerAddress') ? override.importerAddress : document.importerAddress,
    importerEoriNumber: Object.prototype.hasOwnProperty.call(override, 'importerEoriNumber') ? override.importerEoriNumber : document.importerEoriNumber,
    importerContactDetails: Object.prototype.hasOwnProperty.call(override, 'importerContactDetails') ? override.importerContactDetails : document.importerContactDetails,
    importerRepresentativeCompany: Object.prototype.hasOwnProperty.call(override, 'importerRepresentativeCompany') ? override.importerRepresentativeCompany : document.importerRepresentativeCompany,
    importerRepresentativeName: Object.prototype.hasOwnProperty.call(override, 'importerRepresentativeName') ? override.importerRepresentativeName : document.importerRepresentativeName,
    importerRepresentativeAddress: Object.prototype.hasOwnProperty.call(override, 'importerRepresentativeAddress') ? override.importerRepresentativeAddress : document.importerRepresentativeAddress,
    importerRepresentativeEoriNumber: Object.prototype.hasOwnProperty.call(override, 'importerRepresentativeEoriNumber') ? override.importerRepresentativeEoriNumber : document.importerRepresentativeEoriNumber,
    importerRepresentativeContactDetails: Object.prototype.hasOwnProperty.call(override, 'importerRepresentativeContactDetails') ? override.importerRepresentativeContactDetails : document.importerRepresentativeContactDetails,
    productDescription: Object.prototype.hasOwnProperty.call(override, 'productDescription') ? override.productDescription : document.productDescription,
    cnCode: Object.prototype.hasOwnProperty.call(override, 'cnCode') ? override.cnCode : document.cnCode,
    importerDeclarationNetWeightKg: Object.prototype.hasOwnProperty.call(override, 'importerDeclarationNetWeightKg') ? override.importerDeclarationNetWeightKg : document.importerDeclarationNetWeightKg,
    netFisheryProductWeightKg: Object.prototype.hasOwnProperty.call(override, 'netFisheryProductWeightKg') ? override.netFisheryProductWeightKg : document.netFisheryProductWeightKg,
    nameOfExporter: Object.prototype.hasOwnProperty.call(override, 'nameOfExporter') ? override.nameOfExporter : document.nameOfExporter,
    exporterAddress: Object.prototype.hasOwnProperty.call(override, 'exporterAddress') ? override.exporterAddress : document.exporterAddress,
    transportName: Object.prototype.hasOwnProperty.call(override, 'transportName') ? override.transportName : document.transportName,
    transportAddress: Object.prototype.hasOwnProperty.call(override, 'transportAddress') ? override.transportAddress : document.transportAddress,
    meansOfTransportUponArrival: Object.prototype.hasOwnProperty.call(override, 'meansOfTransportUponArrival') ? override.meansOfTransportUponArrival : document.meansOfTransportUponArrival,
    transportDocumentReference: Object.prototype.hasOwnProperty.call(override, 'transportDocumentReference') ? override.transportDocumentReference : document.transportDocumentReference,
    countryOfExportationPointOfDeparture: Object.prototype.hasOwnProperty.call(override, 'countryOfExportationPointOfDeparture') ? override.countryOfExportationPointOfDeparture : document.countryOfExportationPointOfDeparture,
    pointOfDestination: Object.prototype.hasOwnProperty.call(override, 'pointOfDestination') ? override.pointOfDestination : document.pointOfDestination,
    containerNumbers: Object.prototype.hasOwnProperty.call(override, 'containerNumbers') ? override.containerNumbers : document.containerNumbers,
    storageStatementDocumentNumber: Object.prototype.hasOwnProperty.call(override, 'storageStatementDocumentNumber') ? override.storageStatementDocumentNumber : document.storageStatementDocumentNumber,
    additionalDocumentPlaceholder: Object.prototype.hasOwnProperty.call(override, 'additionalDocumentPlaceholder') ? override.additionalDocumentPlaceholder : document.additionalDocumentPlaceholder,
    importerDetails: Object.prototype.hasOwnProperty.call(override, 'importerDetails') ? override.importerDetails : document.importerDetails,
    exporterDetails: Object.prototype.hasOwnProperty.call(override, 'exporterDetails') ? override.exporterDetails : document.exporterDetails,
    processingStatementReference: Object.prototype.hasOwnProperty.call(override, 'processingStatementReference') ? override.processingStatementReference : document.processingStatementReference,
    shipmentTransportReference: Object.prototype.hasOwnProperty.call(override, 'shipmentTransportReference') ? override.shipmentTransportReference : document.shipmentTransportReference
  }

  if (Object.prototype.hasOwnProperty.call(override, 'vesselName')) {
    updatedDocument.vessel = override.vesselName
  }

  if (Object.prototype.hasOwnProperty.call(override, 'nameOfExporter')) {
    updatedDocument.exporterDetails = override.nameOfExporter
  }

  if (Object.prototype.hasOwnProperty.call(override, 'importerCompany')) {
    updatedDocument.importerDetails = override.importerCompany
  }

  if (Object.prototype.hasOwnProperty.call(override, 'netCatchWeightKg')) {
    updatedDocument.catchNetWeight = override.netCatchWeightKg
  }

  if (Object.prototype.hasOwnProperty.call(override, 'transportDocumentReference')) {
    updatedDocument.shipmentTransportReference = override.transportDocumentReference
  }

  const editedHighConfidenceFieldKeys = Array.isArray(override.__highConfidenceEditedFields)
    ? Array.from(new Set(override.__highConfidenceEditedFields.filter((item) => typeof item === 'string' && item.trim())))
    : []
  const manuallyUpdatedFieldKeys = Array.isArray(override.__manuallyUpdatedFieldKeys)
    ? Array.from(new Set(override.__manuallyUpdatedFieldKeys.filter((item) => typeof item === 'string' && item.trim())))
    : []
  const manuallyAddedFieldKeys = Array.isArray(override.__manuallyAddedFieldKeys)
    ? Array.from(new Set(override.__manuallyAddedFieldKeys.filter((item) => typeof item === 'string' && item.trim())))
    : []

  updatedDocument.editedHighConfidenceFieldKeys = editedHighConfidenceFieldKeys
  updatedDocument.manuallyUpdatedFieldKeys = manuallyUpdatedFieldKeys
  updatedDocument.manuallyAddedFieldKeys = manuallyAddedFieldKeys
  updatedDocument.originalFieldValues = Object.fromEntries(
    (document.detailSections || []).flatMap((section) => section.rows.map((row) => [row.fieldKey, row.value]))
  )

  const extractedFieldOverrides = (override.__extractedFieldOverrides && typeof override.__extractedFieldOverrides === 'object')
    ? override.__extractedFieldOverrides
    : {}
  const extractedFieldOverrideEntries = Object.entries(extractedFieldOverrides)
  const hasExtractedSection = Array.isArray(updatedDocument.detailSections) && updatedDocument.detailSections.some((section) => section.key === 'extracted-fields')
  const hasExtractedFieldOverrides = extractedFieldOverrideEntries.length > 0

  if (hasExtractedSection || (hasExtractedFieldOverrides && updatedDocument.documentType !== 'Catch Certificate')) {
    const baseExtractedSection = hasExtractedSection
      ? updatedDocument.detailSections.find((section) => section.key === 'extracted-fields')
      : null

    const fallbackRows = extractedFieldOverrideEntries
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([fieldKey, value]) => ({
        fieldKey,
        label: fieldKey,
        value
      }))
    const baseRows = (baseExtractedSection && Array.isArray(baseExtractedSection.rows)) ? baseExtractedSection.rows : fallbackRows
    const mergedRows = baseRows.map((row, rowIndex) => {
      const fieldKey = row.fieldKey || buildScenarioAExtractedFieldKey(row.label, rowIndex)
      const fieldValue = Object.prototype.hasOwnProperty.call(extractedFieldOverrides, fieldKey)
        ? extractedFieldOverrides[fieldKey]
        : row.value

      return {
        fieldKey,
        label: row.label,
        value: fieldValue
      }
    })
    const sectionTitle = (baseExtractedSection && baseExtractedSection.title) ? baseExtractedSection.title : (updatedDocument.documentType + ' details')
    const confidenceLabel = updatedDocument.extractionConfidenceLabel || getConfidenceLabel(updatedDocument.extractionConfidence)
    const confidenceTagClass = updatedDocument.extractionConfidenceTagClass || getConfidenceTagClass(updatedDocument.extractionConfidence)

    updatedDocument.detailSections = [
      createScenarioADetailSection(
        'extracted-fields',
        sectionTitle,
        confidenceLabel,
        confidenceTagClass,
        mergedRows,
        editedHighConfidenceFieldKeys,
        manuallyUpdatedFieldKeys,
        manuallyAddedFieldKeys,
        updatedDocument.originalFieldValues
      )
    ]

    return updatedDocument
  }

  return {
    ...updatedDocument,
    ...buildScenarioADocumentPresentation(updatedDocument)
  }
}

const buildScenarioADocuments = (seedData) => {
  const frenchDocumentFile = 'Ocean_Harvest_France_catch_and_processing_pack_2027.pdf'
  const spanishDocumentFile = 'Spain_catch_processing_and_transit_document_pack_2027.pdf'
  const philippineDocumentFile = 'Philippines_tuna_catch_pack_2027.pdf'
  const exampleDocumentFiles = {
    'CC-001': spanishDocumentFile,
    'CC-004': spanishDocumentFile,
    'CC-007': 'catch_certificate_Barcelona_287.pdf',
    'CC-010': 'catch_cert_Vigo_416.pdf',
    'PS-001': spanishDocumentFile,
    'NMD-001': 'Spain_transit_declaration_0001.pdf',
    'CC-002': frenchDocumentFile,
    'CC-005': frenchDocumentFile,
    'CC-008': 'Boulogne_catch_certificate_000217.pdf',
    'CC-011': 'Lorient_catch_certificate_000348.pdf',
    'PS-002': frenchDocumentFile,
    'PS-004': 'processing_statement_FR_0087.pdf',
    'CC-003': 'tuna_catch_certificate_2087.pdf',
    'CC-006': philippineDocumentFile,
    'CC-009': philippineDocumentFile,
    'CC-012': philippineDocumentFile,
    'PS-003': 'processing_statement_PH_0001.pdf',
    'NMD-002': 'transit_declaration_PT.pdf'
  }
  const lowConfidenceMissingFields = [
    'Validating Authority Name',
    'Validating Authority Address',
    'Catch Area',
    'Catch Date From',
    'Catch Date To',
    'Fishing License No.',
    'Net Catch Weight In Kg',
    'Verified Weight Landed In Kg',
    'Flag - Home Port And Registration Number',
    'Call Sign',
    'IMO Number Or Other Unique Identifier',
    'Name Of Exporter',
    'Exporter Address',
    'Importer EORI Number',
    'Importer Contact Details',
    'Importer Representative Company',
    'Importer Representative Name',
    'Importer Representative Address',
    'Importer Representative EORI Number',
    'Importer Representative Contact Details',
    'Product Description',
    'CN Code',
    'Net Weight In Kg',
    'Net Fishery Product Weight In Kg',
    'Transport Document Reference',
    'Country Of Exportation Port/Airport/Other Point Of Departure',
    'Container Numbers'
  ]
  const mediumConfidenceMissingFields = [
    'Validating Authority Address',
    'Catch Area',
    'Catch Date To',
    'Verified Weight Landed In Kg',
    'IMO Number Or Other Unique Identifier',
    'Transport Document Reference'
  ]
  const documentStates = {
    'CC-001': {
      confidence: 43,
      missingFields: lowConfidenceMissingFields,
      lowConfidenceFieldKeys: ['productCode', 'fishingGear', 'estimatedWeightToBeLandedKg']
    },
    'CC-002': {
      confidence: 41,
      missingFields: lowConfidenceMissingFields,
      lowConfidenceFieldKeys: ['productCode', 'fishingGear', 'estimatedWeightToBeLandedKg']
    },
    'CC-003': {
      confidence: 79,
      missingFields: mediumConfidenceMissingFields
    },
    'CC-004': {
      confidence: 74,
      missingFields: mediumConfidenceMissingFields
    }
  }

  return prototypeSeedDocuments.map((seedDocument, index) => {
    const state = documentStates[seedDocument.reference] || {
      confidence: 91 + (index % 9),
      missingFields: []
    }
    const missingFields = new Set(state.missingFields)
    const extractedFields = seedDocument.fields.map((field) => ({
      ...field,
      value: missingFields.has(field.label) ? '' : field.value
    }))
    const fieldsExtracted = extractedFields.filter((field) => field.value).length
    const confidenceLabel = getConfidenceLabel(state.confidence)
    const confidenceTagClass = getConfidenceTagClass(state.confidence)
    const document = createScenarioADocument(index, seedDocument.documentType, state.confidence, seedData)
    const fieldValues = Object.fromEntries(extractedFields.map((field) => [field.label, field.value]))
    const updatedDocument = {
      ...document,
      reference: seedDocument.reference,
      documentNumber: seedDocument.documentNumber,
      sourceFileName: exampleDocumentFiles[seedDocument.reference] ||
        seedDocument.documentType.toLowerCase().replace(/ /g, '_') + '_' +
        seedDocument.documentNumber.replace(/[ /]/g, '-') + '.pdf',
      referenceNumber: seedDocument.documentNumber,
      fieldsExtracted,
      totalFields: seedDocument.fields.length,
      fieldsExtractedDisplay: fieldsExtracted + '/' + seedDocument.fields.length,
      lowConfidenceFieldKeys: state.lowConfidenceFieldKeys || [],
      detailSections: [{
        key: 'extracted-fields',
        title: seedDocument.documentType + ' details',
        rows: extractedFields.map((field, rowIndex) => ({
          fieldKey: buildScenarioAExtractedFieldKey(field.label, rowIndex),
          label: field.label,
          value: field.value,
          isMissing: !field.value,
          fieldConfidenceLabel: confidenceLabel,
          fieldConfidenceTagClass: confidenceTagClass
        }))
      }],
      species: fieldValues.Species || '',
      vesselName: fieldValues['Vessel Name'] || '',
      catchArea: fieldValues['Catch Area'] || '',
      netCatchWeightKg: fieldValues['Net Catch Weight In Kg'] || fieldValues['Weight In'] || '',
      importerCompany: fieldValues['Importer Company'] || '',
      processingStatementReference: fieldValues['Document Number'] || ''
    }

    if (seedDocument.documentType === 'Catch Certificate') {
      return {
        ...updatedDocument,
        ...buildScenarioADocumentPresentation(updatedDocument)
      }
    }

    return updatedDocument
  })
}

const getScenarioADocumentTemplate = (documentType) => {
  const templateByType = {
    'Additional document': 'part1/review/review-extraction-a-document-additional-document',
    'Non-Manipulation Declaration': 'part1/review/review-extraction-a-document-non-manipulation-declaration',
    'Processing Statement': 'part1/review/review-extraction-a-document-processing-statement',
    'Catch Certificate': 'part1/review/review-extraction-a-document-catch-certificate'
  }

  return templateByType[documentType] || 'part1/review/review-extraction-a-document-catch-certificate'
}

const getScenarioADocumentChangeTemplate = (documentType) => {
  const templateByType = {
    'Non-Manipulation Declaration': 'part1/review/review-extraction-a-document-non-manipulation-declaration-change',
    'Processing Statement': 'part1/review/review-extraction-a-document-processing-statement-change',
    'Catch Certificate': 'part1/review/review-extraction-a-document-catch-certificate-change'
  }

  return templateByType[documentType] || 'part1/review/review-extraction-a-document-card-change'
}

const buildScenarioAExtractionSummary = (documents) => {
  const complete = documents.filter((item) => item.statusKey === scenarioAStatusKeys.complete).length
  const needsReviewMediumConfidence = documents.filter((item) => item.statusKey === scenarioAStatusKeys.needsReviewMediumConfidence).length
  const needsReviewLowConfidence = documents.filter((item) => item.statusKey === scenarioAStatusKeys.needsReviewLowConfidence).length

  return {
    documentsUploaded: documents.length,
    documentsAnalysed: documents.length,
    complete,
    needsReviewMediumConfidence,
    needsReviewLowConfidence
  }
}

const applyScenarioAExtractionData = (data) => {
  const generatedDocuments = buildScenarioADocuments(data)
  const documentOverrides = (data['scenario-a-document-overrides'] && typeof data['scenario-a-document-overrides'] === 'object')
    ? data['scenario-a-document-overrides']
    : {}
  const documents = generatedDocuments.map((document) => applyScenarioADocumentOverride(document, documentOverrides[document.id]))
  data['scenario-a-documents'] = documents
  data['scenario-a-summary'] = buildScenarioAExtractionSummary(documents)
  data['scenario-a-representative-document'] = documents[0]
}

const buildScenarioAExtractionData = () => {
  const extractionJsonFile = findSampleExtractionJsonFile()
  if (!extractionJsonFile) return null

  try {
    const raw = fs.readFileSync(path.join(sampleDocumentsPath, extractionJsonFile), 'utf8')
    const parsed = JSON.parse(raw)
    const field = buildExtractionFieldLookup(parsed.fields)
    const importerAddress = splitAddressForDisplay(field['importer.address'])

    return {
      'importer-name': field['importer.name'] || '',
      'importer-eori': field['importer.eori'] || '',
      'importer-phone': field['importer.phone'] || '',
      'importer-email': field['importerRepresentative.email'] || '',
      'importer-address-line-1': importerAddress.line1,
      'importer-address-line-2': importerAddress.line2,
      'importer-town': importerAddress.town,
      'importer-postcode': importerAddress.postcode,
      'scenario-a-port-of-entry': field['memberStateOfficeOfImport'] || '',
      'scenario-a-estimated-arrival': field['arrivalTransport.estimatedArrivalTime'] || '',
      'scenario-a-catch-certificate-reference': field['catchCertificate.reference'] || '',
      'scenario-a-catch-area': [field['product.1.faoArea'], field['product.1.eezOrHighSeas'], field['product.1.rfmo']].filter(Boolean).join(' | '),
      'scenario-a-catch-date': [field['product.1.catchDateFrom'], field['product.1.catchDateTo']].filter(Boolean).join(' to '),
      'scenario-a-flag-state': [field['validatingAuthority.country'], field['validatingAuthority.isoCode'] ? '(' + field['validatingAuthority.isoCode'] + ')' : ''].filter(Boolean).join(' '),
      'scenario-a-vessel-name': field['fishingVessel.name'] || '',
      'scenario-a-vessel-imo': field['fishingVessel.imoNumber'] || '',
      'scenario-a-species': field['product.1.species'] || '',
      'scenario-a-commodity-type': field['importerProduct.cnDescription'] || field['productGroup.1.description'] || '',
      'scenario-a-cn-code': field['product.1.productCode'] || '',
      'scenario-a-net-weight': field['product.1.netCatchWeightKg'] || '',
      'scenario-a-product-description': field['productGroup.1.description'] || '',
      'scenario-a-processing-facility': field['memberStateOfficeOfImport'] || '',
      'scenario-a-processing-country': field['transportDetails.countryOfExportation'] || '',
      'scenario-a-processing-reference': field['processingStatement.reference'] || '',
      'scenario-a-processing-date': field['transportDetails.signatureDate'] || field['flagStateValidation.date'] || '',
      'scenario-a-exporter-name': field['exporter.name'] || '',
      'scenario-a-export-approval-number': field['catchCertificate.documentNumber'] || '',
      'scenario-a-export-country': field['exporter.country'] || '',
      'scenario-a-import-fields': [
        { field: 'Place of departure of product', value: field['transportDetails.countryOfExportation'] || '' },
        { field: 'Date of departure', value: field['transportDetails.signatureDate'] || '' },
        { field: 'Last point of departure before storage country', value: field['transportDetails.placeOfDeparture'] || '' },
        { field: 'Date of arrival to storage (unloading)', value: field['arrivalTransport.estimatedArrivalTime'] || '' },
        { field: 'Place of storage', value: field['importer.country'] || '' }
      ],
      'scenario-a-catch-fields': [
        { field: 'Catch certificate number', value: field['catchCertificate.documentNumber'] || field['catchCertificate.reference'] || '' },
        { field: 'Vessel name(s), flag(s), validation date(s)', value: [field['fishingVessel.name'], field['fishingVessel.flagHomePort'], field['flagStateValidation.date']].filter(Boolean).join(' | ') },
        { field: 'Catch description', value: field['productGroup.1.description'] || '' }
      ],
      'scenario-a-commodity-fields': [
        { field: 'Species', value: field['product.1.species'] || '' },
        { field: 'Product code', value: field['product.1.productCode'] || '' },
        { field: 'Description of fisheries products', value: field['productGroup.1.description'] || '' },
        { field: 'Processed fishery product (CN code + description)', value: field['importerProduct.cnDescription'] || '' }
      ],
      'scenario-a-consignment-fields': [
        { field: 'Document linkage references', value: field['catchCertificate.documentNumber'] || '' },
        { field: 'Net weight entering storage (kg)', value: field['product.1.netCatchWeightKg'] || '' },
        { field: 'Net fishery product weight entering storage (kg)', value: field['product.1.netCatchWeightKg'] || '' },
        { field: 'Net weight departing storage (kg)', value: field['product.1.verifiedWeightLandedKg'] || '' },
        { field: 'Net fishery product weight departing storage (kg)', value: field['product.1.verifiedWeightLandedKg'] || '' },
        { field: 'Total landed weight (kg)', value: field['product.1.verifiedWeightLandedKg'] || '' },
        { field: 'Catch processed (kg)', value: field['product.1.verifiedWeightLandedKg'] || '' },
        { field: 'Processed fishery product (kg)', value: field['product.1.verifiedWeightLandedKg'] || '' }
      ],
      'scenario-a-processing-fields': [
        { field: 'Processing plant', value: field['memberStateOfficeOfImport'] || '' },
        { field: 'Processing plant address', value: field['importer.address'] || '' },
        { field: 'Plant approval number', value: field['processingStatement.reference'] || '' },
        { field: 'Responsible person', value: field['importerRepresentative.name'] || '' },
        { field: 'Date of acceptance', value: field['flagStateValidation.date'] || '' }
      ],
      'scenario-a-export-fields': [
        { field: 'Exporter company', value: field['exporter.name'] || '' },
        { field: 'Exporter address', value: field['exporter.address'] || '' },
        { field: 'Date of submission to competent authority', value: field['exporter.signatureDate'] || '' },
        { field: 'Point of destination', value: field['memberStateOfficeOfImport'] || '' }
      ],
      'scenario-a-nmd-fields': fesDataDictionaryFields.byCategory.nmd.map((item) => ({
        field: item.field,
        value: item.value || ''
      }))
    }
  } catch (error) {
    console.error('Failed to parse Scenario A extraction JSON:', extractionJsonFile, error)
    return null
  }
}

const seedReviewSummaryData = (data) => {
  data['review-catch-certificate-number'] = data['review-catch-certificate-number'] || data['scenario-a-catch-certificate-reference'] || 'CATCH.CC.IS.2026.000148'
  data['review-species'] = data['review-species'] || data['scenario-a-species'] || 'Atlantic cod (Gadus morhua)'
  data['review-catch-area'] = data['review-catch-area'] || data['scenario-a-catch-area'] || 'FAO Area 27, Northeast Atlantic'
  data['review-vessel-id-flag-state'] = data['review-vessel-id-flag-state'] || [data['scenario-a-vessel-name'] || 'FV Nordic Star', data['scenario-a-flag-state'] || 'Iceland (IS)'].filter(Boolean).join(' - ')
  data['review-weight-quantity'] = data['review-weight-quantity'] || data['scenario-a-net-weight'] || '2,450 kg'
  data['review-importer-exporter-agent-details'] = data['review-importer-exporter-agent-details'] || [data['importer-name'] || 'Nordic Sea Imports Ltd', data['scenario-a-exporter-name'] || 'Samherji Export Ltd'].join('; ')
  data['review-processing-storage-reference-numbers'] = data['review-processing-storage-reference-numbers'] || [data['scenario-a-processing-reference'] || 'PS-IS-2026-01149', 'NMD-IS-2026-00372'].join('; ')
  data['review-transport-details'] = data['review-transport-details'] || 'Vessel transport via Reykjavik to ' + (data['destination-port'] || 'Grimsby') + ', ETA ' + [data['arrival-date-day'], data['arrival-date-month'], data['arrival-date-year']].filter(Boolean).join('/')
}

const applyExtractionVariantData = (data) => {
  const variant = data['extraction-variant'] || 'a'

  if (variant === 'a') {
    const scenarioAExtractionData = buildScenarioAExtractionData()
    if (scenarioAExtractionData) {
      Object.assign(data, scenarioAExtractionData)
    }
  }

  seedReviewSummaryData(data)

  if (variant === 'a') {
    applyScenarioAExtractionData(data)
  }
}

const fesDataDictionaryFields = {
  nonManipulation: [
    { section: 'Header', field: 'Document Number', required: 'Yes', value: 'GBR-2026-SD-C23778708' },
    { section: 'Header', field: 'Declaring Authority', required: 'Yes', value: 'Marine Management Organisation' },
    { section: '1. Authority', field: 'Name', required: 'Yes', value: 'Illegal Unreported and Unregulated (IUU) Fishing Team' },
    { section: '1. Authority', field: 'Address', required: 'Yes', value: 'Tyneside House, Skinnerburn Rd, Newcastle upon Tyne, United Kingdom. NE4 7AR' },
    { section: '1. Authority', field: 'Tel.', required: 'Yes', value: '0300 123 1032' },
    { section: '1. Authority', field: 'Email', required: 'Yes', value: 'ukiuuslo@marinemanagement.org.uk' },
    { section: '2. Arrival to place of storage', field: 'Place of departure of the product', required: 'Yes', value: 'Japan' },
    { section: '2. Arrival to place of storage', field: 'Date of departure', required: 'Yes', value: '03/02/2026' },
    { section: '2. Arrival to place of storage', field: 'Last port, airport or other point of departure before arrival to the country of storage', required: 'Yes', value: 'Calais port' },
    { section: '2. Arrival to place of storage', field: 'Details of transport (vessel name and flag / flight number - airway bill / railway bill / freight bill - truck registration number)', required: 'Yes', value: 'Truck: 12345678 - AA1234567' },
    { section: '2. Arrival to place of storage', field: 'Container number(s) (where applicable)', required: 'Conditional', value: 'ABCJ1234567 (plus 9 empty slots on supplied document)' },
    { section: '2. Arrival to place of storage', field: 'Date of arrival to the place of storage (unloading)', required: 'Yes', value: '03/02/2026' },
    { section: '2. Arrival to place of storage', field: 'Place of storage', required: 'Yes', value: 'UK' },
    { section: '3. Consignment details on arrival', field: 'Description of fisheries products', required: 'Yes', value: 'test prodcut' },
    { section: '3. Consignment details on arrival', field: 'Species', required: 'Yes', value: 'Crocodile fish (CBF)' },
    { section: '3. Consignment details on arrival', field: 'Product Code', required: 'Yes', value: '03021900' },
    { section: '3. Consignment details on arrival', field: 'Catch Certificate / Processing Statement / non-manipulation declaration number(s) (if applicable)', required: 'Conditional', value: 'TEST' },
    { section: '3. Consignment details on arrival', field: 'Net weight in kg entering the place of storage', required: 'Yes', value: '300' },
    { section: '3. Consignment details on arrival', field: 'Net fishery product weight in kg entering the place of storage', required: 'Yes', value: '200' },
    { section: '4. Storage facility', field: 'Name', required: 'Yes', value: 'COD fish' },
    { section: '4. Storage facility', field: 'Address', required: 'Yes', value: 'HOUSE OF COMMONS, HOUSES OF PARLIAMENT, LONDON. SW1A 0AA' },
    { section: '4. Storage facility', field: 'Approval number (if applicable)', required: 'Conditional', value: 'UK/ABC/001' },
    { section: '4. Storage facility', field: 'Stored as - Chilled', required: 'Conditional', value: 'Ticked' },
    { section: '4. Storage facility', field: 'Stored as - Frozen', required: 'Conditional', value: 'Not ticked' },
    { section: '4. Storage facility', field: 'Stored as - Other', required: 'Conditional', value: 'Not ticked' },
    { section: '5. Consignment details on departure', field: 'Description of fisheries products', required: 'Yes', value: 'test prodcut' },
    { section: '5. Consignment details on departure', field: 'Species', required: 'Yes', value: 'Crocodile fish (CBF)' },
    { section: '5. Consignment details on departure', field: 'Product Code', required: 'Yes', value: '03021900' },
    { section: '5. Consignment details on departure', field: 'Catch Certificate / Processing Statement / non-manipulation declaration number(s) (if applicable)', required: 'Conditional', value: 'TEST' },
    { section: '5. Consignment details on departure', field: 'Net weight in kg departing the place of storage', required: 'Yes', value: '500.00' },
    { section: '5. Consignment details on departure', field: 'Net fishery product weight in kg departing the place of storage', required: 'Yes', value: '800.00' },
    { section: '6. Departure from place of storage', field: 'Date of departure from the place of storage (reloading)', required: 'Yes', value: '03/02/2026' },
    { section: '6. Departure from place of storage', field: 'Last port, airport or point of departure from the country of storage', required: 'Yes', value: 'Dover Port' },
    { section: '6. Departure from place of storage', field: 'Details of transport (vessel name and flag / flight number - airway bill / railway bill / freight bill - truck registration number)', required: 'Yes', value: 'Train: AB12345C -' },
    { section: '6. Departure from place of storage', field: 'Container number(s) (where applicable)', required: 'Conditional', value: 'ABCJ0123456 (plus 9 empty slots on supplied document)' },
    { section: '6. Departure from place of storage', field: 'Point of destination: Port, airport or other point of destination', required: 'Yes', value: 'Calais port' },
    { section: '7. Exporter', field: 'Company name', required: 'Yes', value: 'GREAR CONSULTANCY LIMITED' },
    { section: '7. Exporter', field: 'Address', required: 'Yes', value: '261, FLAT 1, Test, 261 Plaistow road, London, E13 0FA' },
    { section: '7. Exporter', field: 'Date of submission of this document by exporter to the competent authority', required: 'Yes', value: '03/02/2026' },
    { section: '8. Declaration by competent authority', field: 'Declaration statement', required: 'Yes', value: '(printed declaration text on document)' },
    { section: '8. Declaration by competent authority', field: 'Name and Address (of authority)', required: 'Yes', value: 'Illegal Unreported and Unregulated (IUU) Fishing Team, MMO, Tyneside House, Skinnerburn Rd, Newcastle upon Tyne. NE4 7AR' },
    { section: '8. Declaration by competent authority', field: 'PDF/Validation (QR code)', required: 'Yes', value: '(QR code present on supplied document)' },
    { section: '8. Declaration by competent authority', field: 'Date Issued', required: 'Yes', value: '03/02/2026' }
  ],
  processingStatement: [
    { section: 'Header', field: 'Document Number', required: 'Yes', value: 'GBR-2026-PS-CA2FD613E' },
    { section: '1. Processed Fishery Product', field: 'Processed fishery product (CN code + description)', required: 'Yes', value: '03021180 - Test prod; 03021400 - code fish2' },
    { section: '1. Processed Fishery Product', field: 'Catch certificate (CC) number', required: 'Yes', value: 'TESTDOCUMENT; COD TEST' },
    { section: '1. Processed Fishery Product', field: 'Vessel name(s) and flag(s) and Validation date(s)', required: 'Yes', value: 'See catch certificate' },
    { section: '1. Processed Fishery Product', field: 'Catch description', required: 'Yes', value: 'North Atlantic codling (LPS); Blue crab (CRB)' },
    { section: '1. Processed Fishery Product', field: 'Total landed weight (kg)', required: 'Yes', value: '100.00; 500.00' },
    { section: '1. Processed Fishery Product', field: 'Catch processed (kg)', required: 'Yes', value: '100.00; 500.00' },
    { section: '1. Processed Fishery Product', field: 'Processed fishery product (kg)', required: 'Yes', value: '100.00; 500.00' },
    { section: '2. Processing plant', field: 'Processing plant', required: 'Yes', value: 'UK plant' },
    { section: '2. Processing plant', field: 'Address', required: 'Yes', value: '261, FLAT 1, PLAISTOW ROAD, LONDON. E13 0FA' },
    { section: '2. Processing plant', field: 'Plant approval number', required: 'Yes', value: 'UK/1234/EC' },
    { section: '2. Processing plant', field: 'Responsible person', required: 'Yes', value: 'John Smith' },
    { section: '2. Processing plant', field: 'Date of acceptance (DD -MM-YYYY)', required: 'Yes', value: '03/02/2026' },
    { section: '3. Health certificate', field: 'Health certificate number', required: 'Yes', value: '20/2/123456' },
    { section: '3. Health certificate', field: 'Date', required: 'Yes', value: '03/02/2026' },
    { section: '4. Exporter', field: 'Company', required: 'Yes', value: 'GREAR CONSULTANCY LIMITED' },
    { section: '4. Exporter', field: 'Address', required: 'Yes', value: '261, FLAT 1, Test, 261 Plaistow road, London. E13 0FA' },
    { section: 'Endorsement by competent authority', field: 'Name and Address (of authority)', required: 'Yes', value: 'Illegal Unreported and Unregulated (IUU) Fishing Team, MMO, Tyneside House, Skinnerburn Rd, Newcastle upon Tyne. NE4 7AR' },
    { section: 'Endorsement by competent authority', field: 'PDF/Validation (QR code)', required: 'Yes', value: '(QR code present)' },
    { section: 'Endorsement by competent authority', field: 'Date Issued', required: 'Yes', value: '03/02/2026' }
  ],
  byCategory: {
    commodity: [
      { field: 'Species', source: 'NMD Sections 3 & 5', required: 'Yes', value: 'Crocodile fish (CBF)' },
      { field: 'Product code', source: 'NMD Sections 3 & 5', required: 'Yes', value: '03021900' },
      { field: 'Description of fisheries products', source: 'NMD Sections 3 & 5', required: 'Yes', value: 'test prodcut' },
      { field: 'Processed fishery product (CN code + description)', source: 'PS Section 1', required: 'Yes', value: '03021180 - Test prod; 03021400 - code fish2' }
    ],
    catch: [
      { field: 'Catch certificate number', source: 'PS Section 1', required: 'Yes', value: 'TESTDOCUMENT; COD TEST' },
      { field: 'Vessel name(s), flag(s), validation date(s)', source: 'PS Section 1', required: 'Yes', value: 'See catch certificate' },
      { field: 'Catch description', source: 'PS Section 1', required: 'Yes', value: 'North Atlantic codling (LPS); Blue crab (CRB)' }
    ],
    processing: [
      { field: 'Processing plant', source: 'PS Section 2', required: 'Yes', value: 'UK plant' },
      { field: 'Processing plant address', source: 'PS Section 2', required: 'Yes', value: '261, FLAT 1, PLAISTOW ROAD, LONDON. E13 0FA' },
      { field: 'Plant approval number', source: 'PS Section 2', required: 'Yes', value: 'UK/1234/EC' },
      { field: 'Responsible person', source: 'PS Section 2', required: 'Yes', value: 'John Smith' },
      { field: 'Date of acceptance', source: 'PS Section 2', required: 'Yes', value: '03/02/2026' }
    ],
    export: [
      { field: 'Exporter company', source: 'NMD Section 7 / PS Section 4', required: 'Yes', value: 'GREAR CONSULTANCY LIMITED' },
      { field: 'Exporter address', source: 'NMD Section 7 / PS Section 4', required: 'Yes', value: '261, FLAT 1, Test, 261 Plaistow road, London, E13 0FA' },
      { field: 'Date of submission to competent authority', source: 'NMD Section 7', required: 'Yes', value: '03/02/2026' },
      { field: 'Point of destination', source: 'NMD Section 6', required: 'Yes', value: 'Calais port' }
    ],
    import: [
      { field: 'Place of departure of product', source: 'NMD Section 2', required: 'Yes', value: 'Japan' },
      { field: 'Date of departure', source: 'NMD Section 2', required: 'Yes', value: '03/02/2026' },
      { field: 'Last point of departure before storage country', source: 'NMD Section 2', required: 'Yes', value: 'Calais port' },
      { field: 'Date of arrival to storage (unloading)', source: 'NMD Section 2', required: 'Yes', value: '03/02/2026' },
      { field: 'Place of storage', source: 'NMD Section 2', required: 'Yes', value: 'UK' }
    ],
    consignment: [
      { field: 'Document linkage references', source: 'NMD Sections 3 & 5', required: 'Conditional', value: 'TEST' },
      { field: 'Net weight entering storage (kg)', source: 'NMD Section 3', required: 'Yes', value: '300' },
      { field: 'Net fishery product weight entering storage (kg)', source: 'NMD Section 3', required: 'Yes', value: '200' },
      { field: 'Net weight departing storage (kg)', source: 'NMD Section 5', required: 'Yes', value: '500.00' },
      { field: 'Net fishery product weight departing storage (kg)', source: 'NMD Section 5', required: 'Yes', value: '800.00' },
      { field: 'Total landed weight (kg)', source: 'PS Section 1', required: 'Yes', value: '100.00; 500.00' },
      { field: 'Catch processed (kg)', source: 'PS Section 1', required: 'Yes', value: '100.00; 500.00' },
      { field: 'Processed fishery product (kg)', source: 'PS Section 1', required: 'Yes', value: '100.00; 500.00' }
    ],
    nmd: [
      { field: 'NMD document number', source: 'NMD Header', required: 'Yes', value: 'GBR-2026-SD-C23778708' },
      { field: 'Declaring authority', source: 'NMD Header', required: 'Yes', value: 'Marine Management Organisation' },
      { field: 'Authority name', source: 'NMD Section 1', required: 'Yes', value: 'Illegal Unreported and Unregulated (IUU) Fishing Team' },
      { field: 'Authority address', source: 'NMD Section 1', required: 'Yes', value: 'Tyneside House, Skinnerburn Rd, Newcastle upon Tyne, United Kingdom. NE4 7AR' },
      { field: 'Authority contact', source: 'NMD Section 1', required: 'Yes', value: '0300 123 1032 / ukiuuslo@marinemanagement.org.uk' },
      { field: 'Declaration statement', source: 'NMD Section 8', required: 'Yes', value: '(printed declaration text on document)' },
      { field: 'Authority name/address (declaration)', source: 'NMD Section 8', required: 'Yes', value: 'Illegal Unreported and Unregulated (IUU) Fishing Team, MMO, Tyneside House, Skinnerburn Rd, Newcastle upon Tyne. NE4 7AR' },
      { field: 'Validation (QR code)', source: 'NMD Section 8', required: 'Yes', value: '(QR code present on supplied document)' },
      { field: 'Date issued', source: 'NMD Section 8', required: 'Yes', value: '03/02/2026' }
    ]
  }
}

const createUserSubmittedConsignment = (data) => {
  const reference = data['reference-number'] || 'IMP-' + new Date().getFullYear() + '-' + Math.floor(100000 + Math.random() * 900000)
  const now = new Date()
  const submittedDisplay = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(now)

  const arrivalDate = data['arrival-date-year'] && data['arrival-date-month'] && data['arrival-date-day']
    ? new Date(Date.UTC(Number(data['arrival-date-year']), Number(data['arrival-date-month']) - 1, Number(data['arrival-date-day'])))
    : now

  const manualSpecies = Array.isArray(data['species-list']) ? data['species-list'] : []
  const commodityDetails = Array.isArray(data['commodity-details-list']) ? data['commodity-details-list'] : []
  const importedSpecies = [
    ...manualSpecies.map((item) => ({
      commodityCode: item.commodityCode || '',
      species: item.name || '',
      notificationWeight: item.netWeight ? `${item.netWeight} kg` : ''
    })),
    ...commodityDetails.map((item) => ({
      commodityCode: item.commodityCode || '',
      species: item.species || '',
      notificationWeight: item.weight ? `${item.weight} kg` : ''
    }))
  ]
  if (!importedSpecies.length) {
    const species = data['scenario-a-species'] || data['review-species']
    if (species) {
      importedSpecies.push({
        commodityCode: data['scenario-a-cn-code'] || '',
        species,
        notificationWeight: data['scenario-a-net-weight'] || data['review-weight-quantity'] || ''
      })
    }
  }
  const commodityCodes = [...new Set(importedSpecies.map((item) => item.commodityCode).filter(Boolean))]
  const speciesSummary = importedSpecies.map((item) => item.species).filter(Boolean).join(', ') || 'Not provided'

  return {
    reference,
    status: 'submitted',
    statusLabel: 'Submitted',
    statusTagClass: 'govuk-tag--blue',
    submittedAt: now.toISOString(),
    submittedDisplay,
    arrivalAt: arrivalDate.toISOString(),
    arrivalDisplay: new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(arrivalDate),
    port: data['destination-port'] || data['port-of-entry'] || 'Unknown',
    importer: data['importer-name'] || 'Unknown',
    origin: data['country-of-origin'] || data['country-of-export'] || 'Unknown',
    exporter: data['scenario-a-exporter-name'] || '',
    species: speciesSummary,
    speciesSummary,
    commodityCodes,
    importedSpecies,
    weight: data['scenario-a-net-weight'] || data['review-weight-quantity'] || '0',
    documents: [],
    evidenceSections: [],
    userSubmitted: true
  }
}

const addUserSubmittedConsignment = (data) => {
  const consignment = createUserSubmittedConsignment(data)
  if (!Array.isArray(data.userCreatedConsignments)) {
    data.userCreatedConsignments = []
  }
  data.userCreatedConsignments.push(consignment)
}

router.use((req, res, next) => {
  const noBackLink = ['/', '/dashboard', '/confirmation', '/upload-confirmation']
  res.locals.showBackLink = !noBackLink.includes(req.path)
  res.locals.fesDataDictionaryFields = fesDataDictionaryFields
  next()
})

// Clear all entered data when returning to the start page
router.get('/', (req, res) => {
  res.redirect('/dashboard?variant=a')
})

const getDashboardVariant = (value) => {
  const variant = String(value || 'a').toLowerCase()
  return supportedExtractionVariants.has(variant) ? variant : ''
}

const findImporterDashboardDocument = (type, reference) => {
  const consignment = importerDashboardConsignments.find((item) => (
    item.documents.some((document) => (
      document.typeSlug === type && document.reference === reference
    ))
  ))
  const document = consignment && consignment.documents.find((item) => (
    item.typeSlug === type && item.reference === reference
  ))
  return { consignment, document }
}

const getNewNotificationVariant = (req) => {
  const requestedVariant = (req.body && req.body.variant) || req.query.variant || req.session.data['new-notification-variant']
  return getDashboardVariant(requestedVariant) || 'a'
}

router.get('/dashboard', (req, res) => {
  const variant = getDashboardVariant(req.query.variant)
  if (!variant) {
    return res.redirect('/dashboard?variant=a')
  }

  const activeTab = req.query.tab === 'completed' ? 'completed' : 'active'
  const filters = getDashboardFilters(req.query)

  // Merge static consignments with user-created ones from session
  const userCreatedConsignments = Array.isArray(req.session.data?.userCreatedConsignments) ? req.session.data.userCreatedConsignments : []
  const allConsignments = [...importerDashboardConsignments, ...userCreatedConsignments]

  const filterOptions = getFilterOptions(allConsignments)
  const activeConsignments = filterAndSortConsignments(allConsignments, filters, 'active')
  const completedConsignments = filterAndSortConsignments(allConsignments, filters, 'completed')
  const tabs = ['active', 'completed']
  const activeFilterChipsByTab = Object.fromEntries(tabs.map((tab) => [
    tab,
    getActiveFilterChips(filters, filterOptions, basePath, variant, tab)
  ]))

  req.session.data = structuredClone(sessionDataDefaults)
  // Restore user-created consignments after resetting session data
  if (userCreatedConsignments.length > 0) {
    req.session.data.userCreatedConsignments = userCreatedConsignments
  }
  res.locals.data = req.session.data
  res.render('part1/entry/dashboard', {
    variant,
    activeTab,
    filters,
    filterOptions,
    countriesJson: JSON.stringify(originCountries),
    portOfEntryOptionsJson: JSON.stringify(portOfEntryOptions),
    commodityOptionsJson: JSON.stringify(filterOptions.commodityOptions),
    speciesOptionsJson: JSON.stringify(filterOptions.speciesOptions),
    selectedCommoditiesJson: JSON.stringify(filters.commodities),
    selectedSpeciesJson: JSON.stringify(filters.species),
    summaryCards: getSummaryCards(allConsignments, filters, basePath, variant, activeTab),
    activeFilterChipsByTab,
    activeConsignments,
    completedConsignments,
    activeCount: allConsignments.filter((consignment) => ['draft', 'submitted', 'under-review', 'action-required'].includes(consignment.status)).length,
    completedCount: allConsignments.filter((consignment) => ['accepted', 'rejected'].includes(consignment.status)).length
  })
})

router.get('/dashboard/drafts/:reference', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  const draft = importerDashboardConsignments.find((item) => (
    item.status === 'draft' && item.reference === req.params.reference
  ))

  if (!draft) {
    return res.redirect('/dashboard?variant=' + variant)
  }

  const commodityCodes = draft.commodityCodes || [draft.commodityCode]
  const importedSpecies = draft.importedSpecies?.length
    ? draft.importedSpecies
    : [{
        species: draft.speciesSummary || draft.species || 'Not provided',
        declarationStatus: 'Not provided',
        commodityCode: commodityCodes.filter(Boolean).join(', ') || 'Not provided',
        notificationWeight: draft.weight || 'Not provided',
        catchCertificateWeight: draft.catchCertificateWeight || 'Not provided'
      }]
  const draftDetails = {
    ...draft,
    isDraft: true,
    transport: draft.transport || 'Not provided',
    catchArea: draft.catchArea || 'Not provided',
    importedSpecies,
    speciesGroups: buildNotificationSpeciesGroups(importedSpecies),
    timeline: [{ date: draft.submittedDisplay || 'Not provided', text: 'Draft saved' }]
  }
  const reference = encodeURIComponent(draft.reference)
  const historyUrl = `${basePath}/dashboard/drafts/${reference}/history?variant=${variant}`
  const notificationHistory = buildImporterNotificationHistory(draftDetails)

  return res.render('part1/dashboard/notification', {
    variant,
    dashboardUrl: `${basePath}/dashboard?variant=${variant}&tab=drafts#drafts`,
    recentChange: notificationHistory[0],
    consignment: {
      ...draftDetails,
      historyUrl,
      continueUrl: `${basePath}/dashboard/drafts/${encodeURIComponent(draft.reference)}/continue?variant=${variant}`
    }
  })
})

router.get('/dashboard/drafts/:reference/continue', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  const draft = importerDashboardConsignments.find((item) => (
    item.status === 'draft' && item.reference === req.params.reference
  ))

  if (!draft) {
    return res.redirect('/dashboard?variant=' + variant)
  }

  Object.assign(req.session.data, buildDraftSessionData(draft))
  return res.redirect('/review-extraction-a')
})

const renderImporterNotificationHistory = (req, res, isDraft) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  const userCreatedConsignments = Array.isArray(req.session.data?.userCreatedConsignments)
    ? req.session.data.userCreatedConsignments
    : []
  const allConsignments = [...importerDashboardConsignments, ...userCreatedConsignments]
  const consignment = allConsignments.find((item) => (
    item.reference === req.params.reference && (item.status === 'draft') === isDraft
  ))

  if (!consignment || consignment.isAvailable === false || consignment.detailPageAvailable === false) {
    return res.redirect('/dashboard?variant=' + variant)
  }

  const reference = encodeURIComponent(consignment.reference)
  const detailsUrl = isDraft
    ? `${basePath}/dashboard/drafts/${reference}?variant=${variant}`
    : `${basePath}/dashboard/notifications/${reference}?variant=${variant}`

  return res.render('part1/dashboard/notification-history', {
    variant,
    consignment,
    notificationHistory: buildImporterNotificationHistory(consignment),
    returnUrl: detailsUrl
  })
}

router.get('/dashboard/drafts/:reference/history', (req, res) => {
  return renderImporterNotificationHistory(req, res, true)
})

router.get('/dashboard/notifications/:reference/history', (req, res) => {
  return renderImporterNotificationHistory(req, res, false)
})

router.get('/dashboard/notifications/:reference', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'

  // Check both static and user-created consignments
  const userCreatedConsignments = Array.isArray(req.session.data?.userCreatedConsignments) ? req.session.data.userCreatedConsignments : []
  const allConsignments = [...importerDashboardConsignments, ...userCreatedConsignments]
  const consignment = allConsignments.find((item) => item.reference === req.params.reference)

  if (!consignment) {
    return res.redirect('/dashboard?variant=' + variant)
  }
  if (consignment.isAvailable === false || consignment.detailPageAvailable === false) {
    return res.render('part1/dashboard/notification-not-available', {
      variant,
      reference: consignment.reference
    })
  }

  const evidenceSections = consignment.evidenceSections.map((section) => ({
    ...section,
    references: section.references.map((reference) => {
      const document = consignment.documents.find((item) => item.reference === reference)
      return {
        text: reference,
        href: document
          ? `${basePath}/documents/${document.typeSlug}/${encodeURIComponent(reference)}?variant=${variant}`
          : '',
        visuallyHiddenText: document ? `View ${document.type.toLowerCase()}` : ''
      }
    })
  }))
  const notificationHistory = buildImporterNotificationHistory(consignment)
  const historyUrl = `${basePath}/dashboard/notifications/${encodeURIComponent(consignment.reference)}/history?variant=${variant}`

  res.render('part1/dashboard/notification', {
    variant,
    recentChange: notificationHistory[0],
    consignment: {
      ...consignment,
      evidenceSections,
      historyUrl,
      speciesGroups: buildNotificationSpeciesGroups(consignment.importedSpecies)
    }
  })
})

router.get('/documents/:type/:reference', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  const { consignment, document } = findImporterDashboardDocument(req.params.type, req.params.reference)
  if (!consignment || !document) {
    return res.status(404).render('part1/dashboard/document-not-found', { variant })
  }

  const documentLinksByReference = Object.fromEntries(consignment.documents.map((item) => [
    item.reference,
    {
      text: item.reference,
      href: `${basePath}/documents/${item.typeSlug}/${encodeURIComponent(item.reference)}?variant=${variant}`,
      visuallyHiddenText: `View ${item.type.toLowerCase()}`
    }
  ]))

  res.render('part1/dashboard/document', {
    variant,
    consignment,
    document: {
      ...document,
      originalFileUrl: document.sourceFile
        ? `${basePath}/documents/file/${document.typeSlug}/${encodeURIComponent(document.reference)}?variant=${variant}`
        : ''
    },
    documentLinksByReference
  })
})

router.get('/documents/file/:type/:reference', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  const { consignment, document } = findImporterDashboardDocument(req.params.type, req.params.reference)
  if (!consignment || !document || !document.sourceFile) {
    return res.status(404).render('part1/dashboard/document-not-found', { variant })
  }

  res.sendFile(path.join(sampleDocumentsPath, document.sourceFile))
})

router.get('/dashboard/assumptions', (req, res) => {
  const variant = getDashboardVariant(req.query.variant) || 'a'
  res.render('part1/dashboard/assumptions', { variant })
})

router.get('/origin-of-import', (req, res) => {
  const variant = getNewNotificationVariant(req)
  const selectedCountry = originCountries.find(({ value }) => value === req.session.data['country-of-origin'])
  req.session.data['new-notification-variant'] = variant
  res.render('part1/notification/origin-of-import', {
    variant,
    countriesJson: JSON.stringify(originCountries),
    regionOfOriginCodePrefix: selectedCountry ? selectedCountry.regionCodePrefix : ''
  })
})

router.post('/origin-of-import', (req, res) => {
  const variant = getNewNotificationVariant(req)
  const data = req.session.data
  data['new-notification-variant'] = variant
  data['country-of-origin'] = req.body['country-of-origin'] || ''
  data['has-region-of-origin-code'] = req.body['has-region-of-origin-code'] || ''
  data['region-of-origin-code'] = req.body['region-of-origin-code'] || ''
  data['internal-reference'] = req.body['internal-reference'] || ''
  res.redirect('/what-are-you-importing?variant=' + variant)
})

router.get('/what-are-you-importing', (req, res) => {
  const variant = getNewNotificationVariant(req)
  const data = req.session.data
  const selectedCommodityDetails = getFishCommoditySelections(data['selected-commodities'])
  data['new-notification-variant'] = variant
  data['selected-commodities'] = selectedCommodityDetails.map((selection) => selection.id)
  data['selected-commodity-details'] = selectedCommodityDetails

  res.render('part1/notification/what-are-you-importing', {
    variant,
    commoditiesJson: JSON.stringify(commoditySearchData),
    selectedCommoditiesJson: JSON.stringify(data['selected-commodities'])
  })
})

router.post('/what-are-you-importing', (req, res) => {
  const variant = getNewNotificationVariant(req)
  const data = req.session.data
  const requestedSelections = req.body['selected-commodities']
  const requestedSelectionIds = Array.isArray(requestedSelections)
    ? requestedSelections
    : (requestedSelections ? [requestedSelections] : [])
  const selectedCommodityDetails = getFishCommoditySelections(requestedSelectionIds)
  const invalidSelectionCount = requestedSelectionIds.length - selectedCommodityDetails.length

  if (invalidSelectionCount > 0) {
    console.warn(`Ignored ${invalidSelectionCount} unknown fish commodity selection(s)`)
  }

  data['new-notification-variant'] = variant
  data['commodity-search'] = req.body['commodity-search'] || ''
  data['selected-commodities'] = selectedCommodityDetails.map((selection) => selection.id)
  data['selected-commodity-details'] = selectedCommodityDetails

  if (req.body.action === 'overview') {
    return res.redirect('/dashboard?variant=' + variant)
  }

  res.redirect('/main-reason-for-import?variant=' + variant)
})

router.get('/main-reason-for-import', (req, res) => {
  const variant = getNewNotificationVariant(req)
  req.session.data['new-notification-variant'] = variant
  res.render('part1/notification/main-reason-for-import', { variant })
})

router.post('/main-reason-for-import', (req, res) => {
  const variant = getNewNotificationVariant(req)
  const data = req.session.data
  data['new-notification-variant'] = variant
  data['main-reason-for-import'] = req.body['main-reason-for-import'] || ''
  data['internal-market-purpose'] = req.body['internal-market-purpose'] || ''

  if (req.body.action === 'overview') {
    return res.redirect('/dashboard?variant=' + variant)
  }

  res.redirect('/upload-guidance?variant=' + variant)
})

const part1StaticViews = {
  '/transport-details': 'part1/manual/transport-details',
  '/species-details': 'part1/manual/species-details',
  '/species-list': 'part1/manual/species-list',
  '/processing-statement-required': 'part1/manual/processing-statement-required',
  '/processing-statement': 'part1/manual/processing-statement',
  '/non-manipulation-declaration-required': 'part1/manual/non-manipulation-declaration-required',
  '/non-manipulation-declaration': 'part1/manual/non-manipulation-declaration',
  '/upload-confirmation': 'part1/extraction/upload-confirmation',
  '/extracting': 'part1/extraction/extracting',
  '/processing': 'part1/extraction/processing',
  '/documents-ready': 'part1/extraction/documents-ready',
  '/change-catch-certificate-details': 'part1/extraction/change-catch-certificate-details',
  '/review-extraction-b': 'part1/review/review-extraction-b',
  '/check-answers': 'part1/submission/check-answers',
  '/declaration': 'part1/submission/declaration',
  '/confirmation': 'part1/submission/confirmation'
}

for (const [routePath, viewPath] of Object.entries(part1StaticViews)) {
  router.get(routePath, (req, res) => {
    if (routePath === '/confirmation') {
      const data = req.session.data
      data['country-of-export-region'] = getCountryExportRegion(data['country-of-export'])
      return res.render(viewPath, {
        confirmationSummary: getSubmissionConfirmationSummary(data)
      })
    }
    res.render(viewPath)
  })
}

// -------------------------------------------------------
// Importer details
// -------------------------------------------------------
const importerFields = [
  'importer-name',
  'importer-eori',
  'importer-address-line-1',
  'importer-address-line-2',
  'importer-town',
  'importer-postcode',
  'importer-email',
  'importer-phone'
]

router.get('/importer-details', (req, res) => {
  const data = req.session.data
  if (data['extraction-variant']) {
    for (const field of importerFields) {
      data[field] = ''
    }
  }
  data['extraction-variant'] = ''
  data['destination-port'] = ''
  data['arrival-date-day'] = ''
  data['arrival-date-month'] = ''
  data['arrival-date-year'] = ''
  res.render('part1/manual/importer-details')
})

router.post('/importer-details', (req, res) => {
  const data = req.session.data
  for (const field of importerFields) {
    data[field] = req.body[field] || ''
  }
  res.redirect('/transport-details')
})

// -------------------------------------------------------
// Transport details
// -------------------------------------------------------
router.get('/transport-details', (req, res) => {
  res.render('part1/manual/transport-details')
})

router.post('/transport-details', (req, res) => {
  const data = req.session.data
  const allowedTransportTypes = ['vessel', 'air', 'road']
  const transportType = req.body['transport-type']

  if (!allowedTransportTypes.includes(transportType)) {
    data['transport-type'] = ''
    return res.status(400).render('part1/manual/transport-details', { error: true })
  }

  data['transport-type'] = transportType
  const transportDetailFields = [
    'vessel-name',
    'vessel-flag',
    'bill-of-lading',
    'flight-number',
    'truck-registration',
    'container-number'
  ]
  for (const field of transportDetailFields) {
    if (Object.prototype.hasOwnProperty.call(req.body, field)) {
      data[field] = req.body[field] || ''
    }
  }
  res.redirect('/arrival-details')
})

// -------------------------------------------------------
// Arrival details
// -------------------------------------------------------
router.get('/arrival-details', (req, res) => {
  const data = req.session.data
  data['arrival-details-return-to'] = normalizeReviewExtractionReturnPath(req.query.returnTo)
  data['country-of-export-region'] = getCountryExportRegion(data['country-of-export'])
  res.render('part1/manual/arrival-details', {
    countriesJson: JSON.stringify(countryExportOptions)
  })
})

router.post('/arrival-details', (req, res) => {
  const data = req.session.data
  const errors = {}
  const errorList = []
  const addError = (key, id, message) => {
    errors[key] = message
    errorList.push({ id, message })
  }

  const allowedPorts = ['Dover', 'Felixstowe', 'Grimsby', 'Hull', 'Immingham', 'Liverpool', 'Portsmouth', 'Tilbury']
  data['destination-port'] = String(req.body['destination-port'] || '').trim()
  if (!allowedPorts.includes(data['destination-port'])) {
    addError('destination-port', 'destination-port', 'Select a port of entry.')
  }

  const day = String(req.body['arrival-date-day'] || '').trim()
  const month = String(req.body['arrival-date-month'] || '').trim()
  const year = String(req.body['arrival-date-year'] || '').trim()
  data['arrival-date-day'] = day
  data['arrival-date-month'] = month
  data['arrival-date-year'] = year

  const hasNumericDateParts = /^\d{1,2}$/.test(day) && /^\d{1,2}$/.test(month) && /^\d{4}$/.test(year)
  const arrivalDay = Number(day)
  const arrivalMonth = Number(month)
  const arrivalYear = Number(year)
  const arrivalDate = hasNumericDateParts ? new Date(arrivalYear, arrivalMonth - 1, arrivalDay) : null
  const isRealDate = arrivalDate && arrivalDate.getFullYear() === arrivalYear && arrivalDate.getMonth() === arrivalMonth - 1 && arrivalDate.getDate() === arrivalDay
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  if (!isRealDate || arrivalDate < today) {
    addError('arrival-date', 'arrival-date-day', 'Enter a valid expected arrival date that is today or in the future.')
  } else {
    data['arrival-date-day'] = String(arrivalDay).padStart(2, '0')
    data['arrival-date-month'] = String(arrivalMonth).padStart(2, '0')
  }

  const hour = String(req.body['arrival-time-hour'] || '').trim()
  const minute = String(req.body['arrival-time-minute'] || '').trim()
  data['arrival-time-hour'] = hour
  data['arrival-time-minute'] = minute
  const hourNumber = Number(hour)
  const minuteNumber = Number(minute)
  const hasValidTime = /^\d{1,2}$/.test(hour) && /^\d{1,2}$/.test(minute) && hourNumber >= 0 && hourNumber <= 23 && minuteNumber >= 0 && minuteNumber <= 59
  if (!hasValidTime) {
    addError('arrival-time', 'arrival-time-hour', 'Enter a valid expected arrival time.')
  } else {
    data['arrival-time-hour'] = String(hourNumber).padStart(2, '0')
    data['arrival-time-minute'] = String(minuteNumber).padStart(2, '0')
  }

  data['country-of-export-search'] = String(req.body['country-of-export-search'] || '').trim()
  data['country-of-export'] = String(req.body['country-of-export'] || '').trim()
  if (!originCountries.some(({ value }) => value === data['country-of-export'])) {
    addError('country-of-export', 'country-of-export-search', 'Select a country of export from the list.')
  }
  data['country-of-export-region'] = getCountryExportRegion(data['country-of-export'])
  data['ched-number'] = data['country-of-export-region'] === 'row' ? String(req.body['ched-number'] || '').trim() : ''
  if (data['country-of-export-region'] === 'row' && !data['ched-number']) {
    addError('ched-number', 'ched-number', 'Enter a CHED reference.')
  }

  if (errorList.length) {
    return res.status(400).render('part1/manual/arrival-details', {
      countriesJson: JSON.stringify(countryExportOptions),
      errors,
      errorList
    })
  }

  const returnTo = normalizeReviewExtractionReturnPath(data['arrival-details-return-to'])

  if (returnTo) {
    data['arrival-details-return-to'] = ''
    return res.redirect(returnTo)
  }

  const hasVariantFlow = Boolean(data['extraction-variant'])
  if (hasVariantFlow) {
    data['commodity-details-return-to'] = ''
    return res.redirect('/commodity-details')
  }
  return res.redirect('/species-details')
})

// -------------------------------------------------------
// Commodity details (Scenario A and Scenario B extraction journeys)
// -------------------------------------------------------
router.get('/commodity-details', (req, res) => {
  const data = req.session.data
  if (Object.prototype.hasOwnProperty.call(req.query, 'returnTo')) {
    data['commodity-details-return-to'] = normalizeReviewExtractionReturnPath(req.query.returnTo)
  }
  res.render('part1/extraction/commodity-details')
})

router.post('/commodity-details', (req, res) => {
  const data = req.session.data
  const action = req.body.action || 'continue'
  const returnTo = normalizeReviewExtractionReturnPath(data['commodity-details-return-to'])

  if (!Array.isArray(data['commodity-details-list'])) {
    data['commodity-details-list'] = []
  }

  const commodityCode = String(req.body['commodity-entry-code'] || '').trim()
  const species = String(req.body['commodity-entry-species'] || '').trim()
  const weight = String(req.body['commodity-entry-weight'] || '').trim()
  const hasAnyValue = Boolean(commodityCode || species || weight)
  const requireCurrentEntry = action === 'add-another' || hasAnyValue || data['commodity-details-list'].length === 0
  const errors = {}
  const errorList = []
  const addError = (key, message) => {
    errors[key] = message
    errorList.push({ id: key, message })
  }

  if (requireCurrentEntry) {
    if (!commodityCode) {
      addError('commodity-entry-code', 'Enter a commodity code.')
    }
    if (!species) {
      addError('commodity-entry-species', 'Enter a species.')
    }

    const validWeight = /^(?:\d+)(?:\.\d{1,2})?$/.test(weight) && Number(weight) > 0
    if (!weight) {
      addError('commodity-entry-weight', 'Enter a weight.')
    } else if (!validWeight) {
      addError('commodity-entry-weight', 'Enter a weight greater than 0 kg, using up to 2 decimal places.')
    }
  }

  if (action !== 'add-another' && hasAnyValue && !errorList.length) {
    addError('add-commodity', 'Add or remove your commodity before continuing.')
  }

  data['commodity-entry-code'] = commodityCode
  data['commodity-entry-species'] = species
  data['commodity-entry-weight'] = weight

  if (errorList.length) {
    return res.status(400).render('part1/extraction/commodity-details', { errors, errorList })
  }

  if (action === 'add-another') {
    data['commodity-details-list'].push({
      commodityCode,
      species,
      weight
    })

    data['commodity-entry-code'] = ''
    data['commodity-entry-species'] = ''
    data['commodity-entry-weight'] = ''
    return res.redirect('/commodity-details')
  }

  if (returnTo) {
    data['commodity-details-return-to'] = ''
    return res.redirect(returnTo)
  }

  res.redirect('/upload-documents')
})

router.get('/remove-commodity', (req, res) => {
  const index = parseInt(req.query.index, 10)
  const data = req.session.data
  if (Array.isArray(data['commodity-details-list']) && !isNaN(index)) {
    data['commodity-details-list'].splice(index, 1)
  }
  res.redirect('/commodity-details')
})

// -------------------------------------------------------
// Species details — save and add to species list
// -------------------------------------------------------
router.post('/species-details', (req, res) => {
  const data = req.session.data
  const body = req.body || {}

  // Build species entry
  let speciesName = body['species-name']
  if (speciesName === 'other' && body['species-name-other']) {
    speciesName = body['species-name-other']
  }

  const newSpecies = {
    name: speciesName,
    productForm: body['product-form'],
    commodityCode: body['commodity-code'],
    netWeight: body['net-weight'],
    grossWeight: body['gross-weight'],
    numberOfPackages: body['number-of-packages'],
    packagingType: body['packaging-type']
  }

  // Initialise list if needed
  if (!Array.isArray(data['species-list'])) {
    data['species-list'] = []
  }

  data['species-list'].push(newSpecies)

  // Clear single-species fields ready for the next entry
  delete data['species-name']
  delete data['species-name-other']
  delete data['product-form']
  delete data['commodity-code']
  delete data['net-weight']
  delete data['gross-weight']
  delete data['number-of-packages']
  delete data['packaging-type']

  res.redirect('/species-list')
})

// -------------------------------------------------------
// Species list — add another or continue
// -------------------------------------------------------
router.post('/species-list', (req, res) => {
  const addAnother = req.body['add-another-species']
  if (addAnother === 'yes') {
    res.redirect('/species-details')
  } else {
    if (req.session.data['extraction-variant'] === 'c') {
      res.redirect('/check-answers')
    } else {
      res.redirect('/catch-certificates')
    }
  }
})

// -------------------------------------------------------
// Remove a species from the list
// -------------------------------------------------------
router.get('/remove-species', (req, res) => {
  const index = parseInt(req.query.index, 10)
  const data = req.session.data
  if (Array.isArray(data['species-list']) && !isNaN(index)) {
    data['species-list'].splice(index, 1)
  }
  res.redirect('/species-list')
})

// -------------------------------------------------------
// Catch Certificates
// -------------------------------------------------------
router.get('/catch-certificates', (req, res) => {
  const data = req.session.data
  const returnTo = req.query.returnTo

  if (typeof returnTo === 'string') {
    const normalizedReturnTo = returnTo.startsWith('/') ? returnTo : '/' + returnTo
    data['catch-certificates-return-to'] = reviewExtractionReturnPaths.has(normalizedReturnTo) ? normalizedReturnTo : ''
  }

  res.render('part1/manual/catch-certificates')
})

router.post('/catch-certificates', (req, res) => {
  const data = req.session.data
  const body = req.body || {}
  const action = body.action

  if (!Array.isArray(data['catch-certificates'])) {
    data['catch-certificates'] = []
  }

  const uploadedFile = req.file || (Array.isArray(req.files) ? req.files[0] : null)
  const hasSelectedFile = Boolean(uploadedFile || body['catch-certificate-selected'] === 'true')

  if (hasSelectedFile) {
    const ref = buildGeneratedDocumentReference('CATCH.CC.UPLOAD', data['catch-certificates'].length + 1)
    data['catch-certificates'].push({
      filename: ref + '.pdf',
      reference: ref
    })
  }

  const wantsAnother = action === 'upload-another' || body['upload-another'] === 'true'

  // Do not progress until at least one certificate entry has been saved
  if (data['catch-certificates'].length === 0) {
    return res.redirect('/catch-certificates')
  }

  if (wantsAnother) {
    res.redirect('/catch-certificates')
  } else {
    const returnTo = data['catch-certificates-return-to']
    if (reviewExtractionReturnPaths.has(returnTo)) {
      data['catch-certificates-return-to'] = ''
      return res.redirect(returnTo)
    }
    res.redirect('/processing-statement-required')
  }
})

router.get('/remove-catch-certificate', (req, res) => {
  const index = parseInt(req.query.index, 10)
  const data = req.session.data
  if (Array.isArray(data['catch-certificates']) && !isNaN(index)) {
    data['catch-certificates'].splice(index, 1)
  }
  res.redirect('/catch-certificates')
})

// -------------------------------------------------------
// Processing Statement required?
// -------------------------------------------------------
router.post('/processing-statement-required', (req, res) => {
  const data = req.session.data
  data['has-processing-statement'] = req.body['has-processing-statement']

  if (data['has-processing-statement'] === 'yes') {
    return res.redirect('/processing-statement')
  }

  data['processing-statement'] = []
  res.redirect('/non-manipulation-declaration-required')
})

router.post('/processing-statement', (req, res) => {
  const data = req.session.data
  const body = req.body || {}
  const action = body.action

  if (!Array.isArray(data['processing-statement'])) {
    data['processing-statement'] = []
  }

  const uploadedFile = req.file || (Array.isArray(req.files) ? req.files[0] : null)
  const hasSelectedFile = Boolean(uploadedFile || body['processing-statement-selected'] === 'true')

  if (hasSelectedFile) {
    const ref = buildGeneratedDocumentReference('CATCH.PS.UPLOAD', data['processing-statement'].length + 1)
    data['processing-statement'].push({
      filename: ref + '.pdf',
      reference: ref
    })
  }

  const wantsAnother = action === 'upload-another' || body['upload-another'] === 'true'
  if (data['processing-statement'].length === 0) {
    return res.redirect('/processing-statement')
  }

  if (wantsAnother) {
    res.redirect('/processing-statement')
  } else {
    res.redirect('/non-manipulation-declaration-required')
  }
})

router.get('/remove-processing-statement', (req, res) => {
  const index = parseInt(req.query.index, 10)
  const data = req.session.data
  if (Array.isArray(data['processing-statement']) && !isNaN(index)) {
    data['processing-statement'].splice(index, 1)
  }
  res.redirect('/processing-statement')
})

// -------------------------------------------------------
// Non-Manipulation Declaration required?
// -------------------------------------------------------
router.post('/non-manipulation-declaration-required', (req, res) => {
  const data = req.session.data
  data['has-nmd'] = req.body['has-nmd']

  if (data['has-nmd'] === 'yes') {
    return res.redirect('/non-manipulation-declaration')
  }

  data['non-manipulation-documents'] = []
  res.redirect(getDocumentsCompleteRedirect(data))
})

router.post('/non-manipulation-declaration', (req, res) => {
  const data = req.session.data
  const body = req.body || {}
  const action = body.action

  if (!Array.isArray(data['non-manipulation-documents'])) {
    data['non-manipulation-documents'] = []
  }

  const uploadedFile = req.file || (Array.isArray(req.files) ? req.files[0] : null)
  const hasSelectedFile = Boolean(uploadedFile || body['nmd-selected'] === 'true')

  if (hasSelectedFile) {
    const ref = buildGeneratedDocumentReference('CATCH.NMD.UPLOAD', data['non-manipulation-documents'].length + 1)
    data['non-manipulation-documents'].push({
      filename: ref + '.pdf',
      reference: ref
    })
  }

  const wantsAnother = action === 'upload-another' || body['upload-another'] === 'true'
  if (data['non-manipulation-documents'].length === 0) {
    return res.redirect('/non-manipulation-declaration')
  }

  if (wantsAnother) {
    res.redirect('/non-manipulation-declaration')
  } else {
    res.redirect(getDocumentsCompleteRedirect(data))
  }
})

router.get('/remove-nmd', (req, res) => {
  const index = parseInt(req.query.index, 10)
  const data = req.session.data
  if (Array.isArray(data['non-manipulation-documents']) && !isNaN(index)) {
    data['non-manipulation-documents'].splice(index, 1)
  }
  res.redirect('/non-manipulation-declaration')
})

// -------------------------------------------------------
// Check answers — submit
// -------------------------------------------------------
router.post('/check-answers', (req, res) => {
  // Generate a reference number
  const refNumber = 'IMP-' + new Date().getFullYear() + '-' + Math.floor(100000 + Math.random() * 900000)
  req.session.data['reference-number'] = refNumber
  req.session.data['submission-kind'] = 'import'

  addUserSubmittedConsignment(req.session.data)

  res.redirect('/confirmation')
})

// =======================================================
// Document Upload & Extraction Journey
// =======================================================

// -------------------------------------------------------
// Upload guidance — store extraction variant from query param
// -------------------------------------------------------
router.get('/upload-guidance', (req, res) => {
  const variant = String(req.query.variant || 'a').toLowerCase()
  if (!supportedExtractionVariants.has(variant)) {
    return res.redirect('/')
  }

  const data = req.session.data
  data['extraction-variant'] = variant
  if (req.query.preserveData !== 'true') {
    data['destination-port'] = ''
    data['arrival-date-day'] = ''
    data['arrival-date-month'] = ''
    data['arrival-date-year'] = ''
    data['commodity-details-list'] = []
    data['commodity-entry-code'] = ''
    data['commodity-entry-species'] = ''
    data['commodity-entry-weight'] = ''
    data['uploaded-documents'] = []
    data['catch-cert-uploaded-files'] = []
    delete data['document-upload-scroll-y']
    delete data['document-upload-scroll-target']
  }
  res.render('part1/extraction/upload-guidance')
})

// -------------------------------------------------------
// Sign in
// -------------------------------------------------------
router.get('/sign-in', (req, res) => {
  res.render('part1/entry/sign-in')
})

router.post('/sign-in', (req, res) => {
  res.redirect('/arrival-details')
})

// -------------------------------------------------------
// Simulated document uploads for the extraction prototype
// -------------------------------------------------------
const renderDocumentUpload = (req, res, errorList = []) => {
  const data = req.session.data
  const uploadScrollY = data['document-upload-scroll-y']
  const uploadScrollTarget = data['document-upload-scroll-target']
  delete data['document-upload-scroll-y']
  delete data['document-upload-scroll-target']
  return res.render('part1/extraction/upload-documents', {
    documents: getUploadTableRows(data),
    showRemovedDocuments: req.body?.['_remove-document']
      ? req.body['_show-removed'] === 'yes'
      : req.query['_show-removed'] === 'yes',
    uploadScrollY,
    uploadScrollTarget,
    hasErrors: errorList.length > 0,
    errorList,
    uploadError: errorList.find((error) => error.href === '#file-upload-1')?.text
  })
}

router.get('/upload-documents', (req, res) => {
  renderDocumentUpload(req, res)
})

router.post('/upload-documents', (req, res) => {
  const data = req.session.data
  const documents = getUploadDocuments(data)
  const showError = (text) => {
    res.status(400)
    return renderDocumentUpload(req, res, [{ text, href: '#file-upload-1' }])
  }
  const saveScrollPosition = (target) => {
    const scrollY = req.body['_upload-scroll-y']
    if (typeof scrollY === 'string' && /^\d+$/.test(scrollY) && Number.isSafeInteger(Number(scrollY))) {
      data['document-upload-scroll-y'] = Number(scrollY)
      data['document-upload-scroll-target'] = target
    }
  }

  if (req.body['_remove-document']) {
    const index = documents.findIndex((document) => document.id === req.body['_remove-document'] && document.status !== 'removed')
    if (index === -1) return showError('This document could not be found. Refresh the page and try again.')
    const { id, filename, uploadedAt } = documents[index]
    documents[index] = { id, filename, uploadedAt, status: 'removed' }
    syncUploadedFileNames(data)
    saveScrollPosition('documents')
    return res.redirect('/upload-documents' + (req.body['_show-removed'] === 'yes' ? '?_show-removed=yes' : ''))
  }

  const batch = readUploadBatch(req.body)
  if (batch.error) return showError(batch.error)
  const result = addUploadBatch(data, batch.files, new Date(), Boolean(req.body['_upload-files']))
  if (result.error) return showError(result.error)
  const hasFailedUploads = result.added.some((document) => document.status === 'failed')
  if (req.body['_upload-action'] === 'add' || hasFailedUploads) {
    if (!result.added.length) return showError('Select at least one document to upload')
    saveScrollPosition('upload')
    return res.redirect('/upload-documents')
  }

  if (!documents.some((document) => document.status === 'uploaded')) {
    return showError('Upload at least one document successfully before continuing')
  }

  applyExtractionVariantData(data)
  return res.redirect('/extracting')
})

// -------------------------------------------------------
// Processing — route to the correct review variant
// -------------------------------------------------------
router.post('/processing', (req, res) => {
  const data = req.session.data
  applyExtractionVariantData(data)
  res.redirect('/extracting')
})

// -------------------------------------------------------
// Change catch certificate details
// -------------------------------------------------------
router.post('/change-catch-certificate-details', (req, res) => {
  const data = req.session.data
  const scenarioPrefix = 'scenario-a'

  data[scenarioPrefix + '-catch-certificate-reference'] = data['catch-certificate-reference'] || ''

  const catchFieldKey = scenarioPrefix + '-catch-fields'
  let updatedCatchFields = data[catchFieldKey]
  updatedCatchFields = upsertSummaryField(updatedCatchFields, 'Catch certificate number', data['catch-certificate-number'])
  updatedCatchFields = upsertSummaryField(updatedCatchFields, 'Vessel name(s), flag(s), validation date(s)', data['vessel-validation-summary'])
  updatedCatchFields = upsertSummaryField(updatedCatchFields, 'Catch description', data['catch-description'])
  data[catchFieldKey] = updatedCatchFields

  return res.redirect('/review-extraction-a')
})

router.get('/change-extracted-details', (req, res) => {
  const returnTo = req.query.returnTo
  const normalizedReturnTo = typeof returnTo === 'string' && returnTo.startsWith('/') ? returnTo : '/review-extraction-a'
  req.session.data['change-extracted-details-return-to'] = normalizedReturnTo
  res.render('part1/extraction/change-extracted-details')
})

router.post('/change-extracted-details', (req, res) => {
  const data = req.session.data
  seedReviewSummaryData(data)
  const returnTo = data['change-extracted-details-return-to'] || '/review-extraction-a'
  delete data['change-extracted-details-return-to']
  res.redirect(returnTo)
})

router.get('/review-extraction-a', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const totalDocuments = documents.length
  const documentsPerPage = 10
  const tableStatusPriority = {
    [scenarioAStatusKeys.needsReviewLowConfidence]: 1,
    [scenarioAStatusKeys.needsReviewMediumConfidence]: 2,
    [scenarioAStatusKeys.complete]: 3
  }
  const sortedTableDocuments = [...documents].sort((left, right) => {
    const priorityDifference = (tableStatusPriority[left.statusKey] || 99) - (tableStatusPriority[right.statusKey] || 99)
    if (priorityDifference !== 0) return priorityDifference

    const confidenceDifference = left.extractionConfidence - right.extractionConfidence
    if (confidenceDifference !== 0) return confidenceDifference

    return left.reference.localeCompare(right.reference)
  })
  const groupDocuments = (items) => {
    const groups = new Map()
    for (const document of items) {
      const key = document.sourceFileName || document.id
      if (!groups.has(key)) groups.set(key, { name: document.sourceFileName, documents: [] })
      groups.get(key).documents.push(document)
    }
    return Array.from(groups.values())
  }
  const groupedTableDocuments = groupDocuments(sortedTableDocuments).flatMap((group) => group.documents)
  const totalTablePages = Math.max(1, Math.ceil(totalDocuments / documentsPerPage))
  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage)
    ? 1
    : Math.min(Math.max(requestedTablePage, 1), totalTablePages)
  const tableStart = (tablePage - 1) * documentsPerPage
  const tableDocuments = groupedTableDocuments.slice(tableStart, tableStart + documentsPerPage)
  const tableDocumentGroups = groupDocuments(tableDocuments)
  const arrivalDay = String(data['arrival-date-day'] || '').trim()
  const arrivalMonth = String(data['arrival-date-month'] || '').trim()
  const arrivalYear = String(data['arrival-date-year'] || '').trim()
  const hasEnteredArrivalDate = Boolean(arrivalDay && arrivalMonth && arrivalYear)
  const expectedDateOfArrival = hasEnteredArrivalDate
    ? [arrivalDay.padStart(2, '0'), arrivalMonth.padStart(2, '0'), arrivalYear].join('/')
    : ''
  const arrivalHour = String(data['arrival-time-hour'] || '').trim()
  const arrivalMinute = String(data['arrival-time-minute'] || '').trim()
  const expectedArrivalTime = arrivalHour && arrivalMinute
    ? arrivalHour.padStart(2, '0') + ':' + arrivalMinute.padStart(2, '0')
    : ''
  const commodityDetails = Array.isArray(data['commodity-details-list']) ? data['commodity-details-list'] : []

  const buildReviewExtractionAUrl = (summaryPage) => {
    const query = []
    if (summaryPage > 1) query.push('tablePage=' + summaryPage)
    return basePath + '/review-extraction-a' + (query.length ? '?' + query.join('&') : '')
  }

  const tablePaginationItems = []
  for (let pageNumber = 1; pageNumber <= totalTablePages; pageNumber++) {
    tablePaginationItems.push({
      number: pageNumber,
      current: pageNumber === tablePage,
      href: buildReviewExtractionAUrl(pageNumber) + '#document-summary'
    })
  }

  res.render('part1/review/review-extraction-a', {
    extractionSummary: data['scenario-a-summary'],
    totalDocuments,
    tableDocuments,
    tableDocumentGroups,
    tablePage,
    totalTablePages,
    showTablePagination: totalDocuments > documentsPerPage,
    tablePaginationItems,
    tablePreviousUrl: tablePage > 1 ? buildReviewExtractionAUrl(tablePage - 1) + '#document-summary' : '',
    tableNextUrl: tablePage < totalTablePages ? buildReviewExtractionAUrl(tablePage + 1) + '#document-summary' : '',
    commodityDetails,
    draftReference: data['dashboard-draft-reference'],
    consignmentDetails: {
      portOfEntry: data['destination-port'],
      expectedDateOfArrival,
      expectedArrivalTime,
      countryOfExport: data['country-of-export'],
      requiresChed: getCountryExportRegion(data['country-of-export']) === 'row',
      chedReference: data['ched-number']
    }
  })
})

router.get('/review-extraction-a/dashboard', (req, res) => {
  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)
  const query = tablePage > 1 ? '?tablePage=' + tablePage : ''
  return res.redirect('/review-extraction-a' + query + '#document-summary')
})

router.get('/review-extraction-a/document/:documentId', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)

  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const documentIndex = documents.findIndex((item) => item.id === document.id) + 1
  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)
  const reviewPageUrl = basePath + '/review-extraction-a' + (tablePage > 1 ? '?tablePage=' + tablePage : '') + '#document-summary'

  const applicableGroups = getGroupForDocument(document.documentType)
  const taskListItems = applicableGroups.map((group) => {
    const { status, tagClass } = getGroupStatus(group, document)
    const summary = buildGroupSummary(group, document)
    
    const taskUrl = basePath + '/review-extraction-a/document/' + document.id + '/edit-group/' + group.key + (tablePage > 1 ? '?tablePage=' + tablePage : '')
    
    const item = {
      title: {
        text: group.title
      },
      href: taskUrl,
      status: {
        tag: {
          text: status,
          classes: tagClass
        }
      }
    }
    
    if (summary) {
      item.hint = {
        text: summary
      }
    }
    
    return item
  })

  res.render('part1/review/review-extraction-a-document-task-list', {
    document,
    documentIndex,
    totalDocuments: documents.length,
    tablePage,
    taskListItems,
    showBackLink: true,
    backLinkHref: reviewPageUrl
  })
})

router.get('/review-extraction-a/document/:documentId/change', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)
  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  res.render('part1/review/review-extraction-a-document-change', {
    document,
    tablePage
  })
})

router.get('/review-extraction-a/document/:documentId/change/:sectionKey', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)
  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  if (req.params.sectionKey === 'extracted-fields') {
    const extractedSection = Array.isArray(document.detailSections)
      ? document.detailSections.find((section) => section.key === 'extracted-fields')
      : null

    if (!extractedSection || !Array.isArray(extractedSection.rows)) {
      const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
      return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
    }

    const sectionFields = extractedSection.rows.map((row, rowIndex) => {
      const fieldKey = row.fieldKey || buildScenarioAExtractedFieldKey(row.label, rowIndex)
      const fieldControl = getScenarioAExtractedFieldControl(row.label, row.value)

      return {
        key: fieldKey,
        label: row.label,
        value: row.value || '',
        control: fieldControl.control,
        rows: fieldControl.rows
      }
    })

    return res.render(getScenarioADocumentChangeTemplate(document.documentType), {
      document,
      sectionKey: req.params.sectionKey,
      sectionTitle: extractedSection.title,
      sectionFields,
      tablePage
    })
  }

  const sectionConfig = scenarioASectionEditConfigs[req.params.sectionKey]
  if (!sectionConfig) {
    const tablePageQuery = req.query.tablePage ? '?tablePage=' + encodeURIComponent(req.query.tablePage) : ''
    return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
  }
  const sectionFields = sectionConfig.fields.map((field) => ({
    ...field,
    value: Object.prototype.hasOwnProperty.call(document, field.key) ? document[field.key] : ''
  }))

  res.render('part1/review/review-extraction-a-document-card-change', {
    document,
    sectionKey: req.params.sectionKey,
    sectionTitle: sectionConfig.title,
    sectionFields,
    tablePage
  })
})

router.post('/review-extraction-a/document/:documentId/change/:sectionKey', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)
  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  if (req.params.sectionKey === 'extracted-fields') {
    const extractedSection = Array.isArray(document.detailSections)
      ? document.detailSections.find((section) => section.key === 'extracted-fields')
      : null

    if (!extractedSection || !Array.isArray(extractedSection.rows)) {
      const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
      return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
    }

    if (!data['scenario-a-document-overrides'] || typeof data['scenario-a-document-overrides'] !== 'object') {
      data['scenario-a-document-overrides'] = {}
    }

    const existingOverride = (data['scenario-a-document-overrides'][document.id] && typeof data['scenario-a-document-overrides'][document.id] === 'object')
      ? data['scenario-a-document-overrides'][document.id]
      : {}
    const existingHighConfidenceEditedFields = Array.isArray(existingOverride.__highConfidenceEditedFields)
      ? existingOverride.__highConfidenceEditedFields
      : []
    const normalizeValue = (value) => String(value || '').trim()
    const extractedFieldOverrides = (existingOverride.__extractedFieldOverrides && typeof existingOverride.__extractedFieldOverrides === 'object')
      ? { ...existingOverride.__extractedFieldOverrides }
      : {}
    const newlyPromotedFieldKeys = []

    for (const [rowIndex, row] of extractedSection.rows.entries()) {
      const fieldKey = row.fieldKey || buildScenarioAExtractedFieldKey(row.label, rowIndex)
      const fieldValue = normalizeValue(req.body[fieldKey])
      extractedFieldOverrides[fieldKey] = fieldValue

      if (fieldValue) {
        newlyPromotedFieldKeys.push(fieldKey)
      }
    }

    const highConfidenceEditedFields = Array.from(new Set([...existingHighConfidenceEditedFields, ...newlyPromotedFieldKeys]))

    data['scenario-a-document-overrides'][document.id] = {
      ...existingOverride,
      __extractedFieldOverrides: extractedFieldOverrides,
      __highConfidenceEditedFields: highConfidenceEditedFields
    }

    const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
    return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
  }

  const sectionConfig = scenarioASectionEditConfigs[req.params.sectionKey]
  if (!sectionConfig) {
    const tablePageQuery = req.query.tablePage ? '?tablePage=' + encodeURIComponent(req.query.tablePage) : ''
    return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
  }
  const normalizeValue = (value) => String(value || '').trim()
  const sectionOverride = {}

  for (const field of sectionConfig.fields) {
    sectionOverride[field.key] = normalizeValue(req.body[field.key])
  }

  if (!data['scenario-a-document-overrides'] || typeof data['scenario-a-document-overrides'] !== 'object') {
    data['scenario-a-document-overrides'] = {}
  }

  const existingOverride = (data['scenario-a-document-overrides'][document.id] && typeof data['scenario-a-document-overrides'][document.id] === 'object')
    ? data['scenario-a-document-overrides'][document.id]
    : {}
  const existingHighConfidenceEditedFields = Array.isArray(existingOverride.__highConfidenceEditedFields)
    ? existingOverride.__highConfidenceEditedFields
    : []
  const newlyPromotedFieldKeys = sectionConfig.fields
    .filter((field) => sectionOverride[field.key])
    .map((field) => field.key)
  const highConfidenceEditedFields = Array.from(new Set([...existingHighConfidenceEditedFields, ...newlyPromotedFieldKeys]))

  data['scenario-a-document-overrides'][document.id] = {
    ...existingOverride,
    ...sectionOverride,
    __highConfidenceEditedFields: highConfidenceEditedFields
  }

  const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
  return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
})

router.post('/review-extraction-a/document/:documentId/change', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)
  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  const normalizeValue = (value) => String(value || '').trim()
  const override = {
    documentType: normalizeValue(req.body.documentType),
    documentNumber: normalizeValue(req.body.documentNumber),
    vessel: normalizeValue(req.body.vessel),
    flagState: normalizeValue(req.body.flagState),
    species: normalizeValue(req.body.species),
    scientificName: normalizeValue(req.body.scientificName),
    productCode: normalizeValue(req.body.productCode),
    catchArea: normalizeValue(req.body.catchArea),
    catchDates: normalizeValue(req.body.catchDates),
    catchNetWeight: normalizeValue(req.body.catchNetWeight),
    importerDetails: normalizeValue(req.body.importerDetails),
    exporterDetails: normalizeValue(req.body.exporterDetails),
    processingStatementReference: normalizeValue(req.body.processingStatementReference),
    shipmentTransportReference: normalizeValue(req.body.shipmentTransportReference)
  }

  if (!data['scenario-a-document-overrides'] || typeof data['scenario-a-document-overrides'] !== 'object') {
    data['scenario-a-document-overrides'] = {}
  }
  const existingOverride = (data['scenario-a-document-overrides'][document.id] && typeof data['scenario-a-document-overrides'][document.id] === 'object')
    ? data['scenario-a-document-overrides'][document.id]
    : {}
  const existingHighConfidenceEditedFields = Array.isArray(existingOverride.__highConfidenceEditedFields)
    ? existingOverride.__highConfidenceEditedFields
    : []
  data['scenario-a-document-overrides'][document.id] = {
    ...existingOverride,
    ...override,
    __highConfidenceEditedFields: existingHighConfidenceEditedFields
  }

  const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
  return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
})

router.get('/review-extraction-a/document/:documentId/edit-group/:groupKey', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)

  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const applicableGroups = getGroupForDocument(document.documentType)
  const group = applicableGroups.find((g) => g.key === req.params.groupKey)

  if (!group) {
    return res.redirect('/review-extraction-a/document/' + document.id)
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  const sections = Array.isArray(document.detailSections)
    ? document.detailSections.filter((section) => group.sections.includes(section.key))
    : []

  const { previousKey: previousGroupKey, nextKey: nextGroupKey } = getPreviousAndNextGroupKeys(req.params.groupKey, applicableGroups)
  const previousGroup = applicableGroups.find((g) => g.key === previousGroupKey)
  const nextGroup = applicableGroups.find((g) => g.key === nextGroupKey)

  const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''

  const pagination = {}
  if (previousGroup) {
    pagination.previous = {
      href: basePath + '/review-extraction-a/document/' + document.id + '/edit-group/' + previousGroupKey + tablePageQuery,
      text: 'Previous',
      labelText: previousGroup.title
    }
  }
  if (nextGroup) {
    pagination.next = {
      href: basePath + '/review-extraction-a/document/' + document.id + '/edit-group/' + nextGroupKey + tablePageQuery,
      text: 'Next',
      labelText: nextGroup.title
    }
  }

  res.render('part1/review/review-extraction-a-document-edit-group', {
    document,
    groupKey: req.params.groupKey,
    groupTitle: group.title,
    sections,
    pagination: Object.keys(pagination).length > 0 ? pagination : null,
    tablePage,
    backLinkHref: basePath + '/review-extraction-a/document/' + document.id + tablePageQuery,
    showBackLink: true
  })
})

router.post('/review-extraction-a/document/:documentId/edit-group/:groupKey', (req, res) => {
  const data = req.session.data
  data['extraction-variant'] = 'a'
  applyExtractionVariantData(data)

  const documents = Array.isArray(data['scenario-a-documents']) ? data['scenario-a-documents'] : []
  const document = documents.find((item) => item.id === req.params.documentId)

  if (!document) {
    return res.redirect('/review-extraction-a#document-summary')
  }

  const applicableGroups = getGroupForDocument(document.documentType)
  const group = applicableGroups.find((g) => g.key === req.params.groupKey)

  if (!group) {
    return res.redirect('/review-extraction-a/document/' + document.id)
  }

  const requestedTablePage = parseInt(req.query.tablePage, 10)
  const tablePage = Number.isNaN(requestedTablePage) ? 1 : Math.max(requestedTablePage, 1)

  const normalizeValue = (value) => String(value || '').trim()

  if (!data['scenario-a-document-overrides'] || typeof data['scenario-a-document-overrides'] !== 'object') {
    data['scenario-a-document-overrides'] = {}
  }

  const existingOverride = (data['scenario-a-document-overrides'][document.id] && typeof data['scenario-a-document-overrides'][document.id] === 'object')
    ? data['scenario-a-document-overrides'][document.id]
    : {}
  const existingHighConfidenceEditedFields = Array.isArray(existingOverride.__highConfidenceEditedFields)
    ? existingOverride.__highConfidenceEditedFields
    : []
  const manuallyUpdatedFieldKeys = new Set(Array.isArray(existingOverride.__manuallyUpdatedFieldKeys)
    ? existingOverride.__manuallyUpdatedFieldKeys
    : [])
  const manuallyAddedFieldKeys = new Set(Array.isArray(existingOverride.__manuallyAddedFieldKeys)
    ? existingOverride.__manuallyAddedFieldKeys
    : [])

  const groupOverride = {}
  const newlyPromotedFieldKeys = []

  for (const sectionKey of group.sections) {
    const sectionConfig = scenarioASectionEditConfigs[sectionKey]
    if (sectionConfig) {
      for (const field of sectionConfig.fields) {
        let fieldValue
        if (field.reviewControl === 'date') {
          const dateParts = [req.body[field.key + '-day'], req.body[field.key + '-month'], req.body[field.key + '-year']]
            .map(normalizeValue)
          fieldValue = dateParts.some(Boolean) ? dateParts.join('/') : ''
        } else {
          fieldValue = normalizeValue(req.body[field.key])
        }
        groupOverride[field.key] = fieldValue

        const previousValue = normalizeValue(document[field.key])
        const comparablePreviousValue = field.suffix === 'kg'
          ? previousValue.replace(/\s*kg$/i, '').trim()
          : previousValue
        const valueChanged = fieldValue !== comparablePreviousValue

        if (valueChanged && !manuallyUpdatedFieldKeys.has(field.key) && !manuallyAddedFieldKeys.has(field.key)) {
          if (comparablePreviousValue) {
            manuallyUpdatedFieldKeys.add(field.key)
          } else {
            manuallyAddedFieldKeys.add(field.key)
          }
        }

        if (fieldValue && valueChanged) {
          newlyPromotedFieldKeys.push(field.key)
        }
      }
    }
  }

  const highConfidenceEditedFields = Array.from(new Set([...existingHighConfidenceEditedFields, ...newlyPromotedFieldKeys]))

  data['scenario-a-document-overrides'][document.id] = {
    ...existingOverride,
    ...groupOverride,
    __highConfidenceEditedFields: highConfidenceEditedFields,
    __manuallyUpdatedFieldKeys: Array.from(manuallyUpdatedFieldKeys),
    __manuallyAddedFieldKeys: Array.from(manuallyAddedFieldKeys)
  }

  const tablePageQuery = tablePage > 1 ? '?tablePage=' + tablePage : ''
  return res.redirect('/review-extraction-a/document/' + document.id + tablePageQuery)
})

// -------------------------------------------------------
// Review extraction — Scenario A (multiple documents)
// -------------------------------------------------------
router.post('/review-extraction-a', (req, res) => {
  res.redirect('/declaration')
})

// -------------------------------------------------------
// Review extraction — Scenario B (extraction failed)
// -------------------------------------------------------
router.post('/review-extraction-b', (req, res) => {
  res.redirect('/upload-documents')
})

router.post('/declaration', (req, res) => {
  const data = req.session.data
  const confirmation = req.body['documents-confirmed']
  const isConfirmed = Array.isArray(confirmation)
    ? confirmation.includes('confirmed')
    : confirmation === 'confirmed'
  data['documents-confirmed'] = isConfirmed ? 'confirmed' : ''
  data['declaration-confirmed'] = isConfirmed ? 'confirmed' : ''

  if (!isConfirmed) {
    return res.status(400).render('part1/submission/declaration', {
      errorList: [{ id: 'documents-confirmed', message: 'Confirm the declaration above' }]
    })
  }

  if (!data['reference-number']) {
    data['reference-number'] = 'IUU-' + new Date().getFullYear() + '-' + Math.floor(100000 + Math.random() * 900000)
  }

  addUserSubmittedConsignment(data)

  res.redirect('/confirmation')
})
