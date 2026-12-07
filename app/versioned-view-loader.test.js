const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { VersionedViewLoader, configureVersionedViews } = require('./versioned-view-loader')

test('loads versioned templates through existing absolute and app-prefixed paths', () => {
  const loader = new VersionedViewLoader()
  for (const name of [
    'part1/v5/views/extraction/upload-documents.html',
    'part2/v4/views/layouts/main.html',
    'part1/v1/views/layouts/main.html',
    'views/components/document-table.njk'
  ]) {
    const absolute = path.join(__dirname, name)
    assert.equal(loader.getSource('app/' + name).path, absolute)
    assert.equal(loader.getSource(absolute).path, absolute)
  }
})

test('does not load application data, dependencies or paths escaping a template root', () => {
  const loader = new VersionedViewLoader()
  for (const name of [
    'app/config.json',
    'app/part1/v5/data/session-data-defaults.js',
    'app/part1/v5/views/../data/session-data-defaults.js',
    'app/views/../../package.json',
    'node_modules/govuk-prototype-kit/package.json',
    path.join(__dirname, 'config.json')
  ]) {
    assert.equal(loader.getSource(name), null)
  }
})

test('registers the loader once and preserves existing package loaders', () => {
  const existingLoader = {}
  let invalidations = 0
  const environment = {
    loaders: [existingLoader],
    invalidateCache: () => { invalidations++ }
  }
  const request = { app: { get: () => environment } }
  let nextCalls = 0
  for (let index = 0; index < 2; index++) {
    configureVersionedViews(request, {}, () => { nextCalls++ })
  }
  assert.equal(environment.loaders.length, 2)
  assert.ok(environment.loaders[0] instanceof VersionedViewLoader)
  assert.equal(environment.loaders[1], existingLoader)
  assert.equal(invalidations, 1)
  assert.equal(nextCalls, 2)
})
