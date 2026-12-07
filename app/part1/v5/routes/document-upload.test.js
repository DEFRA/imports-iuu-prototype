const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const {
  MAX_FILE_SIZE,
  addUploadBatch,
  getUploadDocuments,
  getUploadTableRows
} = require('./document-upload-service')

const handlers = new Map()
const router = {
  use: () => {},
  get: (route, handler) => handlers.set(`GET ${route}`, handler),
  post: (route, handler) => handlers.set(`POST ${route}`, handler)
}
const filename = path.join(__dirname, 'index.js')
const localRequire = createRequire(filename)
const routeRequire = (name) => name === 'govuk-prototype-kit'
  ? { requests: { setupRouter: () => router, serveDirectory: () => {} }, views: { addFilter: () => {} } }
  : localRequire(name)
routeRequire.resolve = localRequire.resolve.bind(localRequire)
const routeModule = { exports: {} }
vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', 'exports', '__filename', '__dirname'])(
  routeRequire, routeModule, routeModule.exports, filename, __dirname
)

const file = (name = 'catch.pdf', size = 100, type = 'application/pdf') => ({ name, size, type })
const request = (method, data, body = {}, query = {}) => {
  const result = {}
  const response = {
    status: (status) => { result.status = status; return response },
    render: (template, model) => { result.template = template; result.model = model },
    redirect: (location) => { result.location = location }
  }
  handlers.get(`${method} /upload-documents`)({ session: { data }, body, query }, response)
  if (method === 'POST' && result.location?.startsWith('/upload-documents')) {
    const url = new URL(result.location, 'http://localhost')
    Object.assign(result, request('GET', data, {}, Object.fromEntries(url.searchParams)))
  }
  return result
}
const upload = (data, files) => request('POST', data, {
  '_upload-action': 'add',
  '_upload-files': JSON.stringify(files)
})

test('empty upload and continuation show errors without creating records', () => {
  const data = {}
  assert.equal(upload(data, []).model.uploadError, 'Select at least one document to upload')
  const result = request('POST', data, { '_upload-action': 'continue' })
  assert.equal(result.status, 400)
  assert.equal(result.model.uploadError, 'Upload at least one document successfully before continuing')
  assert.deepEqual(data['uploaded-documents'], [])
})

test('successful uploads and removals do not show success banners', () => {
  const data = {}
  const result = upload(data, [file()])
  assert.equal(result.model.uploadNotice, undefined)
  assert.equal(result.model.documents[0].statusLabel, 'Uploaded')
  const removed = request('POST', data, { '_remove-document': data['uploaded-documents'][0].id })
  assert.equal(removed.model.uploadNotice, undefined)
  assert.equal(data['document-upload-notice'], undefined)
  assert.equal(removed.model.documents[0].statusLabel, 'Removed')
  assert.equal(removed.model.showRemovedDocuments, false)
  assert.deepEqual(data['catch-cert-uploaded-files'], [])
})

test('successful and failed additions restore their scroll position without a summary banner', () => {
  const data = {}
  const result = request('POST', data, {
    '_upload-action': 'add',
    '_upload-files': JSON.stringify([file()]),
    '_upload-scroll-y': '540'
  })
  assert.equal(result.model.uploadScrollY, 540)
  assert.equal(request('GET', data).model.uploadScrollY, undefined)
  const failed = request('POST', data, {
    '_upload-action': 'add',
    '_upload-files': JSON.stringify([file('large.pdf', MAX_FILE_SIZE + 1)]),
    '_upload-scroll-y': '540'
  })
  assert.equal(failed.model.uploadScrollY, 540)
  assert.equal(failed.model.hasErrors, false)
  assert.deepEqual(failed.model.errorList, [])
  assert.equal(failed.model.documents[1].statusLabel, 'Failed')
  for (const value of ['not-a-position', '-5', 'Infinity', '9007199254740992']) {
    const invalidPosition = request('POST', data, {
      '_upload-action': 'add',
      '_upload-files': JSON.stringify([file()]),
      '_upload-scroll-y': value
    })
    assert.equal(invalidPosition.model.uploadScrollY, undefined)
  }
})

test('removing a document restores the scroll position and returns focus to the table', () => {
  for (const [value, expected] of [['540', 540], ['0', 0], ['-1', undefined], ['invalid', undefined]]) {
    const data = {}
    upload(data, [file()])
    const result = request('POST', data, {
      '_remove-document': data['uploaded-documents'][0].id,
      '_upload-scroll-y': value
    })
    assert.equal(result.model.uploadScrollY, expected)
    assert.equal(result.model.uploadScrollTarget, expected === undefined ? undefined : 'documents')
    assert.equal(request('GET', data).model.uploadScrollY, undefined)
  }
})

