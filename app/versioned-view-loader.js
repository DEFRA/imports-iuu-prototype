const path = require('node:path')
const { createRequire } = require('node:module')
const { FileSystemLoader } = createRequire(require.resolve('govuk-prototype-kit'))('nunjucks')

const appDirectory = __dirname
const configuredEnvironments = new WeakSet()

class VersionedViewLoader extends FileSystemLoader {
  constructor () {
    super([], { noCache: true })
  }

  getSource (name) {
    const relativeName = path.isAbsolute(name)
      ? path.relative(appDirectory, name).split(path.sep).join('/')
      : name.replace(/^app\//, '')
    const match = /^(part[12]\/v\d+\/views|views)\/(.+)$/.exec(relativeName)
    if (!match) return null

    const root = path.join(appDirectory, match[1])
    const filename = path.resolve(root, match[2])
    const relativePath = path.relative(root, filename)
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return null

    return new FileSystemLoader(root, { noCache: true }).getSource(filename)
  }
}

const configureVersionedViews = (req, res, next) => {
  const environment = req.app.get('nunjucksEnv')
  if (!configuredEnvironments.has(environment)) {
    environment.loaders.unshift(new VersionedViewLoader())
    environment.invalidateCache()
    configuredEnvironments.add(environment)
  }
  next()
}

module.exports = { VersionedViewLoader, configureVersionedViews }
