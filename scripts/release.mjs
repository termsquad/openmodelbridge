// Require a canonical stable version and the matching GitHub release.
export function validateRelease(version, tag, prerelease) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (typeof version !== 'string' || version.length > 256 || match?.[0] !== version ||
      tag !== 'v' + version || prerelease !== false)
    throw Error('Expected a stable release with a matching version tag.')
}
