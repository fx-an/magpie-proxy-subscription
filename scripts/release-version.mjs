export function distributionVersion(version) {
  if (typeof version !== 'string' || version.trim() !== version ||
      !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:dev|rc)\.[1-9]\d*)?$/.test(version))
    throw new Error('INVALID_PACKAGE_INPUT');
  const stage = version.includes('-dev.') ? 'development-validation-only'
    : version.includes('-rc.') ? 'release-candidate' : 'stable';
  return { version, stage, prerelease: stage === 'release-candidate' };
}
