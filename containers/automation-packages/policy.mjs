export const registry = 'https://registry.npmjs.org';
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const exact =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function validPackage(name, version) {
  return (
    typeof name === 'string' &&
    name.length <= 214 &&
    namePattern.test(name) &&
    !['node_modules', 'constructor', 'prototype'].includes(name) &&
    typeof version === 'string' &&
    version.length <= 80 &&
    exact.test(version)
  );
}

export function inspectLock(lock, name, version) {
  const root = lock?.packages?.[''];
  if (
    lock?.lockfileVersion !== 3 ||
    lock.name !== 'automation-build' ||
    lock.version !== '1.0.0' ||
    root?.name !== lock.name ||
    root?.version !== lock.version ||
    !root.dependencies ||
    Object.keys(root.dependencies).length !== 1 ||
    root.dependencies[name] !== version ||
    ['devDependencies', 'optionalDependencies', 'peerDependencies', 'workspaces'].some(
      (key) => root[key] !== undefined,
    )
  ) {
    throw new Error('dependency_source');
  }
  const entries = Object.entries(lock.packages).filter(([path]) => path !== '');
  if (
    !entries.length ||
    entries.length > 128 ||
    lock.packages['node_modules/' + name]?.version !== version
  )
    throw new Error('dependency_limit');
  return entries.map(([path, pkg]) => {
    const names = path.slice('node_modules/'.length).split('/node_modules/');
    if (
      !path.startsWith('node_modules/') ||
      path.length > 2048 ||
      names.some((n) => !namePattern.test(n)) ||
      !pkg ||
      typeof pkg !== 'object' ||
      pkg.link ||
      typeof pkg.resolved !== 'string' ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity ?? '')
    )
      throw new Error('dependency_source');
    // Registry aliases record the original npm package in the lock entry's name.
    const pkgName = pkg.name ?? names.at(-1),
      url = new URL(pkg.resolved);
    if (
      !validPackage(pkgName, pkg.version) ||
      url.origin !== registry ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      decodeURIComponent(url.pathname) !==
        '/' + pkgName + '/-/' + pkgName.split('/').at(-1) + '-' + pkg.version + '.tgz'
    )
      throw new Error('dependency_source');
    return {
      path,
      version: pkg.version,
      integrity: pkg.integrity,
      license: typeof pkg.license === 'string' ? pkg.license.slice(0, 200) : 'UNKNOWN',
    };
  });
}