test('accepts 20 files, rejects an entire batch of 21 and permits later batches', () => {
  const data = {}
  assert.equal(upload(data, Array.from({ length: 20 }, () => file())).location, '/upload-documents')
  const saved = structuredClone(data['uploaded-documents'])
  const rejected = upload(data, Array.from({ length: 21 }, () => file()))
  assert.equal(rejected.status, 400)
  assert.equal(rejected.model.uploadError, 'Select no more than 20 files at a time')
  assert.deepEqual(data['uploaded-documents'], saved)
  upload(data, [file()])
  assert.equal(data['uploaded-documents'].length, 21)
  assert.equal(new Set(data['uploaded-documents'].map(({ id }) => id)).size, 21)
})

test('validates exact size boundaries and preserves successes beside individual failures', () => {
  const data = {}
  const result = upload(data, [
    file('below.pdf', MAX_FILE_SIZE - 1),
    file('limit.pdf', MAX_FILE_SIZE),
    file('large.pdf', MAX_FILE_SIZE + 1),
    file('empty.pdf', 0),
    file('wrong.txt', 10, 'text/plain'),
    file('mismatch.png', 10, 'application/pdf'),
    file('photo.JPEG', 10, 'image/jpeg'),
    file('scan.PNG', 10, '')
  ])
  assert.equal(result.model.hasErrors, false)
  assert.deepEqual(data['uploaded-documents'].map(({ status }) => status), [
    'uploaded', 'uploaded', 'failed', 'failed', 'failed', 'failed', 'uploaded', 'uploaded'
  ])
  assert.deepEqual(data['catch-cert-uploaded-files'], ['below.pdf', 'limit.pdf', 'photo.JPEG', 'scan.PNG'])
  assert.equal(data['uploaded-documents'][2].failureReason, 'File must be 10MB or smaller')
  assert.match(data['uploaded-documents'][3].failureReason, /empty/)
  assert.deepEqual(result.model.errorList, [])
  assert.equal(result.model.uploadNotice, undefined)
  const saved = structuredClone(data['uploaded-documents'])
  assert.equal(request('GET', data).model.hasErrors, false)
  assert.deepEqual(data['uploaded-documents'], saved)
})

test('duplicate filenames have distinct IDs and removing one preserves the other', () => {
  const data = {}
  upload(data, [file(), file()])
  const [first, second] = structuredClone(data['uploaded-documents'])
  assert.notEqual(first.id, second.id)
  assert.equal(request('POST', data, { '_remove-document': first.id }).location, '/upload-documents')
  assert.deepEqual(data['uploaded-documents'], [
    { id: first.id, filename: first.filename, uploadedAt: first.uploadedAt, status: 'removed' },
    second
  ])
  assert.deepEqual(data['catch-cert-uploaded-files'], ['catch.pdf'])
  assert.equal(request('GET', data).model.documents[1].id, second.id)
  request('POST', data, { '_remove-document': second.id })
  assert.deepEqual(request('GET', data).model.documents.map((document) => document.status), ['removed', 'removed'])
  assert.deepEqual(data['catch-cert-uploaded-files'], [])
})

test('failed attempts can be removed and an unknown removal is explicitly reported', () => {
  const data = {}
  upload(data, [file('too-large.pdf', MAX_FILE_SIZE + 1)])
  const saved = structuredClone(data['uploaded-documents'])
  assert.equal(request('POST', data, { '_remove-document': 'missing' }).status, 400)
  assert.deepEqual(data['uploaded-documents'], saved)
  request('POST', data, { '_remove-document': saved[0].id })
  assert.deepEqual(data['uploaded-documents'], [{
    id: saved[0].id, filename: saved[0].filename, uploadedAt: saved[0].uploadedAt, status: 'removed'
  }])
  assert.equal(request('POST', data, { '_remove-document': saved[0].id }).status, 400)
})

