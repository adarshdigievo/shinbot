// Finds the newest release this installation can move to.
//
// GitHub's "latest" skips pre-releases, and a release exists for some minutes before its installers
// do. So read the list and take the highest version that already has this platform's update file,
// which the release workflow uploads last.
import semver from 'semver';

// The file that says a release is complete for a platform, as electron-builder names it.
export function updateFile(platform, arch) {
  if (platform === 'win32') return 'latest.yml';
  if (platform === 'darwin') return 'latest-mac.yml';
  return arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${arch}.yml`;
}

export const appcastFile = arch => `appcast-${arch}.xml`;

/**
 * @param {object[]} releases as GitHub's API returns them
 * @param {object} installed {version, platform, arch}
 * @param {'stable'|'preview'} channel
 * @param {string} downloads address every download must start with
 * @returns the release to offer, or null when this is the newest one
 */
export function chooseRelease(releases, { version, platform, arch }, channel, downloads) {
  if (!Array.isArray(releases)) throw new Error('The list of releases is not valid.');
  const file = updateFile(platform, arch);
  let best = null;
  for (const release of releases) {
    if (!release || release.draft || typeof release.tag_name !== 'string') continue;
    // Older tags such as v0.1.0a2 are not semantic versions and had no desktop app.
    const candidate = /^v\d/.test(release.tag_name) && semver.valid(release.tag_name.slice(1));
    if (!candidate || !semver.gt(candidate, version)) continue;
    if (channel === 'stable' && (release.prerelease || semver.prerelease(candidate))) continue;
    if (best && !semver.gt(candidate, best.version)) continue;
    const base = `${downloads}/${encodeURIComponent(release.tag_name)}/`;
    const assets = new Set((release.assets ?? []).filter(asset => asset.browser_download_url === base + encodeURIComponent(asset.name)).map(asset => asset.name));
    if (!assets.has(file)) continue;
    best = {
      version: candidate,
      base,
      appcast: assets.has(appcastFile(arch)) ? base + appcastFile(arch) : null,
      page: `${downloads.replace(/\/download$/, '')}/tag/${encodeURIComponent(release.tag_name)}`,
      notes: typeof release.body === 'string' && release.body.trim() ? release.body.trim().slice(0, 20_000) : null,
    };
  }
  return best;
}

export async function fetchReleases(url, fetcher = fetch) {
  const response = await fetcher(`${url}?per_page=50`, {
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(response.status === 403 || response.status === 429 ? 'GitHub is limiting requests from this network. Try again in an hour.' : `GitHub answered with an error (${response.status}).`);
  }
  return response.json();
}
