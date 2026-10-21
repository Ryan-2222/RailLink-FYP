const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const projectRoot = __dirname
const sharedRoot = path.resolve(projectRoot, '../shared')

const config = getDefaultConfig(projectRoot)
config.watchFolders = [sharedRoot]

// Vitest lives in shared/node_modules. Keep Metro on this app's packages.
const sharedModules = path.resolve(sharedRoot, 'node_modules').replace(/[/\\]/g, '[\\\\/]')
config.resolver.blockList = [
  ...(config.resolver.blockList ?? []),
  new RegExp(`${sharedModules}[\\\\/].*`),
]

const srcRoot = path.resolve(projectRoot, 'src')
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith('@/')) {
    return context.resolveRequest(context, path.join(srcRoot, moduleName.slice(2)), platform)
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = config
