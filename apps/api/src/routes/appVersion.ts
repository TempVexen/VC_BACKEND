import type { FastifyInstance } from "fastify";

import { controlRelease } from "../config/controlRelease.js";

type VersionQuery = {
  currentVersion?: string;
  platform?: string;
  arch?: string;
  channel?: string;
};

function normalizeVersion(value: string | undefined): string | null {
  const normalized = value?.trim().replace(/^v/i, "") ?? "";

  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(normalized)) {
    return null;
  }

  return normalized;
}

function compareVersions(left: string, right: string): number {
  const leftCore = left.split(/[+-]/, 1)[0] ?? left;
  const rightCore = right.split(/[+-]/, 1)[0] ?? right;
  const leftParts = leftCore.split(".").map(Number);
  const rightParts = rightCore.split(".").map(Number);

  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }

  return 0;
}

export async function appVersionRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: VersionQuery;
  }>("/api/app/version", async (request) => {
    const currentVersion = normalizeVersion(request.query.currentVersion);
    const latestVersion = controlRelease.version;
    const minimumVersion = controlRelease.minimumVersion;
    const requestedPlatform = request.query.platform?.trim() || null;
    const requestedArch = request.query.arch?.trim() || null;
    const compatibleTarget =
      (!requestedPlatform || requestedPlatform === controlRelease.platform) &&
      (!requestedArch || requestedArch === controlRelease.arch);
    const updateAvailable =
      compatibleTarget && currentVersion
        ? compareVersions(currentVersion, latestVersion) < 0
        : false;
    const mandatory =
      compatibleTarget && currentVersion
        ? compareVersions(currentVersion, minimumVersion) < 0
        : false;

    return {
      success: true,
      data: {
        currentVersion,
        latestVersion,
        minimumVersion,
        updateAvailable,
        mandatory,
        channel: controlRelease.channel,
        platform: requestedPlatform,
        arch: requestedArch,
        feedUrl: compatibleTarget ? controlRelease.feedUrl : null,
        installerUrl: compatibleTarget ? controlRelease.installerUrl : null,
        releaseNotes: controlRelease.releaseNotes
      },
      timestamp: new Date().toISOString()
    };
  });
}
