// npm strips build metadata. Require an unambiguous canonical version instead.
export function channel(version, tag, prerelease) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?$/.exec(version)
  if (!match || match[0] !== version || tag !== 'v' + version ||
      Boolean(match[4]) !== prerelease || version.length > 256 ||
      match[4]?.split('.').some(id => !/^[0-9A-Za-z-]+$/.test(id) || /^0\d+$/.test(id)))
    throw Error('Release tag, prerelease flag and package version must agree.')
  if (match[4]?.split('.')[0] === 'beta') return 'beta'
  return prerelease ? 'next' : 'latest'
}