test('removed files are hidden by default, can be shown without JavaScript and cannot be used to continue', () => {
  const nunjucks = createRequire(require.resolve('govuk-prototype-kit'))('nunjucks')
  const root = path.resolve(__dirname, '../../../..')
  const env = new nunjucks.Environment(new nunjucks.FileSystemLoader([
    root, path.join(root, 'node_modules/govuk-frontend/dist')
  ]), { autoescape: true })
  const data = {}
  upload(data, [file('removed.pdf')])
  const original = data['uploaded-documents'][0]
  const render = (model) => env.renderString(
    '{% from "app/views/components/document-table.njk" import renderDocumentTable with context %}{{ renderDocumentTable(documents, "upload-form", "upload", showRemovedDocuments) }}',
    { ...model, basePath: '/part1/v5' }
  )
  const activeView = render(request('GET', data).model)
  assert.match(activeView, /form="document-table-filter" formmethod="post" name="_remove-document"/)
  request('POST', data, { '_remove-document': original.id })
  const defaultView = render(request('GET', data).model)
  assert.match(defaultView, /data-removed-document hidden/)
  assert.match(defaultView, /data-no-visible-documents>/)
  assert.match(defaultView, /form="document-table-filter"/)
  assert.match(defaultView, /Update table/)
  assert.ok(defaultView.indexOf('Uploaded documents</h2>') < defaultView.indexOf('Show removed files'))
  assert.ok(defaultView.indexOf('Show removed files') < defaultView.indexOf('<table'))
  const shown = render(request('GET', data, {}, { '_show-removed': 'yes' }).model)
  assert.match(shown, /data-removed-document>/)
  assert.match(shown, /data-no-visible-documents hidden/)
  assert.match(shown, /Removed/)
  assert.doesNotMatch(shown, /name="_remove-document"/)
  assert.equal(request('POST', data, { '_upload-action': 'continue' }).model.uploadError, 'Upload at least one document successfully before continuing')
})

test('removing a file retains the current show removed selection, including on errors', () => {
  const data = {}
  upload(data, [file('first.pdf'), file('second.pdf')])
  const [first, second] = data['uploaded-documents']
  const shown = request('POST', data, {
    '_remove-document': first.id, '_show-removed': 'yes', '_upload-scroll-y': '540'
  })
  assert.equal(shown.location, '/upload-documents?_show-removed=yes')
  assert.equal(shown.model.showRemovedDocuments, true)
  assert.equal(shown.model.uploadScrollY, 540)
  assert.equal(shown.model.uploadScrollTarget, 'documents')
  assert.equal(shown.model.documents[0].status, 'removed')

  const error = request('POST', data, { '_remove-document': 'missing', '_show-removed': 'yes' })
  assert.equal(error.status, 400)
  assert.equal(error.model.showRemovedDocuments, true)

  const hidden = request('POST', data, { '_remove-document': second.id })
  assert.equal(hidden.location, '/upload-documents')
  assert.equal(hidden.model.showRemovedDocuments, false)
  assert.equal(request('GET', data).model.showRemovedDocuments, false)
})

test('upload dates use chronological sort values, including missing dates', () => {
  const data = { 'uploaded-documents': [
    { id: 'one', filename: 'one.pdf', status: 'uploaded', uploadedAt: '2026-07-01T10:00:00+02:00' },
    { id: 'two', filename: 'two.pdf', status: 'uploaded', uploadedAt: '2026-07-01T09:00:00Z' },
    { id: 'three', filename: 'three.pdf', status: 'uploaded', uploadedAt: null }
  ] }
  const rows = getUploadTableRows(data)
  assert.ok(rows[0].uploadedAtSortValue < rows[1].uploadedAtSortValue)
  assert.equal(rows[2].uploadedAtSortValue, -1)
})

test('continuation uses only successful uploads while retaining failed rows on revisits', () => {
  for (const variant of ['a', 'b']) {
    const data = { 'extraction-variant': variant }
    const added = request('POST', data, {
      '_upload-action': 'continue',
      '_upload-files': JSON.stringify([file(), file('failed.pdf', MAX_FILE_SIZE + 1)])
    })
    assert.equal(added.location, '/upload-documents')
    assert.equal(added.model.hasErrors, false)
    const saved = structuredClone(data['uploaded-documents'])
    assert.equal(request('POST', data, { '_upload-action': 'continue' }).location, '/extracting')
    assert.deepEqual(data['catch-cert-uploaded-files'], ['catch.pdf'])
    assert.deepEqual(data['uploaded-documents'], saved)
    assert.equal(request('GET', data).model.documents[1].status, 'failed')
  }
  const failedOnly = {}
  upload(failedOnly, [file('failed.pdf', MAX_FILE_SIZE + 1)])
  assert.equal(request('POST', failedOnly, { '_upload-action': 'continue' }).status, 400)
})

test('invalid file metadata leaves previously saved records unchanged', () => {
  const data = {}
  upload(data, [file()])
  const saved = structuredClone(data['uploaded-documents'])
  for (const metadata of ['not-json', '{}', '[null]', JSON.stringify([file('bad.pdf', -1)]), JSON.stringify([{ name: 'missing-size.pdf' }])]) {
    assert.equal(request('POST', data, { '_upload-files': metadata }).status, 400)
    assert.deepEqual(data['uploaded-documents'], saved)
  }
})

test('without JavaScript, validates filenames and batch limits without inventing file sizes', () => {
  const data = {}
  const result = request('POST', data, {
    '_upload-action': 'add',
    '_document-files': ['C:\\fakepath\\catch.pdf', 'catch.pdf', 'invalid.exe']
  })
  assert.equal(result.model.hasErrors, false)
  assert.deepEqual(data['uploaded-documents'].map(({ filename }) => filename), ['catch.pdf', 'catch.pdf', 'invalid.exe'])
  assert.equal(data['uploaded-documents'][0].size, null)
  assert.equal(data['uploaded-documents'][2].status, 'failed')
  const saved = structuredClone(data['uploaded-documents'])
  const rejected = request('POST', data, {
    '_upload-action': 'add',
    '_document-files': Array.from({ length: 21 }, () => 'catch.pdf')
  })
  assert.equal(rejected.status, 400)
  assert.deepEqual(data['uploaded-documents'], saved)
})

test('older filename-only sessions gain stable IDs without fabricated timestamps', () => {
  const data = { 'uploaded-documents': [{ filename: 'old.pdf' }] }
  const [record] = getUploadDocuments(data)
  const id = record.id
  assert.equal(record.uploadedAt, null)
  assert.equal(getUploadDocuments(data)[0].id, id)
  assert.equal(getUploadTableRows(data)[0].uploadedAtDisplay, 'Not recorded')
})

test('records preserve timestamps across revisits and remain isolated between drafts', () => {
  const first = {}
  const second = {}
  addUploadBatch(first, [file()], new Date('2026-07-01T10:15:00Z'))
  assert.equal(getUploadTableRows(first)[0].uploadedAtDisplay, '01/07/2026 11:15')
  const record = structuredClone(first['uploaded-documents'][0])
  request('GET', first)
  assert.deepEqual(first['uploaded-documents'][0], record)
  assert.deepEqual(getUploadDocuments(second), [])
  assert.equal(request('GET', first).model.uploadNotice, undefined)
})

test('enhanced upload transitions have independent 1–3 second deadlines and quick failures without changing outcomes', (t) => {
  let random = 0
  t.mock.method(Math, 'random', () => random)
  const now = new Date('2026-07-01T10:15:00Z')
  const data = {}
  addUploadBatch(data, [file('first.pdf')], now, true)
  random = 0.999999
  addUploadBatch(data, [file('second.pdf'), file('wrong.txt', 10, 'text/plain')], now, true)
  const records = data['uploaded-documents']
  assert.deepEqual(records.map((record) => record.uploadTransitionEndsAt - now.getTime()), [1000, 3000, 200])
  assert.deepEqual(records.map((record) => record.status), ['uploaded', 'uploaded', 'failed'])
  assert.deepEqual(data['catch-cert-uploaded-files'], ['first.pdf', 'second.pdf'])
  assert.equal(getUploadTableRows(data, new Date(now.getTime() + 200))[2].uploadTransitionEndsAt, undefined)
  assert.equal(getUploadTableRows(data, new Date(now.getTime() + 1000))[0].uploadTransitionEndsAt, undefined)
  assert.ok(getUploadTableRows(data, new Date(now.getTime() + 1000))[1].uploadTransitionEndsAt)
  assert.ok(getUploadTableRows(data, new Date(now.getTime() + 3000)).every((row) => row.uploadTransitionEndsAt === undefined))
  assert.equal(records[0].uploadTransitionEndsAt, now.getTime() + 1000)
  const withoutJavaScript = {}
  addUploadBatch(withoutJavaScript, [file()], now)
  assert.equal(withoutJavaScript['uploaded-documents'][0].uploadTransitionEndsAt, undefined)
})

test('further batches, refresh and removal preserve the deadlines of files already uploading', () => {
  const data = {}
  upload(data, [file('first.pdf')])
  const first = { ...data['uploaded-documents'][0] }
  upload(data, [file('second.pdf')])
  request('GET', data)
  request('POST', data, { '_remove-document': data['uploaded-documents'][1].id })
  assert.deepEqual(data['uploaded-documents'][0], first)
  assert.equal(data['uploaded-documents'][1].status, 'removed')
})

test('upload timers update progress and block early continuation with an error without disabling the button or blocking Remove', () => {
  const now = 10000
  const statuses = [200, 1000, 3000].map((delay) => ({
    dataset: { uploadTransitionEndsAt: String(now + delay), uploadFinalStatus: 'Uploaded' },
    closest: () => ({ dataset: {} }),
    removeAttribute: function () { delete this.dataset.uploadTransitionEndsAt }
  }))
  const input = { files: [], addEventListener: () => {} }
  const progress = { textContent: '' }
  const metadata = { value: '' }
  const scroll = { value: '' }
  const nodes = {
    '[data-document-upload-input]': input,
    '[data-add-documents]': { classList: { add: () => {} } },
    '[data-upload-progress]': progress,
    '[data-upload-scroll-position]': scroll,
    '[data-upload-files]': metadata
  }
  let submit
  let filterSubmit
  const filterScroll = { value: '' }
  const filterForm = {
    querySelector: () => filterScroll,
    addEventListener: (name, handler) => { filterSubmit = handler }
  }
  const form = {
    dataset: { uploadScrollY: '' },
    querySelector: (selector) => nodes[selector],
    querySelectorAll: () => statuses,
    addEventListener: (name, handler) => { submit = handler }
  }
  const summary = { setAttribute: () => {}, focus: () => { summary.focused = true } }
  const error = { hidden: true, querySelector: () => summary }
  let initialise
  const document = {
    title: 'Supporting documents',
    querySelector: (selector) => selector === '[data-document-upload-form]' ? form : selector === '#document-table-filter' ? filterForm : error,
    addEventListener: (name, handler) => { initialise = handler }
  }
  const timers = []
  const source = fs.readFileSync(path.join(__dirname, '../views/extraction/upload-documents.html'), 'utf8')
  vm.runInNewContext(source.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document,
    window: { scrollY: 400, setTimeout: (callback, delay) => timers.push({ callback, delay }) },
    Date: { now: () => now }
  })
  initialise()
  assert.deepEqual(timers.map((timer) => timer.delay), [200, 1000, 3000])
  assert.equal(progress.textContent, '3 files are uploading.')
  const continueButton = { name: '_upload-action', value: 'continue' }
  const attempt = (submitter) => {
    const event = { submitter, preventDefault: () => { event.prevented = true } }
    submit(event)
    return event
  }
  assert.equal(attempt(continueButton).prevented, true)
  assert.equal(error.hidden, false)
  assert.equal(summary.focused, true)
  assert.match(document.title, /^Error: /)
  assert.equal(input.disabled, undefined)
  assert.equal(continueButton.disabled, undefined)
  assert.equal(metadata.value, '')
  const remove = { submitter: { name: '_remove-document' }, preventDefault: () => { remove.prevented = true } }
  filterSubmit(remove)
  assert.equal(remove.prevented, undefined)
  assert.equal(filterScroll.value, '400')
  assert.equal(input.disabled, undefined)
  timers[0].callback()
  assert.equal(progress.textContent, '2 files are uploading.')
  assert.equal(statuses[0].dataset.uploadTransitionEndsAt, undefined)
  assert.equal(attempt(continueButton).prevented, true)
  timers[1].callback()
  assert.equal(progress.textContent, '1 file is uploading.')
  timers[2].callback()
  assert.match(progress.textContent, /^Uploads finished/)
  assert.equal(attempt(continueButton).prevented, undefined)
  assert.equal(input.disabled, true)
  assert.equal(metadata.value, '[]')
  assert.equal(scroll.value, '400')
})

test('the GOV.UK table escapes filenames and gives failed rows and removal accessible names', () => {
  const nunjucks = createRequire(require.resolve('govuk-prototype-kit'))('nunjucks')
  const root = path.resolve(__dirname, '../../../..')
  const env = new nunjucks.Environment(new nunjucks.FileSystemLoader([
    root, path.join(root, 'node_modules/govuk-frontend/dist')
  ]), { autoescape: true })
  const data = {}
  addUploadBatch(data, [file('<script>alert(1)</script>.pdf', MAX_FILE_SIZE + 1)])
  const html = env.renderString('{% from "app/views/components/document-table.njk" import renderDocumentTable %}{{ renderDocumentTable(documents, "upload-form") }}', {
    documents: getUploadTableRows(data)
  })
  assert.match(html, /<table class="govuk-table document-table"/)
  assert.match(html, /Date uploaded/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /Failed/)
  assert.match(html, /<p class="govuk-hint govuk-!-margin-top-1 govuk-!-margin-bottom-0">File must be 10MB or smaller<\/p>/)
  assert.match(html, /<span class="govuk-visually-hidden">Actions<\/span>/)
  assert.match(html, /Remove<span class="govuk-visually-hidden"> &lt;script&gt;/)
  assert.match(html, /form="document-table-filter" formmethod="post"/)
})
